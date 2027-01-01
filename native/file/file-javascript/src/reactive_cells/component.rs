//! The cells that a component declares in its code: Vue's refs, React's states and Angular's signals.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::options::is_falsy_write;
use super::parts::{
    callback_of, cell_path, chain_of, field_name, getter_of, import_sources, is_deep, is_falsy, is_of_vue, is_option, is_scope, is_truthy_only, owner_class,
    read_path, scope_of, steps_path, subscribe_chain, whole, within, Callback, Source, WritesMeeting, MUTATORS, VUE_EFFECT, VUE_WATCH,
};
use super::{held_name, numbered, CellFacts, Cells, TemplateStatement, Trigger, Write};
use crate::index::Index;
use crate::shared::node_helpers::{arguments_of, first_argument, is_function_expression, unquoted, without_quote_marks, written_target};
use crate::syntax::{fields, kinds, Steps};

/// Calls that answer a cell of Vue.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#VUE_CELLS@0eef2dd7c987
const VUE_CELLS: [&str; 13] = [
    "ref",
    "shallowRef",
    "customRef",
    "reactive",
    "shallowReactive",
    "computed",
    "defineModel",
    "toRef",
    "useVModel",
    "useStorage",
    "useLocalStorage",
    "useSessionStorage",
    "useTemplateRef",
];
// port: src/extractors/plugins/javascript/reactive-cells.ts#REACT_EFFECT@23fc23aa03a6
const REACT_EFFECT: [&str; 3] = ["useEffect", "useLayoutEffect", "useInsertionEffect"];
// port: src/extractors/plugins/javascript/reactive-cells.ts#REACT_DERIVED@f88faf47ee9d
const REACT_DERIVED: [&str; 2] = ["useMemo", "useCallback"];
// port: src/extractors/plugins/javascript/reactive-cells.ts#ANGULAR_CELLS@cf7b1ae78d71
const ANGULAR_CELLS: [&str; 4] = ["signal", "computed", "model", "linkedSignal"];

// port: src/extractors/plugins/javascript/reactive-cells.ts#REACT_SOURCES@91615a2b6aa6
fn is_of_react(source: &str) -> bool {
    js_regex!(r"^(?:react|preact\/hooks|preact\/compat)$").test(source)
}

fn is_of_angular(source: &str) -> bool {
    source == "@angular/core"
}

/// Whether the type of a ref names a node of the page, which is never watched below itself.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#DOM_TYPE@258e2fff9991
fn is_page_type(types: &str) -> bool {
    js_regex!(r"\b(?:HTML\w*Element|SVG\w*Element|Element|Node|Document|Window)\b").test(types)
}

#[derive(Clone, Copy, PartialEq)]
enum CellKind {
    Ref,
    Reactive,
    Computed,
    State,
    Signal,
    Route,
    Derived,
}

struct Cell<'t> {
    key: String,
    name: &'t str,
    kind: CellKind,
    /// What gives a state of React its value.
    setter: Option<&'t str>,
    /// Only a new value is a change, none below it.
    opaque: bool,
    /// What a computed value or a memo reads.
    reads: Cells,
}

/// The cells of a scope by name, in the order in which their names came.
#[derive(Default)]
struct Scope<'t> {
    cells: Vec<usize>,
    places: LookupMap<&'t str, usize>,
}

/// Every cell of the file, and the scopes that declare them by the numbers of their nodes.
#[derive(Default)]
struct Declared<'t> {
    cells: Vec<Cell<'t>>,
    scopes: LookupMap<usize, Scope<'t>>,
}

