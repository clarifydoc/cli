//! What the readers of cells share: the words of the frameworks, and the shapes in which something is watched.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::trim;

use super::Write;
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{Keyed, Text};
use crate::shared::node_helpers::{arguments_of, first_argument, is_function, is_function_expression, unquoted};
use crate::syntax::{fields, kinds, Steps};
use crate::template_targets::TemplateTarget;

/// The writes that run what watches a cell, as `same_cell` says it, from tables of the cells written.
pub struct WritesMeeting<'w> {
    at: LookupMap<&'w str, Vec<usize>>,
    below: LookupMap<&'w str, Vec<usize>>,
}

impl<'w> WritesMeeting<'w> {
    // port: src/extractors/plugins/javascript/reactive-cells.ts#writesMeeting@16a9a11bce40
    pub fn new(writes: &'w [Write]) -> Self {
        let mut meeting = WritesMeeting { at: LookupMap::new(), below: LookupMap::new() };
        for (place, write) in writes.iter().enumerate() {
            meeting.at.entry(&*write.cell).or_default().push(place);
            cells_above(&write.cell).for_each(|cell| meeting.below.entry(cell).or_default().push(place));
        }
        meeting
    }

    /// The places of the writes that run what reads a cell.
    pub fn of<'m>(&'m self, read: &'m str) -> impl Iterator<Item = usize> + 'm {
        let whole = read.strip_suffix('*');
        let cell = whole.unwrap_or(read);
        let at = std::iter::once(cell).chain(cells_above(cell)).filter_map(|cell| self.at.get(cell));
        at.chain(whole.and_then(|cell| self.below.get(cell))).flatten().copied()
    }
}

/// The paths a cell stands below: `12:filters.league.name` has `12:filters.league` and `12:filters`.
// port: src/extractors/plugins/javascript/reactive-cells.ts#cellsAbove@b3d794713ce7
fn cells_above(cell: &str) -> impl Iterator<Item = &str> {
    cell.rmatch_indices('.').map(|(at, _)| &cell[..at]).filter(|above| !above.is_empty())
}

/// Watchers that are given a source and a callback.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#VUE_WATCH@3bb203988be0
pub const VUE_WATCH: [&str; 14] = [
    "watch",
    "watchDebounced",
    "watchThrottled",
    "watchImmediate",
    "watchDeep",
    "watchOnce",
    "watchPausable",
    "watchIgnorable",
    "watchTriggerable",
    "whenever",
    "debouncedWatch",
    "throttledWatch",
    "pausableWatch",
    "ignorableWatch",
];
/// Watchers whose callback reads what it waits for.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#VUE_EFFECT@12d76ecca033
pub const VUE_EFFECT: [&str; 3] = ["watchEffect", "watchPostEffect", "watchSyncEffect"];
/// Members of an array, a set or a map that change what they are called on.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#MUTATORS@baff4d3d707a
// port: src/extractors/plugins/javascript/template-targets.ts#MUTATORS@baff4d3d707a
pub const MUTATORS: [&str; 13] = ["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"];

/// Whether a module gives Vue's own functions, or those of VueUse and Nuxt.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#VUE_SOURCES@71827a6674d2
// port: src/extractors/plugins/javascript/provide-inject.ts#VUE_SOURCE@d1529bcaf0de
pub fn is_of_vue(source: &str) -> bool {
    js_regex!(r"^(?:vue|@vue\/[\w-]+|@vueuse\/[\w-]+|#imports|nuxt\/app|#app)$").test(source)
}

/// Whether a name is Vue's, or one that nothing imports.
pub fn is_from_vue(index: &Index, name: &str) -> bool {
    index.import_sources().get(name).is_none_or(|source| is_of_vue(source))
}

/// Whether a text calls a watcher at all.
pub fn calls_a_watcher(text: &str) -> bool {
    js_regex!(r"\b(?:watch\w*|whenever|\w+Watch)\s*\(").test(text)
}

/// Whether a module is Angular itself or the library of its observables.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#FRAMEWORK_SOURCE@8c3330ca141e
pub fn is_of_framework(source: &str) -> bool {
    js_regex!(r"^(?:@angular\/|rxjs(?:\/|$))").test(source)
}

