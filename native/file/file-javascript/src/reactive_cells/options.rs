//! The watchers of a component that is written as an object of options (`watch: { page() {} }`).

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::parts::{
    cell_path, chain_of, getter_of, groups, is_falsy, is_function_value, is_object_of, is_option, member_key, read_path, steps_path, whole, Callback, MUTATORS,
};
use super::{options_watchers, CellFacts, Cells, TemplateStatement, Trigger, Watch, WatchCallback, Write};
use crate::index::Index;
use crate::node_utils::is_name;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// The names in a component's other groups: a watcher of the same name is another function.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#ownMembers@2e94a1c50706
pub fn own_members<'t>(options: Node<'t>) -> LookupSet<&'t str> {
    ["methods", "computed"].into_iter().flat_map(|key| groups(options, key)).flat_map(Node::named_children).filter_map(member_key).collect()
}

/// What one member of the `watch` group runs.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#watchOf@fa52d1af331d
pub fn watch_of<'t>(index: &Index<'t>, member: Node<'t>, taken: &LookupSet<&str>) -> Vec<Watch<'t>> {
    let (k, f) = (kinds(), fields());
    let Some(key) = member_key(member).filter(|key| js_regex!(r"^[\w$]+(?:\.[\w$]+)*$").test(*key)) else { return Vec::new() };
    let is_named = is_name(key) && !taken.contains(key);
    let callback = |node: Node<'t>, direct: bool| {
        if node.is(k.method_definition) || is_function_value(node) {
            let name = if direct && is_named { key.into() } else { format!("<watch@{}>", index.line(node)).into() };
            return Some(WatchCallback { name: Some(name), node: Some(node), callee: None });
        }
        let callee = Some(unquoted(node.text())).filter(|callee| !callee.is_empty());
        node.is(k.string).then_some(WatchCallback { name: None, node: None, callee })
    };
    let watch = |deep, immediate, callbacks| Watch { member, path: key.into(), deep, immediate, callbacks };
    if member.is(k.method_definition) {
        return vec![watch(false, false, callback(member, true).into_iter().collect())];
    }
    let mut found = Vec::new();
    let mut left: Vec<(Node, bool)> = member.child(f.value).map(|value| (value, true)).into_iter().collect();
    while let Some((value, direct)) = left.pop() {
        if value.is(k.object) {
            let handlers = value.named_children().filter(|member| member_key(*member) == Some("handler"));
            let handlers = handlers.filter_map(|handler| if handler.is(k.pair) { handler.child(f.value) } else { Some(handler) });
            let callbacks: Vec<_> = handlers.filter_map(|handler| callback(handler, false)).collect();
            if !callbacks.is_empty() {
                found.push(watch(is_option(Some(value), "deep"), is_option(Some(value), "immediate"), callbacks));
            }
        } else if value.is(k.array) {
            let from = left.len();
            left.extend(value.named_children().map(|element| (element, false)));
            left[from..].reverse();
        } else if let Some(callback) = callback(value, direct) {
            found.push(watch(false, false, vec![callback]));
        }
    }
    found
}

/// Keys that beside `watch` only the options of a component have.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#OPTION_SIBLINGS@a2316684dd61
const OPTION_SIBLINGS: [&str; 12] =
    ["data", "methods", "computed", "props", "setup", "created", "mounted", "components", "emits", "mixins", "template", "render"];

/// The objects of options that watch something.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#optionsObjects@549f01983ca9
pub fn options_objects<'t>(index: &Index<'t>) -> Vec<Node<'t>> {
    let is_component = |object: &Node| object.named_children().filter_map(member_key).any(|key| OPTION_SIBLINGS.contains(&key));
    index.of(kinds().object).filter(|object| groups(*object, "watch").next().is_some()).filter(is_component).collect()
}

/// The bodies of a component's computed members.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#computedMembers@945d253b2c8b
pub fn computed_members(options: Node<'_>) -> LookupMap<&str, Node<'_>> {
    let mut members = LookupMap::new();
    for member in groups(options, "computed").flat_map(Node::named_children) {
        let body = if member.is(kinds().method_definition) { member.child(fields().body) } else { getter_of(member.child(fields().value)) };
        if let (Some(key), Some(body)) = (member_key(member).filter(|key| !key.is_empty()), body) {
            members.insert(key, body);
        }
    }
    members
}

/// The cells a computed member reads, also through the computed members it reads. One that is used whole or measured is read with
/// all below it.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#computedReads@278474bfa9b0
fn computed_reads<'t>(index: &Index<'t>, computed: &LookupMap<&str, Node<'t>>, name: &str, scope: u32) -> Cells {
    let mut cells = Vec::new();
    let mut known = LookupSet::from_iter([name]);
    let mut left = vec![name];
    while let Some(body) = left.pop().and_then(|name| computed.get(name)) {
        for this in index.below(*body, kinds().this).filter(|this| is_object_of_member(*this)) {
            let read = read_path(this);
            // `$store`, `$route` and `$refs` are not the component's data.
            let Some((first, rest)) = read.path.split_first().filter(|(first, _)| !first.starts_with('$')) else { continue };
            if !computed.contains_key(*first) {
                let cell = cell_path(&format!("{scope}:{first}"), rest);
                cells.push(if read.deep { cell + "*" } else { cell }.into());
            } else if known.insert(first) {
                left.push(first);
            }
        }
    }
    cells.into_iter().collect()
}