impl<'t> Declared<'t> {
    fn declare(&mut self, scope: Node<'t>, name: &'t str, kind: CellKind) -> &mut Cell<'t> {
        let key = format!("{}:{name}", scope.row() + 1);
        self.declare_as(scope, name, kind, key)
    }

    fn declare_as(&mut self, scope: Node<'t>, name: &'t str, kind: CellKind, key: String) -> &mut Cell<'t> {
        let number = self.cells.len();
        let scope = self.scopes.entry(scope.index()).or_default();
        let place = *scope.places.entry(name).or_insert(scope.cells.len());
        if place == scope.cells.len() {
            scope.cells.push(number);
        }
        scope.cells[place] = number;
        self.cells.push(Cell { key, name, kind, setter: None, opaque: false, reads: Cells::new() });
        &mut self.cells[number]
    }

    fn of_scope(&self, scope: Node<'t>) -> impl Iterator<Item = &Cell<'t>> {
        self.scopes.get(&scope.index()).into_iter().flat_map(|scope| &scope.cells).map(|cell| &self.cells[*cell])
    }

    fn named(&self, scope: Node<'t>, name: &str) -> Option<&Cell<'t>> {
        let scope = self.scopes.get(&scope.index())?;
        scope.places.get(name).map(|place| &self.cells[scope.cells[*place]])
    }

    /// What a name means at a node.
    fn resolve(&self, name: &str, at: Node<'t>) -> Option<&Cell<'t>> {
        around(at).filter(|around| is_scope(*around)).find_map(|scope| self.named(scope, name))
    }

    /// The cells that an expression reads: a ref in `x.value`, a reactive object in any member, a route in its query. What the
    /// body of a getter only answers is read as it stands, and what is used whole is read with all below it. In a class the
    /// signals are read, `this.club()`.
    fn reads_of(&self, expression: Option<Node<'t>>, class: Option<Node<'t>>) -> Cells {
        let (k, f) = (kinds(), fields());
        let mut cells = Cells::new();
        let Some(expression) = expression else { return cells };
        let mut add = |cell: &Cell, path: &[&str], deep: bool| {
            let path = cell_path(&cell.key, path);
            cells.insert(if deep { path + "*" } else { path }.into());
            cells.extend(cell.reads.iter().cloned());
        };
        let mut walk = expression.and_below();
        while let Some(node) = walk.next() {
            if node.is(k.call_expression) {
                let Some(callee) = node.child(f.function) else { continue };
                // `untracked(() => this.club())` reads and does not wait.
                if callee.is(k.identifier) && callee.text() == "untracked" {
                    walk.pass(node);
                } else if let Some(class) = class.filter(|_| callee.is(k.member_expression) && callee.child_of(f.object, k.this).is_some()) {
                    let signal = self.named(class, callee.text_of(f.property).unwrap_or_default());
                    if let Some(signal) = signal.filter(|_| node.child(f.arguments).is_some_and(|given| given.named_child_count() == 0)) {
                        add(signal, &[], false);
                    }
                }
            } else if node.is(k.identifier) && class.is_none() {
                let Some(cell) = self.resolve(node.text(), node) else { continue };
                let read = read_path(node);
                match (cell.kind, read.path.as_slice()) {
                    (CellKind::Ref | CellKind::Computed, ["value", path @ ..]) => add(cell, path, read.deep || path.is_empty() && !read.returned),
                    (CellKind::Reactive, path) => add(cell, path, read.deep || path.is_empty() && !read.returned),
                    (CellKind::Route, path @ ["query" | "params", ..]) => add(cell, path, read.deep),
                    (CellKind::State | CellKind::Derived, _) => add(cell, &[], false),
                    _ => {}
                }
            }
        }
        cells
    }

    /// The cells that a watcher names as its source: a cell, several in an array, or a getter that reads them.
    fn source_cells(&self, source: Option<Node<'t>>) -> Cells {
        let k = kinds();
        let mut cells = Cells::new();
        for node in each_source(source) {
            if node.is(k.identifier) {
                // Of a ref the value is compared, a reactive object is watched with all below it.
                let cell = self.resolve(node.text(), node).filter(|cell| !matches!(cell.kind, CellKind::State | CellKind::Route));
                if let Some(cell) = cell {
                    cells.insert(if cell.kind == CellKind::Reactive { cell.key.clone() + "*" } else { cell.key.clone() }.into());
                    cells.extend(cell.reads.iter().cloned());
                }
            } else if is_function_expression(node) {
                cells.extend(self.reads_of(node.child(fields().body), None));
            } else if node.is(k.member_expression) {
                cells.extend(self.reads_of(Some(node), None).iter().map(|cell| whole(cell).into()));
            }
        }
        cells
    }

    /// The states and memos that a memo or an effect of React names in its list.
    fn listed_cells(&self, list: Option<Node<'t>>) -> Cells {
        let k = kinds();
        let mut cells = Cells::new();
        for element in list.filter(|list| list.is(k.array)).into_iter().flat_map(Node::named_children) {
            let mut root = Some(element);
            while let Some(member) = root.filter(|root| root.is(k.member_expression)) {
                root = member.child(fields().object);
            }
            let Some(root) = root.filter(|root| root.is(k.identifier)) else { continue };
            let cell = self.resolve(root.text(), root).filter(|cell| matches!(cell.kind, CellKind::State | CellKind::Derived));
            if let Some(cell) = cell {
                cells.insert(cell.key.as_str().into());
                cells.extend(cell.reads.iter().cloned());
            }
        }
        cells
    }

    /// The cell a write lands in, and its name: the value of a ref, a member of it, or an element of what a call changes.
    fn cell_of_target(&self, target: Option<Node<'t>>, mutated: bool) -> Option<(String, &'t str)> {
        let (root, steps) = chain_of(target?);
        let root = root.filter(|root| root.is(kinds().identifier))?;
        let cell = self.resolve(root.text(), root)?;
        let rest = match (cell.kind, steps.as_slice()) {
            (CellKind::Ref | CellKind::Computed, [Some("value"), rest @ ..]) => rest,
            (CellKind::Reactive, steps) if !steps.is_empty() || mutated => steps,
            _ => return None,
        };
        let is_below = !rest.is_empty() || mutated;
        (!(cell.opaque && is_below)).then(|| (cell_path(&cell.key, &steps_path(rest.iter().copied(), mutated)), cell.name))
    }
}

/// A node and those around it, the nearest one first.
fn around(node: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    std::iter::once(node).chain(node.ancestors())
}

/// The elements of an array of sources, or the source.
pub fn each_source(source: Option<Node<'_>>) -> Vec<Node<'_>> {
    match source {
        Some(array) if array.is(kinds().array) => array.named_children().collect(),
        source => source.into_iter().collect(),
    }
}

/// A computed value or a memo whose reads are looked up when all cells are known.
struct Pending<'t> {
    cell: usize,
    body: Option<Node<'t>>,
    list: Option<Node<'t>>,
    class: Option<Node<'t>>,
}

/// Which frameworks a text uses.
struct Frameworks {
    vue: bool,
    react: bool,
    angular: bool,
}

impl Frameworks {
    fn of(text: &str) -> Self {
        let cells = js_regex!(
            r"\b(?:ref|shallowRef|reactive|shallowReactive|computed|customRef|defineModel|toRefs?|useVModel|use(?:Local|Session)?Storage|useRoute)\s*(?:<[^>]*>)?\s*\("
        );
        let signals = js_regex!(r"\b(?:signal|model|linkedSignal)\s*(?:<[^>]*>)?\s*\(");
        Frameworks {
            vue: cells.test(text) && js_regex!(r"\b(?:watch\w*|whenever|\w+Watch)\s*\(").test(text),
            react: js_regex!(r"\buse(?:Layout|Insertion)?Effect\s*\(").test(text) && js_regex!(r"\buseState\b").test(text),
            angular: js_regex!(r"\b(?:effect|toObservable)\s*\(").test(text) && signals.test(text),
        }
    }
}

struct Reader<'i, 't> {
    index: &'i Index<'t>,
    uses: Frameworks,
    sources: LookupMap<&'t str, &'t str>,
    declared: Declared<'t>,
    pending: Vec<Pending<'t>>,
    /// The names of routers by the scopes that declare them.
    routers: LookupMap<usize, LookupSet<&'t str>>,
    writes: Vec<Write<'t>>,
    triggers: Vec<Trigger<'t>>,
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#read@cb323e7826e5
pub fn read<'t>(index: &Index<'t>, template: &[TemplateStatement<'t>]) -> CellFacts<'t> {
    let k = kinds();
    let uses = Frameworks::of(index.text);
    if !uses.vue && !uses.react && !uses.angular {
        return CellFacts::default();
    }
    let (sources, declared, routers) = (import_sources(index), Declared::default(), LookupMap::new());
    let mut reader = Reader { index, uses, sources, declared, routers, pending: Vec::new(), writes: Vec::new(), triggers: Vec::new() };
    reader.read_declarations();
    if reader.declared.scopes.is_empty() {
        return CellFacts::default();
    }
    for Pending { cell, body, list, class } in std::mem::take(&mut reader.pending) {
        reader.declared.cells[cell].reads = if list.is_some() { reader.declared.listed_cells(list) } else { reader.declared.reads_of(body, class) };
    }
    for node in index.of_kinds(&[k.assignment_expression, k.augmented_assignment_expression, k.update_expression, k.call_expression]) {
        if node.is(k.call_expression) {
            reader.read_call(node);
        } else if reader.uses.vue {
            let target = reader.declared.cell_of_target(written_target(node), false);
            reader.write(target, node, is_falsy_write(node));
        }
    }
    if reader.uses.vue {
        reader.read_template(template);
    }
    reader.facts()
}

impl<'t> Reader<'_, 't> {
    /// Whether a name is imported from a framework. One that nothing imports may be there without.
    fn is_from(&self, name: &str, is_framework: fn(&str) -> bool, without: bool) -> bool {
        self.sources.get(name).map_or(without, |source| is_framework(source))
    }

    fn is_from_vue(&self, name: &str) -> bool {
        self.is_from(name, is_of_vue, true)
    }

    fn read_declarations(&mut self) {
        let (k, f) = (kinds(), fields());
        for declaration in self.index.of_kinds(&[k.variable_declarator, k.public_field_definition, k.field_definition]) {
            let Some(value) = declaration.child_of(f.value, k.call_expression) else { continue };
            let callee = value.child(f.function);
            let member = callee.filter(|callee| callee.is(k.member_expression));
            let hook = match member {
                Some(member) => member.text_of(f.property).filter(|_| member.text_of(f.object) == Some("React")),
                None => callee.filter(|callee| callee.is(k.identifier)).map(Node::text),
            };
            let hook = hook.unwrap_or_default();
            let given: Vec<Node> = arguments_of(value).collect();
            if !declaration.is(k.variable_declarator) {
                self.read_field(declaration, hook, &given);
                continue;
            }
            let Some(name) = declaration.child(f.name) else { continue };
            let scope = scope_of(self.index, declaration);
            if self.uses.vue && self.read_member_refs(name, scope, hook, &given) {
                continue;
            }
            let is_name = name.is(k.identifier);
            if self.uses.vue && is_name && VUE_CELLS.contains(&hook) && self.is_from_vue(hook) {
                let is_opaque = matches!(hook, "shallowRef" | "useTemplateRef") || is_page_type(value.text_of(f.type_arguments).unwrap_or_default());
                let kind = match hook {
                    "computed" => CellKind::Computed,
                    "reactive" | "shallowReactive" => CellKind::Reactive,
                    _ => CellKind::Ref,
                };
                self.declared.declare(scope, name.text(), kind).opaque = is_opaque;
                if hook == "computed" {
                    self.wait(getter_of(given.first().copied()), None, None);
                }
            } else if self.uses.vue && is_name && hook == "useRoute" {
                self.declared.declare(scope, name.text(), CellKind::Route);
            } else if self.uses.vue && is_name && hook == "useRouter" {
                self.routers.entry(scope.index()).or_default().insert(name.text());
            } else if self.uses.react && name.is(k.array_pattern) && hook == "useState" && self.is_from(hook, is_of_react, member.is_some()) {
                if let Some(state) = name.named_child(0).filter(|state| state.is(k.identifier)) {
                    let setter = name.named_child(1).filter(|setter| setter.is(k.identifier)).map(Node::text);
                    self.declared.declare(scope, state.text(), CellKind::State).setter = setter;
                }
            } else if self.uses.react && is_name && REACT_DERIVED.contains(&hook) && self.is_from(hook, is_of_react, member.is_some()) {
                self.declared.declare(scope, name.text(), CellKind::Derived);
                self.wait(None, given.get(1).copied(), None);
            }
        }
    }

    /// What the cell that was declared last reads stands here.
    fn wait(&mut self, body: Option<Node<'t>>, list: Option<Node<'t>>, class: Option<Node<'t>>) {
        self.pending.push(Pending { cell: self.declared.cells.len() - 1, body, list, class });
    }

    /// A signal that a field of a class holds.
    fn read_field(&mut self, field: Node<'t>, hook: &str, given: &[Node<'t>]) {
        let (Some(class), Some(name)) = (owner_class(field), field_name(field)) else { return };
        if self.uses.angular && ANGULAR_CELLS.contains(&hook) && self.is_from(hook, is_of_angular, false) {
            let is_computed = hook == "computed";
            self.declared.declare(class, name, if is_computed { CellKind::Computed } else { CellKind::Signal });
            if is_computed {
                self.wait(getter_of(given.first().copied()), None, Some(class));
            }
        }
    }

    /// `const { page } = toRefs(state)`, `const size = toRef(state, "size")`: each is the cell of that member.
    fn read_member_refs(&mut self, name: Node<'t>, scope: Node<'t>, hook: &str, given: &[Node<'t>]) -> bool {
        let k = kinds();
        if !matches!(hook, "toRefs" | "toRef") || !self.is_from_vue(hook) {
            return false;
        }
        let state = given.first().filter(|state| state.is(k.identifier)).and_then(|state| self.declared.resolve(state.text(), *state));
        let Some(state) = state.filter(|state| !state.opaque && state.kind == CellKind::Reactive).map(|state| state.key.clone()) else { return false };
        if hook == "toRefs" && name.is(k.object_pattern) {
            for (local, key) in pattern_names(name) {
                let key = without_quote_marks(key.unwrap_or_default());
                if !key.is_empty() {
                    self.declared.declare_as(scope, local, CellKind::Ref, format!("{state}.{key}"));
                }
            }
            return true;
        }
        let Some(key) = given.get(1).filter(|key| hook == "toRef" && name.is(k.identifier) && key.is(k.string)) else { return false };
        self.declared.declare_as(scope, name.text(), CellKind::Ref, format!("{state}.{}", unquoted(key.text())));
        true
    }

    fn write(&mut self, target: Option<(String, &'t str)>, node: Node<'t>, falsy: bool) {
        if let Some((cell, name)) = target {
            self.writes.push(Write { cell: cell.into(), node: Some(node), line: self.index.line(node), spelling: name.into(), falsy });
        }
    }

    fn trigger(&mut self, cells: Cells, hook: &'t str, runs: Callback<'t>, at: Node<'t>, immediate: bool) {
        self.triggers.push(Trigger { cells, hook, runs, at, immediate });
    }

    fn read_call(&mut self, call: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(callee) = call.child(f.function) else { return };
        let given: Vec<Node> = arguments_of(call).collect();
        let first = given.first().copied();
        if callee.is(k.identifier) {
            self.read_named_call(call, callee.text(), &given);
            return;
        }
        if !callee.is(k.member_expression) {
            return;
        }
        let method = callee.text_of(f.property).unwrap_or_default();
        let object = callee.child(f.object);
        let name = object.filter(|object| object.is(k.identifier)).map(Node::text);
        let own = object.filter(|object| object.is(k.member_expression) && object.child_of(f.object, k.this).is_some());
        if self.uses.angular && method == "subscribe" && self.is_from("toObservable", |source| source == "@angular/core/rxjs-interop", false) {
            self.read_subscription(call, first);
        } else if self.uses.react && name == Some("React") && REACT_EFFECT.contains(&method) {
            if given.len() >= 2 {
                self.trigger(self.declared.listed_cells(given.get(1).copied()), method, callback_of(first), call, false);
            }
        } else if let Some(own) = own.filter(|_| self.uses.angular && matches!(method, "set" | "update")) {
            // `this.clubId.set(7)`, `this.picked.update((all) => …)`
            let signal = owner_class(call).and_then(|class| self.declared.named(class, own.text_of(f.property).unwrap_or_default()));
            let target = signal.filter(|signal| signal.kind == CellKind::Signal).map(|signal| (signal.key.clone(), signal.name));
            self.write(target, call, method == "set" && is_switched_off(&given));
        } else if let Some(name) = name.filter(|_| self.uses.vue && matches!(method, "push" | "replace")) {
            // `router.push({ query: … })`: the query changes below the same page.
            let is_router = around(call).any(|scope| self.routers.get(&scope.index()).is_some_and(|routers| routers.contains(name)));
            if is_router && first.is_some_and(|given| given.is(k.object) && stays_on_page(given)) {
                if let Some(route) = self.route_cell(call) {
                    let (cell, spelling) = (cell_path(&route.key, &["query"]).into(), format!("{}.query", route.name).into());
                    self.writes.push(Write { cell, node: Some(call), line: self.index.line(call), spelling, falsy: false });
                }
            }
        } else if self.uses.vue && MUTATORS.contains(&method) {
            self.write(self.declared.cell_of_target(object, true), call, false);
        }
    }

    /// The route of the page that is known at a node.
    ///
    // port: src/extractors/plugins/javascript/reactive-cells.ts#routeCell@276054ca565e
    fn route_cell(&self, at: Node<'t>) -> Option<&Cell<'t>> {
        around(at).find_map(|scope| self.declared.of_scope(scope).find(|cell| cell.kind == CellKind::Route))
    }

    /// A state of React that is given a value, or something that watches cells.
    fn read_named_call(&mut self, call: Node<'t>, name: &'t str, given: &[Node<'t>]) {
        let (first, second, options) = (given.first().copied(), given.get(1).copied(), given.get(2).copied());
        if self.uses.react {
            let mut scopes = around(call).filter(|around| is_scope(*around));
            let state = scopes.find_map(|scope| self.declared.of_scope(scope).find(|cell| cell.setter == Some(name)));
            self.write(state.map(|state| (state.key.clone(), name)), call, is_switched_off(given));
        }
        if self.uses.vue && VUE_WATCH.contains(&name) && self.is_from_vue(name) && given.len() >= 2 {
            let mut cells = self.declared.source_cells(first);
            if is_deep(options) {
                cells = cells.iter().map(|cell| whole(cell).into()).collect();
            }
            self.trigger(cells, name, callback_of(second), call, name == "watchImmediate" || is_option(options, "immediate"));
        } else if self.uses.vue && VUE_EFFECT.contains(&name) && self.is_from_vue(name) && first.is_some() {
            self.trigger(self.declared.reads_of(getter_of(first), None), name, callback_of(first), call, true);
        } else if self.uses.react && REACT_EFFECT.contains(&name) && self.is_from(name, is_of_react, false) && given.len() >= 2 {
            self.trigger(self.declared.listed_cells(second), name, callback_of(first), call, false);
        } else if self.uses.angular && name == "effect" && self.is_from(name, is_of_angular, false) && first.is_some() {
            if let Some(class) = owner_class(call) {
                self.trigger(self.declared.reads_of(getter_of(first), Some(class)), name, callback_of(first), call, false);
            }
        }
    }

    /// `toObservable(this.clubId).pipe(switchMap(() => this.load())).subscribe(run)`: a new value of the signal runs the
    /// callbacks of the operators and the last one.
    fn read_subscription(&mut self, call: Node<'t>, last: Option<Node<'t>>) {
        let Some(class) = owner_class(call) else { return };
        let Some((name, source)) = observed_signal(self.index, call, class) else { return };
        let Some(signal) = self.declared.named(class, name) else { return };
        let mut cells = signal.reads.clone();
        cells.insert(signal.key.as_str().into());
        let last = callback_of(last).node.map(|last| ("subscribe", last));
        for (hook, callback) in source.callbacks.into_iter().map(|callback| ("pipe", callback)).chain(last) {
            self.trigger(cells.clone(), hook, Callback { node: Some(callback), callee: None }, call, false);
        }
    }

    /// The template reads a ref without `.value`, and only what the script declares at its top.
    fn read_template(&mut self, template: &[TemplateStatement<'t>]) {
        let top = self.index.tree.root();
        for statement in template {
            for target in &statement.targets {
                let Some(cell) = self.declared.named(top, &target.root) else { continue };
                let is_below = !target.steps.is_empty() || target.mutated;
                let is_changed = match cell.kind {
                    CellKind::Ref | CellKind::Computed => true,
                    CellKind::Reactive => is_below,
                    _ => false,
                };
                if is_changed && !(cell.opaque && is_below) {
                    let path = cell_path(&cell.key, &steps_path(target.steps.iter().map(|step| step.as_deref()), target.mutated)).into();
                    self.writes.push(Write { cell: path, node: None, line: statement.line, spelling: cell.name.into(), falsy: target.falsy });
                }
            }
        }
    }

    /// Whether something elsewhere gives a value to what a callback waits for.
    fn is_written(&self, meeting: &WritesMeeting, trigger: &Trigger<'t>, callback: Node<'t>) -> bool {
        trigger.cells.iter().flat_map(|cell| meeting.of(cell)).any(|write| {
            let write = &self.writes[write];
            !write.node.is_some_and(|node| within(node, callback)) && !(write.falsy && is_truthy_only(trigger.hook))
        })
    }

    /// Each callback that a write runs is a function of its own.
    fn facts(self) -> CellFacts<'t> {
        let meeting = WritesMeeting::new(&self.writes);
        let mut names: Vec<(Node, String)> = Vec::new();
        let mut places: LookupMap<usize, usize> = LookupMap::new();
        for trigger in &self.triggers {
            let Some(callback) = trigger.runs.node.filter(|callback| self.is_written(&meeting, trigger, *callback)) else { continue };
            let place = *places.entry(callback.index()).or_insert(names.len());
            let name = held_name(trigger.hook, callback);
            if place == names.len() {
                names.push((callback, name));
            } else {
                names[place].1 = name;
            }
        }
        let mut facts = CellFacts::default();
        for (callback, name) in names {
            let count = facts.counts.entry(name.clone()).or_insert(0);
            *count += 1;
            facts.held.insert(callback.index(), numbered(name, *count).into());
        }
        let is_kept = |trigger: &Trigger| match trigger.runs.node {
            Some(callback) => !trigger.cells.is_empty() && facts.held.contains_key(&callback.index()),
            None => trigger.runs.callee.is_some() && (!trigger.cells.is_empty() || trigger.immediate),
        };
        facts.triggers = self.triggers.into_iter().filter(is_kept).collect();
        facts.writes = self.writes;
        facts
    }
}

/// The names that an object pattern gives, each with the key it is taken from.
pub fn pattern_names<'t>(pattern: Node<'t>) -> impl Iterator<Item = (&'t str, Option<&'t str>)> {
    pattern.named_children().filter_map(pattern_name)
}

pub fn pattern_name(member: Node<'_>) -> Option<(&str, Option<&str>)> {
    if member.is(kinds().shorthand_property_identifier_pattern) {
        return Some((member.text(), Some(member.text())));
    }
    let local = member.child_of(fields().value, kinds().identifier).filter(|_| member.is(kinds().pair_pattern))?;
    Some((local.text(), member.text_of(fields().key)))
}

/// Whether a call is given nothing but a value that switches off.
fn is_switched_off(given: &[Node]) -> bool {
    matches!(given, [value] if is_falsy(value.text()))
}

/// `{ query }`, `{ query, name: route.name }`: only the query of the page changes.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#staysOnPage@3436972849ca
fn stays_on_page(given: Node) -> bool {
    let (k, f) = (kinds(), fields());
    let mut has_query = false;
    for member in given.named_children() {
        if member.is(k.shorthand_property_identifier) && member.text() == "query" {
            has_query = true;
        }
        if !member.is(k.pair) {
            continue;
        }
        let is_same_page = || js_regex!(r"^(?:route|this\.\$route)\.(?:name|path)$").test(member.text_of(f.value).unwrap_or_default());
        match member.text_of(f.key).map(without_quote_marks) {
            Some("query") => has_query = true,
            Some("params") => return false,
            Some("name" | "path") if !is_same_page() => return false,
            _ => {}
        }
    }
    has_query
}

/// The signal that a subscription listens to through `toObservable(this.club)`, in place or in a field of the class.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#toObservableSource@f55cedf9a251
fn observed_signal<'t>(index: &Index<'t>, call: Node<'t>, class: Node<'t>) -> Option<(&'t str, Source<'t>)> {
    let (k, f) = (kinds(), fields());
    let source = subscribe_chain(call)?;
    let mut root = source.root;
    if root.is(k.member_expression) && root.child_of(f.object, k.this).is_some() {
        let name = root.text_of(f.property);
        let mut members = index.below(class, k.public_field_definition).chain(index.below(class, k.field_definition));
        root = members.find(|field| field_name(*field) == name)?.child(f.value)?;
    }
    if !root.is(k.call_expression) || root.text_of(f.function) != Some("toObservable") {
        return None;
    }
    let signal = first_argument(root).filter(|signal| signal.is(k.member_expression) && signal.child_of(f.object, k.this).is_some())?;
    Some((signal.text_of(f.property).filter(|name| !name.is_empty())?, source))
}

#[cfg(test)]
mod tests {
    use crate::reactive_cells::shown::{cells, lines};

    #[test]
    fn a_watcher_runs_when_its_cells_change() {
        let text = r#"import { ref, reactive, computed, watch, watchEffect } from "vue";
const page = ref(1);
const filters = reactive({ league: "", car: { speed: 1 } });
const label = computed(() => `${page.value} ${filters.league}`);
const goals = ref([]);
const { league } = toRefs(filters);
function reset() {
  page.value = 0;
  filters.league = "";
  filters.car.speed = 2;
  goals.value.push(1);
  goals.value[0].name = null;
  league.value = "a";
}
watch(page, load);
watch([label, goals], () => load(), { deep: true, immediate: true });
watch(() => filters.car, () => load(), { deep: true });
watchEffect(() => { if (page.value) load(goals.value.length); });
whenever(page, () => load());
{
  const page = ref(2);
  page.value = 3;
}
page.value++;
/*tpl-write f:page m:goals*/
function load() {}
"#;
        let functions = [
            lines("reset", 7, 14),
            lines("<watch@16>", 16, 16),
            lines("<watch@17>", 17, 17),
            lines("<watchEffect@18>", 18, 18),
            lines("<whenever@19>", 19, 19),
            lines("load", 26, 26),
        ];
        let want = [
            r#"{"writes":[{"cell":"1:page","function":"reset","line":8,"spelling":"page","falsy":true},"#,
            r#"{"cell":"1:filters.league","function":"reset","line":9,"spelling":"filters","falsy":true},"#,
            r#"{"cell":"1:filters.car.speed","function":"reset","line":10,"spelling":"filters"},"#,
            r#"{"cell":"1:goals.[]","function":"reset","line":11,"spelling":"goals"},"#,
            r#"{"cell":"1:goals.[]","function":"reset","line":12,"spelling":"goals","falsy":true},"#,
            r#"{"cell":"1:filters.league","function":"reset","line":13,"spelling":"league"},"#,
            r#"{"cell":"1:page","function":"<setup>","line":25,"spelling":"page","falsy":true},"#,
            r#"{"cell":"1:goals.[]","function":"<setup>","line":25,"spelling":"goals"}],"triggers":[{"cells":["1:page"],"function":"load","line":15},"#,
            r#"{"cells":["1:filters.league*","1:goals*","1:label*","1:page*"],"function":"<watch@16>","line":16,"immediate":true},"#,
            r#"{"cells":["1:filters.car*"],"function":"<watch@17>","line":17},{"cells":["1:goals*","1:page*"],"#,
            r#""function":"<watchEffect@18>","line":18,"immediate":true},{"cells":["1:page"],"function":"<whenever@19>","line":19,"truthyOnly":true}],"#,
            r#""component":true}"#,
        ];
        assert_eq!(cells(text, &functions), want.concat());
    }

    #[test]
    fn an_effect_runs_when_a_state_in_its_list_changes() {
        let text = r#"import React, { useState, useEffect } from "react";
export function ClubPage({ id }) {
  const [page, setPage] = useState(1);
  const [club, setClub] = React.useState<Club>(null);
  const rows = useMemo(() => page * 2, [page]);
  const loadNext = () => {
    setPage(page + 1);
    setClub(null);
  };
  useEffect(() => { load(page); }, [page, rows]);
  useEffect(() => { load(club); });
  React.useLayoutEffect(() => { load(club.name); }, [club?.name]);
  useEffect(() => {}, []);
  useEffect(load, [id, club]);
  return <button onClick={() => setPage(0)} />;
}
"#;
        let functions = [
            lines("ClubPage", 2, 16),
            lines("loadNext", 6, 9),
            lines("<useEffect@10>", 10, 10),
            lines("<useEffect@11>", 11, 11),
            lines("<useLayoutEffect@12>", 12, 12),
            lines("load", 20, 20),
        ];
        let want = [
            r#"{"writes":[{"cell":"2:page","function":"loadNext","line":7,"spelling":"setPage"},"#,
            r#"{"cell":"2:club","function":"loadNext","line":8,"spelling":"setClub","falsy":true},"#,
            r#"{"cell":"2:page","function":"ClubPage","line":15,"spelling":"setPage","falsy":true}],"triggers":[{"cells":["2:page"],"#,
            r#""function":"<useEffect@10>","line":10},{"cells":["2:club"],"function":"<useLayoutEffect@12>","line":12},{"cells":["2:club"],"#,
            r#""function":"load","line":14}]}"#,
        ];
        assert_eq!(cells(text, &functions), want.concat());
    }

    #[test]
    fn an_effect_of_a_class_runs_when_its_signals_change() {
        let text = r#"import { Component, computed, effect, model, signal } from "@angular/core"; import { toObservable } from "@angular/core/rxjs-interop";
@Component({ selector: "club" })
export class ClubPage {
  readonly page = signal(1);
  readonly name = model<string>("");
  readonly next = computed(() => this.page() + 1);
  readonly watcher = effect(() => this.load(this.next()));
  constructor() {
    effect(() => { this.load(this.name()); });
    toObservable(this.page).subscribe((page) => this.load(page));
  }
  turn() {
    this.page.set(2);
    this.page.update((page) => page + 1);
    this.name.set("");
  }
  load(page) {}
}
"#;
        let functions = [
            lines("<effect@7>", 7, 7),
            lines("ClubPage.constructor", 8, 11),
            lines("<effect@9>", 9, 9),
            lines("<subscribe@10>", 10, 10),
            lines("<toObservable@10>", 10, 10),
            lines("ClubPage.turn", 12, 16),
        ];
        let want = [
            r#"{"writes":[{"cell":"3:page","function":"ClubPage.turn","line":13,"spelling":"page"},"#,
            r#"{"cell":"3:page","function":"ClubPage.turn","line":14,"spelling":"page"},"#,
            r#"{"cell":"3:name","function":"ClubPage.turn","line":15,"spelling":"name","falsy":true}],"triggers":[{"cells":["3:next","3:page"],"#,
            r#""function":"<effect@7>","line":7},{"cells":["3:name"],"function":"<effect@9>","line":9},{"cells":["3:page"],"#,
            r#""function":"<subscribe@10>","line":10}]}"#,
        ];
        assert_eq!(cells(text, &functions), want.concat());
    }

    #[test]
    fn a_change_of_the_query_runs_what_reads_the_route() {
        let text = r#"import { useRoute, useRouter } from "vue-router";
const route = useRoute();
const router = useRouter();
watch(() => route.query.page, () => load());
function turn(page) {
  router.push({ query: { page } });
  router.replace({ name: route.name, query: { page } });
  router.push({ path: "/clubs", query: { page } });
}
"#;
        let functions = [lines("<watch@4>", 4, 4), lines("turn", 5, 9)];
        let want = [
            r#"{"writes":[{"cell":"1:route.query","function":"turn","line":6,"spelling":"route.query"},"#,
            r#"{"cell":"1:route.query","function":"turn","line":7,"spelling":"route.query"}],"triggers":[{"cells":["1:route.query.page"],"#,
            r#""function":"<watch@4>","line":4}]}"#,
        ];
        assert_eq!(cells(text, &functions), want.concat());
    }

    #[test]
    fn what_is_in_an_element_of_the_page_is_no_state() {
        let text = r#"const box = ref<HTMLDivElement | null>(null);
const page = ref(1);
watch(box, () => load());
watch(page, () => load());
function run() {
  box.value.focused = true;
  page.value = 2;
}
"#;
        let functions = [lines("<watch@3>", 3, 3), lines("<watch@4>", 4, 4), lines("run", 5, 8)];
        let want = [
            r#"{"writes":[{"cell":"1:page","function":"run","line":7,"spelling":"page"}],"triggers":[{"cells":["1:page"],"#,
            r#""function":"<watch@4>","line":4}]}"#,
        ];
        assert_eq!(cells(text, &functions), want.concat());
        assert_eq!(cells("const page = 1;", &[]), "");
    }
}