/// A value that only switches something off.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#FALSY@315bba8ddf3c
pub fn is_falsy(value: &str) -> bool {
    js_regex!(r#"^(?:false|null|undefined|''|""|``|0)$"#).test(value)
}

/// Whether a watcher runs only when its source turns true.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#TRUTHY_ONLY@67cb3fac2a11
pub fn is_truthy_only(hook: &str) -> bool {
    hook == "whenever"
}

/// What a scope of names begins at.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#SCOPES@e19bca978851
pub fn is_scope(node: Node) -> bool {
    node.is(kinds().program) || is_function(node)
}

/// The scopes at a node, the innermost first. One that is a scope itself is among them.
pub fn scopes_at(node: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    std::iter::once(node).chain(node.ancestors()).filter(|around| is_scope(*around))
}

/// The function or the file whose names a node adds to.
pub fn scope_of<'t>(index: &Index<'t>, node: Node<'t>) -> Node<'t> {
    node.ancestors().find(|around| is_scope(*around)).unwrap_or(index.tree.root())
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#ownerClass@74e6d8aaca40
// port: src/extractors/plugins/javascript/reactive-cells.ts#CLASSES@0c652a44b778
pub fn owner_class(node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    node.ancestors().find(|around| around.is_one_of(&[k.class_declaration, k.class, k.abstract_class_declaration]))
}

/// Whether a node stands in a constructor, where a parameter is a bare name.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#inConstructor@c72a0c20a6e8
pub fn in_constructor(node: Node) -> bool {
    node.ancestors().find(|around| around.is(kinds().method_definition)).is_some_and(|method| method.text_of(fields().name) == Some("constructor"))
}

/// The fields that stand in a class, those of the classes in it too. A grammar has only one of the two kinds.
pub fn fields_in<'a, 't>(index: &'a Index<'t>, class: Node<'t>) -> impl Iterator<Item = Node<'t>> + use<'a, 't> {
    index.below(class, kinds().public_field_definition).chain(index.below(class, kinds().field_definition))
}

/// The fields of a class, those of the classes in it left out.
pub fn fields_of<'a, 't>(index: &'a Index<'t>, class: Node<'t>) -> impl Iterator<Item = Node<'t>> + use<'a, 't> {
    fields_in(index, class).filter(move |field| owner_class(*field) == Some(class))
}

pub fn field_name(field: Node<'_>) -> Option<&str> {
    field.child(fields().name).or(field.child(fields().property)).map(Node::text)
}

/// Whether a value is `inject(…)`.
fn is_inject(value: Option<Node>) -> bool {
    value.is_some_and(|value| value.is(kinds().call_expression) && value.text_of(fields().function) == Some("inject"))
}

/// The locals of a class's methods that are given an injected service, and what is injected.
fn injected<'a, 't>(index: &'a Index<'t>, class: Node<'t>) -> impl Iterator<Item = (&'t str, Option<Node<'t>>)> + use<'a, 't> {
    index.below(class, kinds().variable_declarator).filter_map(move |local| {
        let name = local.child_of(fields().name, kinds().identifier)?;
        let value = local.child(fields().value).filter(|value| is_inject(Some(*value)))?;
        (owner_class(local) == Some(class)).then(|| (name.text(), first_argument(value)))
    })
}

/// The type of each member of a class that holds a service: the parameters of its constructor, the fields with a type, those that
/// are injected, and the locals that a method gives an injected service. A member stands before a local of its name, and a local
/// that is two services in two methods is none.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#memberTypes@af3279902f7f
pub fn member_types<'t>(index: &Index<'t>, class: Node<'t>) -> Keyed<'t, Text<'t>> {
    let (k, f) = (kinds(), fields());
    let type_of = |node: Node<'t>| {
        let written = node.child(f.type_name)?.text();
        Some(trim(written.strip_prefix(':').unwrap_or(written))).filter(|name| is_name(name))
    };
    let mut types: Keyed<Text> = Keyed::default();
    for parameter in class.of_kinds(&[k.required_parameter, k.optional_parameter]) {
        let method = parameter.parent().and_then(Node::parent).filter(|method| method.is(k.method_definition));
        if method.and_then(|method| method.text_of(f.name)) != Some("constructor") || owner_class(parameter) != Some(class) {
            continue;
        }
        let name = parameter.child(f.pattern).or(parameter.child(f.name)).filter(|name| name.is(k.identifier));
        if let (Some(name), Some(of)) = (name, type_of(parameter)) {
            types.own(name.text().into(), of.into());
        }
    }
    for field in fields_of(index, class) {
        let Some(name) = field_name(field).filter(|name| !name.is_empty()) else { continue };
        let of = type_of(field).or_else(|| {
            let value = field.child(f.value).filter(|value| is_inject(Some(*value)))?;
            first_argument(value).filter(|service| service.is(k.identifier)).map(Node::text)
        });
        if let Some(of) = of.filter(|of| !of.is_empty()) {
            types.own(name.into(), of.into());
        }
    }
    let mut locals: LookupMap<&str, &str> = LookupMap::new();
    let mut unsure = Vec::new();
    for (name, service) in injected(index, class) {
        let Some(service) = service.filter(|service| service.is(k.identifier) && types.get(name).is_none()).map(Node::text) else { continue };
        if *locals.entry(name).or_insert(service) != service {
            unsure.push(name);
        }
    }
    unsure.iter().for_each(|name| _ = locals.remove(name));
    for (name, service) in injected(index, class) {
        if let (Some(service), Some(true)) = (locals.get(name), service.map(|service| service.is(k.identifier))) {
            types.own(name.into(), (*service).into());
        }
    }
    types
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#injectedLocals@4613421bbd18
pub fn injected_locals<'t>(index: &Index<'t>, class: Node<'t>) -> LookupSet<&'t str> {
    injected(index, class).map(|(name, _)| name).collect()
}

/// The members of a cell that a write lands in: an element that only the running program knows, and what a call changes, are
/// `[]`.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#stepsPath@cd0f1dede02b
pub fn steps_path<'s>(steps: impl IntoIterator<Item = Option<&'s str>>, mutated: bool) -> Vec<&'s str> {
    let mut path = Vec::new();
    for step in steps {
        let Some(step) = step else {
            path.push("[]");
            return path;
        };
        path.push(step);
    }
    if mutated {
        path.push("[]");
    }
    path
}

/// The same for what a statement of the template writes, below the name it begins with.
pub fn target_path<'s>(target: &'s TemplateTarget) -> Vec<&'s str> {
    steps_path(target.steps.iter().map(Option::as_deref), target.mutated)
}