/// Whether a member is taken of a node by its name.
pub fn is_object_of_member(node: Node) -> bool {
    node.parent().is_some_and(|around| around.is(kinds().member_expression) && is_object_of(node, around))
}

/// The component whose `this` a node has: in a member of the options or of one of their groups, also in the arrow functions in it.
/// Any other function has a `this` of its own.
fn component_of<'t>(node: Node<'t>, components: &LookupSet<usize>) -> Option<Node<'t>> {
    let k = kinds();
    let function = node.ancestors().find(|around| around.is_one_of(&[k.method_definition, k.function_expression, k.function_declaration]))?;
    let is_component = |node: &Node| components.contains(&node.index());
    let holder = if function.is(k.method_definition) { function.parent() } else { function.parent().filter(|pair| pair.is(k.pair))?.parent() };
    let holder = holder.filter(|holder| holder.is(k.object))?;
    if is_component(&holder) {
        return Some(holder);
    }
    holder.parent().filter(|group| group.is(k.pair))?.parent().filter(is_component)
}

/// A watcher runs when a function of the same component gives `this.page` a value. The scope of the cells is the object of options.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#withOptionsApi@c951919231c0
pub fn add_options_api<'t>(index: &Index<'t>, facts: &mut CellFacts<'t>, template: &[TemplateStatement<'t>]) {
    let (k, f) = (kinds(), fields());
    if !index.text.contains("watch") {
        return;
    }
    let components = options_objects(index);
    if components.is_empty() {
        return;
    }
    for options in &components {
        let scope = index.line(*options);
        let computed = computed_members(*options);
        for watch in options_watchers(index, *options) {
            let cell = format!("{scope}:{}", watch.path);
            // A watcher of a computed member runs when something changes that this reads.
            let mut cells = if computed.contains_key(&*watch.path) { computed_reads(index, &computed, &watch.path, scope) } else { Cells::new() };
            cells.insert(if watch.deep { whole(&cell) } else { cell }.into());
            for WatchCallback { name, node, callee } in watch.callbacks {
                if let (Some(name), Some(node)) = (name, node) {
                    facts.option_names.insert(node.index(), name);
                }
                let runs = Callback { node, callee };
                facts.triggers.push(Trigger { cells: cells.clone(), hook: "watch", runs, at: watch.member, immediate: watch.immediate });
            }
        }
    }
    let scopes: LookupSet<usize> = components.iter().map(|options| options.index()).collect();
    let write = |target: Option<Node<'t>>, mutated: bool, node: Node<'t>, falsy: bool| {
        let (root, steps) = chain_of(target?);
        let name = steps.first().copied().flatten().filter(|_| root.is_some_and(|root| root.is(k.this)))?;
        let scope = index.line(component_of(target?, &scopes)?);
        let path = steps_path(steps.iter().copied(), mutated);
        let cell = cell_path(&format!("{scope}:{}", path[0]), &path[1..]).into();
        Some(Write { cell, node: Some(node), line: index.line(node), spelling: name.into(), falsy })
    };
    for node in index.of_kinds(&[k.assignment_expression, k.augmented_assignment_expression, k.update_expression, k.call_expression]) {
        facts.writes.extend(if node.is(k.call_expression) {
            let callee = node.child_of(f.function, k.member_expression);
            let callee = callee.filter(|callee| callee.text_of(f.property).is_some_and(|method| MUTATORS.contains(&method)));
            callee.and_then(|callee| write(callee.child(f.object), true, node, false))
        } else {
            write(written_target(node), false, node, is_falsy_write(node))
        });
    }
    // The template names the component's data without `this`.
    for statement in template {
        for target in &statement.targets {
            for options in &components {
                let key = format!("{}:{}", index.line(*options), target.root);
                let cell = cell_path(&key, &steps_path(target.steps.iter().map(|step| step.as_deref()), target.mutated)).into();
                facts.writes.push(Write { cell, node: None, line: statement.line, spelling: target.root.clone(), falsy: target.falsy });
            }
        }
    }
}