/// A cell and the members below it (`12:filters.league`).
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#cellPath@aeeb5734545d
pub fn cell_path(key: &str, path: &[&str]) -> String {
    path.iter().fold(key.to_owned(), |all, step| all + "." + step)
}

/// A path that is read with all below it.
pub fn whole(path: &str) -> String {
    format!("{}*", path.strip_suffix('*').unwrap_or(path))
}

/// The node a chain of members begins at, and its steps. One that only the running program knows has no name.
pub fn chain_of(target: Node<'_>) -> (Option<Node<'_>>, Vec<Option<&str>>) {
    let (k, f) = (kinds(), fields());
    let mut steps = Vec::new();
    let mut node = Some(target);
    while let Some(member) = node.filter(|node| node.is_one_of(&[k.member_expression, k.subscript_expression])) {
        steps.push(member.text_of(f.property).filter(|_| member.is(k.member_expression)));
        node = member.child(f.object);
    }
    steps.reverse();
    (node, steps)
}

/// The members that are read below a name.
pub struct ReadPath<'t> {
    pub path: Vec<&'t str>,
    /// What is read is called on, or measured: its contents are read.
    pub deep: bool,
    /// It is all that a getter answers.
    pub returned: bool,
}

/// Whether a node is what another one takes a member of.
pub fn is_object_of(node: Node, around: Node) -> bool {
    around.child(fields().object) == Some(node)
}

/// Whether a node is all that an arrow function answers.
pub fn is_answer(node: Node) -> bool {
    node.parent().is_some_and(|around| around.is(kinds().arrow_function) && around.child(fields().body) == Some(node))
}

/// The members read below a name (`state.value.orderBy`), up to one that only the running program knows.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#readPath@38ed287760a8
pub fn read_path(name: Node<'_>) -> ReadPath<'_> {
    let (k, f) = (kinds(), fields());
    let mut path = Vec::new();
    let mut deep = false;
    let mut node = name;
    while let Some(around) = node.parent().filter(|around| is_object_of(node, *around)) {
        if around.is(k.subscript_expression) {
            deep = true;
            break;
        }
        let Some(member) = around.text_of(f.property).filter(|member| around.is(k.member_expression) && !member.is_empty()) else { break };
        let is_called = around.parent().is_some_and(|call| call.is(k.call_expression) && call.child(f.function) == Some(around));
        if is_called || member == "length" {
            deep = true;
            break;
        }
        path.push(member);
        node = around;
    }
    ReadPath { path, deep, returned: !deep && is_answer(node) }
}

/// The last member of the chain that begins at a node.
pub fn top_member(node: Node<'_>) -> Node<'_> {
    let is_member = |around: &Node| around.is(kinds().member_expression);
    std::iter::successors(Some(node), |node| node.parent().filter(is_member).filter(|around| is_object_of(*node, *around))).last().unwrap_or(node)
}

/// Whether the options of a watcher ask for all that is below its source.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#isDeep@b988741b8cb2
pub fn is_deep(options: Option<Node>) -> bool {
    is_option(options, "deep")
}

/// Whether an object of options says anything but `false` for a name.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#isOption@e71febd74a49
pub fn is_option(options: Option<Node>, name: &str) -> bool {
    options.filter(|options| options.is(kinds().object)).is_some_and(|options| {
        options
            .named_children()
            .any(|pair| pair.is(kinds().pair) && option_key(pair.child(fields().key)) == Some(name) && pair.text_of(fields().value) != Some("false"))
    })
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#optionKey@9168f5e80529
// port: src/extractors/plugins/javascript/vuex-factories.ts#keyName@cf5393679ba3
pub fn option_key(key: Option<Node<'_>>) -> Option<&str> {
    let (key, k) = (key?, kinds());
    if key.is(k.string) {
        return Some(unquoted(key.text()));
    }
    key.is_one_of(&[k.property_identifier, k.identifier]).then(|| key.text())
}

/// The key of a pair, or the name of a method.
pub fn member_key(member: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    match member.kind() {
        kind if kind == k.pair => option_key(member.child(f.key)),
        kind if kind == k.method_definition => option_key(member.child(f.name)),
        _ => None,
    }
}

/// The objects that an object names by this key.
pub fn groups<'t: 'k, 'k>(object: Node<'t>, key: &'k str) -> impl Iterator<Item = Node<'t>> + 'k {
    object
        .named_children()
        .filter(move |member| member.is(kinds().pair) && member_key(*member) == Some(key))
        .filter_map(|member| member.child_of(fields().value, kinds().object))
}

/// An observable, and the callbacks its operators are given.
pub struct Source<'t> {
    pub root: Node<'t>,
    /// The functions written in place that call something.
    pub callbacks: Vec<Node<'t>>,
}

pub fn has_call(node: Node) -> bool {
    node.of_kinds(&[kinds().call_expression]).next().is_some()
}

/// What stands before `.subscribe(…)`.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#subscribeChain@7c95517f460d
pub fn subscribe_chain(call: Node<'_>) -> Option<Source<'_>> {
    let callee = call.child_of(fields().function, kinds().member_expression).filter(|callee| callee.text_of(fields().property) == Some("subscribe"))?;
    Some(pipe_source(callee.child(fields().object)?))
}

/// What stands before every `.pipe(…)`.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#pipeSource@d2fa6e508abd
pub fn pipe_source(expression: Node<'_>) -> Source<'_> {
    let (k, f) = (kinds(), fields());
    let mut callbacks = Vec::new();
    let mut root = expression;
    while root.is(k.call_expression) {
        let Some(callee) = root.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("pipe")) else { break };
        for operator in arguments_of(root).filter(|operator| operator.is(k.call_expression)) {
            callbacks.extend(arguments_of(operator).filter(|given| is_function_expression(*given) && has_call(*given)));
        }
        let Some(next) = callee.child(f.object) else { break };
        root = next;
    }
    Source { root, callbacks }
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#within@1b3407b5aaac
pub fn within(node: Node, outer: Node) -> bool {
    node.start() >= outer.start() && node.end() <= outer.end()
}

/// The body of a getter: `() => a.value + b.value`, `{ get: () => … }`.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#getterOf@841d9f65a7f1
pub fn getter_of(given: Option<Node<'_>>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let mut given = given?;
    while given.is(k.object) {
        let get = given.named_children().find(|member| {
            member.is(k.pair) && member.text_of(f.key) == Some("get") || member.is(k.method_definition) && member.text_of(f.name) == Some("get")
        })?;
        if get.is(k.method_definition) {
            return get.child(f.body);
        }
        given = get.child(f.value)?;
    }
    given.child(f.body).filter(|_| is_function_expression(given))
}

/// What a watcher runs: a function written in place, or one that is named.
#[derive(Clone, Copy, Default)]
pub struct Callback<'t> {
    pub node: Option<Node<'t>>,
    pub callee: Option<&'t str>,
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#callbackOf@3ccbf30db576
pub fn callback_of(given: Option<Node<'_>>) -> Callback<'_> {
    let named = given.filter(|given| given.is(kinds().identifier) && !given.text().is_empty());
    Callback { node: given.filter(|given| is_function_expression(*given)), callee: named.map(Node::text) }
}

/// The variables that are given what a call answers, each with the call.
pub fn called_locals<'a, 't>(index: &'a Index<'t>) -> impl Iterator<Item = (Node<'t>, Node<'t>)> + use<'a, 't> {
    let (k, f) = (kinds(), fields());
    index.of(k.variable_declarator).filter_map(|local| Some((local.child(f.name)?, local.child_of(f.value, k.call_expression)?)))
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#importSources@8c5a26a3f14d
pub fn import_sources<'t>(index: &Index<'t>) -> LookupMap<&'t str, &'t str> {
    let (k, f) = (kinds(), fields());
    let mut sources = LookupMap::new();
    for statement in index.tree.root().named_children().filter(|child| child.is(k.import_statement)) {
        let source = statement.text_of(f.source).map(unquoted).filter(|source| !source.is_empty());
        let clause = statement.named_children().find(|child| child.is(k.import_clause));
        if let (Some(source), Some(clause)) = (source, clause) {
            index.below(clause, k.identifier).for_each(|name| _ = sources.insert(name.text(), source));
        }
    }
    sources
}

#[cfg(test)]
mod tests {
    use crate::reactive_cells::shown::{cells, lines, stores, subjects};

    /// All that the unit reads of a text, on a stack as small as that of the module.
    fn read(text: String) {
        let read = move || {
            let functions = [lines("run", 1, 9)];
            (cells(&text, &functions), stores(&text, &functions), subjects(&text, &functions))
        };
        std::thread::Builder::new().stack_size(1 << 20).spawn(read).expect("a thread starts").join().expect("the text is read");
    }

    #[test]
    fn a_long_chain_is_read() {
        let steps = ".a".repeat(20_000);
        let calls = ".pipe(map(run))".repeat(5_000);
        read(format!(
            "const club = useClubStore(); const page = ref(1); const list = reactive({{}});\nwatch(() => club{steps}, run);\nwatch(() => list{steps}, run);\nlist{steps} = 1; club{steps} = 1; page.value{steps} = 1;"
        ));
        read(format!("const clubMutations = {{ run(state) {{ state{steps} = 1; }} }}; const clubGetters = {{ all: (state) => state{steps} }};"));
        read(format!("export default {{ computed: {{ all() {{ return this.$store.state{steps}; }} }}, watch: {{ all() {{ this{steps} = 1; }} }} }};"));
        read(format!(
            "@Injectable() class Club {{ constructor(private car: Car) {{ this.car.all${calls}.subscribe(() => run()); }} rows$ = this.car.all${calls}; }}"
        ));
    }

    #[test]
    fn deep_nesting_is_read() {
        let (open, close) = ("(".repeat(10_000), ")".repeat(10_000));
        read(format!("const page = ref(1); watch({open}page{close}, run); const all = computed(() => {open}page.value{close}); page.value = {open}1{close};"));
        let calls = format!("{}1{}", "run(() => ".repeat(3_000), ")".repeat(3_000));
        read(format!("export const useClubs = () => {{ const page = ref(1); watch(page, () => {calls}); page.value = {calls}; return {{ page }}; }};"));
        read(format!("const clubMutations = {{ run(state) {{ {calls}; }} }}; export default {{ watch: {{ page() {{ {calls}; }} }} }};"));
    }

    #[test]
    fn values_that_read_one_another_are_read_once() {
        let values = |first: &str| {
            (1..2_000).map(|number| format!("const c{number} = computed(() => c{}.value);\n", number - 1)).fold(first.to_owned(), |all, one| all + &one)
        };
        read(values("const c0 = ref(1);\n") + "watch(c1999, run); c0.value = 2;");
        let body = values("const c0 = ref(1);\n");
        read(format!("export function useClubs() {{ {body} return {{ c0, c1999 }}; }}"));
        let members: String = (1..2_000).map(|number| format!("c{number}() {{ return this.c{}; }},\n", number - 1)).collect();
        read(format!("export default {{ computed: {{ c0() {{ return this.$store.state.a; }}, {members} }}, watch: {{ c1999: 'run' }} }};"));
    }
}