/// What an assignment, `+=` or `++` gives a value.
pub fn written_target(node: Node<'_>) -> Option<Node<'_>> {
    node.child(if node.is(kinds().update_expression) { fields().argument } else { fields().left })
}

/// Whether an assignment only switches something off.
pub fn is_falsy_write(node: Node) -> bool {
    node.is(kinds().assignment_expression) && node.text_of(fields().right).is_some_and(|value| is_falsy(model::trim(value)))
}

#[cfg(test)]
mod tests {
    use crate::reactive_cells::shown::{cells, lines};

    /// Each of 1,000 watchers waits for all that the computed members behind its own one read.
    #[test]
    fn many_watchers_of_many_cells_are_read() {
        let many = |one: &dyn Fn(usize) -> String| (0..1_000).map(one).collect::<String>();
        let computed = many(&|n| format!("c{n}() {{ return this.c{} + this.p{n}; }},\n", n + 1));
        let watch = many(&|n| format!("c{n}: 'go',\n"));
        let text = format!("export default {{ methods: {{ go() {{ this.p999 = 2; this.club = 1; }} }},\ncomputed: {{ {computed} }}, watch: {{ {watch} }} }};");
        let found = cells(&text, &[lines("go", 1, 1)]);
        assert!(
            found.starts_with(r#"{"writes":[{"cell":"1:p999","function":"go","line":1,"spelling":"p999"}],"triggers":["#),
            "{}",
            &found[..100.min(found.len())]
        );
        assert_eq!(found.matches(r#""1:p999""#).count(), 1_001);
    }

    #[test]
    fn the_watchers_of_a_component_run_when_its_data_changes() {
        let text = r#"export default {
  data() { return { page: 1, filters: {}, club: null, total: 0 }; },
  computed: {
    next() { return this.page + 1; },
    both: { get() { return this.next + this.filters.league; }, set(value) {} },
  },
  watch: {
    page() { this.load(); },
    "filters.league": { handler: "load", immediate: true },
    club: { handler(club) { this.show(club); }, deep: true },
    next: function () { this.load(); },
    both: [function () { this.load(); }, "load"],
    "$route.query": "load",
    "a-b"() {},
  },
  created() {
    this.$watch("total", () => this.load());
    this.$watch(() => this.page, this.load);
  },
  methods: {
    load() {
      this.page = 0;
      this.filters.league = "";
      this.club.name = "a";
      this.club = null;
      this.total++;
      this.other = 1;
    },
    show() { this.club.rows.push(1); },
  },
};
/*tpl-write -:page m:club.rows*/
"#;
        let functions = [
            lines("watch:page", 8, 8),
            lines("page", 8, 8),
            lines("handler", 10, 10),
            lines("<watch@10>", 10, 10),
            lines("<watch@11>", 11, 11),
            lines("next", 11, 11),
            lines("<watch@12>", 12, 12),
            lines("created", 16, 19),
            lines("<$watch@17>", 17, 17),
            lines("load", 21, 28),
            lines("show", 29, 29),
        ];
        let want = [
            r#"{"writes":[{"cell":"1:page","function":"load","line":22,"spelling":"page","falsy":true},"#,
            r#"{"cell":"1:filters.league","function":"load","line":23,"spelling":"filters","falsy":true},"#,
            r#"{"cell":"1:club.name","function":"load","line":24,"spelling":"club"},"#,
            r#"{"cell":"1:club","function":"load","line":25,"spelling":"club","falsy":true},"#,
            r#"{"cell":"1:club.rows.[]","function":"show","line":29,"spelling":"club"},"#,
            r#"{"cell":"1:page","function":"<setup>","line":32,"spelling":"page"},"#,
            r#"{"cell":"1:club.rows.[]","function":"<setup>","line":32,"spelling":"club"}],"triggers":[{"cells":["1:page"],"#,
            r#""function":"page","line":8},{"cells":["1:filters.league"],"function":"load","line":9,"immediate":true},{"cells":["1:club*"],"#,
            r#""function":"<watch@10>","line":10},{"cells":["1:next","1:page"],"function":"<watch@11>","line":11},"#,
            r#"{"cells":["1:both","1:filters.league","1:page"],"function":"<watch@12>","line":12},{"cells":["1:both","1:filters.league","1:page"],"#,
            r#""function":"load","line":12},{"cells":["1:$route.query"],"function":"load","line":13}],"component":true}"#,
        ];
        assert_eq!(cells(text, &functions), want.concat());
    }
}
