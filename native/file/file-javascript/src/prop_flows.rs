//! How a value moves between components: what a component gives to those that it uses, and who writes that.

use std::cell::LazyCell;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::trim;

use crate::index::Index;
use crate::node_utils::{innermost, innermost_by_line, is_name, NamedLines};
use crate::prop_bindings::{attached, template_of, Attached, Bound, NOT_PROPS};
use crate::records::{ArgumentLocals, PropFlows, PropWatcher, PropWrite, RegisteredBy, StateSource, Text, Write, SETUP};
use crate::shared::node_helpers::enclosing_function_node;
use crate::shared::text_scan::LineStarts;
use crate::syntax::{fields, kinds, Steps};

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: jsx_attribute, jsx_opening_element, jsx_self_closing_element;
        fields: ;
    }
}

// port: src/extractors/plugins/javascript/prop-flows.ts#propFlows@b789a6c22a82
pub fn prop_flows<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Option<PropFlows<'t>> {
    let known = known_names(index, functions);
    let bindings = if index.file.path.ends_with(".vue") {
        bound_in_template(index, functions)
    } else if js_regex!(r"<[A-Z]").test(index.file.text) {
        bound_in_jsx(index, functions, &known)
    } else {
        Vec::new()
    };
    let flows = PropFlows { watchers: watchers(index, functions), bindings, argument_locals: argument_locals(index, functions, &known) };
    let none = flows.watchers.is_empty() && flows.bindings.is_empty() && flows.argument_locals.is_empty();
    (!none).then_some(flows)
}

/// What runs when who uses the component changes one of its properties.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#propFlows@b789a6c22a82
fn watchers<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Vec<PropWatcher<'t>> {
    let facts = index.cells();
    let of_file =
        LazyCell::new(|| -> Vec<NamedLines> { functions.iter().filter(|function| !js_regex!(r"^<\w+@\d+").test(&*function.name)).cloned().collect() });
    let mut found: Vec<PropWatcher> = Vec::new();
    for trigger in &facts.prop_triggers {
        let name = match (trigger.runs.node, trigger.runs.callee) {
            (Some(callback), _) => facts.held.get(&callback.index()).cloned(),
            (None, callee) => callee.map(Text::from),
        };
        let Some(function) = name.filter(|name| functions.iter().any(|function| function.name == *name)) else { continue };
        let line = index.line(trigger.at);
        let registered_by = trigger
            .held_here
            .then(|| RegisteredBy { function: innermost(&of_file, line).map_or(SETUP.into(), |function| function.name.clone()), hook: trigger.hook.into() });
        for prop in &trigger.props {
            if !found.iter().any(|row| row.prop == *prop && row.function == function) {
                found.push(PropWatcher { prop: (*prop).into(), function: function.clone(), line, registered_by: registered_by.clone() });
            }
        }
    }
    found
}

/// `Club` of `Club | null | undefined`. Two classes, a generic type and an object type are none.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#singleTypeName@5363fd9c912d
fn single_type_name(text: &str) -> Option<&str> {
    let mut parts = text.split('|').map(trim).filter(|part| !matches!(*part, "" | "null" | "undefined"));
    let name = parts.next()?;
    (parts.next().is_none() && is_name(name)).then_some(name)
}

/// What `useState(init)` holds: the type that it is given, else the class that is made or the function that is called there,
/// also inside `() => …`.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#useStateValue@5378a0f093c5
fn use_state_value(call: Node<'_>) -> Option<StateSource<'_>> {
    let (k, f) = (kinds(), fields());
    let of_type = |name: &'_ str| Some(StateSource { of: Some(name.to_string().into()), factory: None });
    if let Some(types) = call.child(f.type_arguments) {
        let mut types = types.named_children();
        let named = single_type_name(types.next()?.text())?;
        return if types.next().is_none() { of_type(named) } else { None };
    }
    let mut init = call.child(f.arguments)?.named_child(0)?;
    if init.is_one_of(&[k.arrow_function, k.function_expression]) {
        init = init.child(f.body).filter(|body| !body.is(k.statement_block))?;
    }
    while init.is(k.parenthesized_expression) {
        init = init.named_child(0)?;
    }
    if init.is(k.new_expression) {
        return of_type(init.child_of(f.constructor, k.identifier)?.text());
    }
    let factory = init.child_of(f.function, k.identifier).filter(|_| init.is(k.call_expression))?;
    Some(StateSource { of: None, factory: Some(factory.text().into()) })
}

/// `<ClubPanel api={api} />` gives a component a name of the file. One of `const [api] = useState(…)` states what it holds.
///
/// Each use of a component has a row of its own (`*`), so that one without a property counts against its type, and a value
/// that is spread out (`...`) has one too.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#jsxValueBindings@54b8160750cb
fn bound_in_jsx<'t>(index: &Index<'t>, functions: &[NamedLines<'t>], known: &LookupSet<Text<'t>>) -> Vec<PropWrite<'t>> {
    let (k, f, more) = (kinds(), fields(), more::kinds());
    let reads_state = index.file.text.contains("useState");
    let mut bindings = Vec::new();
    for tag in index.of_kinds(&[more.jsx_opening_element, more.jsx_self_closing_element]) {
        let component = tag.text_of(f.name).unwrap_or_default();
        // A component of a library is none of the project.
        if !js_regex!(r"^[A-Z][\w$]*$").test(component) || !known.contains(component) {
            continue;
        }
        let function = innermost(functions, index.line(tag)).map(|function| function.name.clone()).filter(|name| !name.is_empty());
        let bound = |prop: &'t str, node: Node| PropWrite { component: component.into(), prop: prop.into(), line: index.line(node), ..PropWrite::default() };
        bindings.push(bound("*", tag));
        for attribute in tag.named_children() {
            if attribute.is(k.jsx_expression) {
                bindings.push(bound("...", attribute));
                continue;
            }
            let Some(name) = attribute.named_child(0).filter(|name| attribute.is(more.jsx_attribute) && name.is(k.property_identifier)) else { continue };
            if NOT_PROPS.contains(&name.text()) || js_regex!(r"^on[A-Z]").test(name.text()) {
                continue;
            }
            let given = bound(name.text(), attribute);
            let value = attribute.named_child(1).filter(|value| value.is(k.jsx_expression)).and_then(|value| value.named_child(0));
            bindings.push(match value.filter(|value| value.is(k.identifier)) {
                Some(value) => {
                    let state = if reads_state { use_state_of(index, value) } else { None };
                    PropWrite { local: value.text().into(), state, function: function.clone(), ..given }
                }
                None => given,
            });
        }
    }
    bindings
}

/// The names that a file loads, but for those of whole modules, and the functions that it declares.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#knownNames@1f61349fac14
fn known_names<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> LookupSet<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let named = index.of(k.import_specifier).filter_map(|name| name.child(f.alias).or_else(|| name.child(f.name)));
    let whole = index.of(k.import_clause).flat_map(Node::named_children).filter(|name| name.is(k.identifier));
    functions.iter().map(|function| function.name.clone()).chain(named.chain(whole).map(|name| name.text().into())).collect()
}

/// The `useState` that declares a name, as the first of its pair, in the nearest function around it that has one. Two in one
/// function leave it open.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#useStateOf@56f56f8dce89
fn use_state_of<'t>(index: &Index<'t>, name: Node<'t>) -> Option<StateSource<'t>> {
    let (k, f) = (kinds(), fields());
    let mut scope = enclosing_function_node(index, name);
    while let Some(function) = scope {
        let declares = |declaration: &Node<'t>| {
            declaration.child_of(f.name, k.array_pattern).and_then(|pair| pair.named_child(0)).is_some_and(|first| first.text() == name.text())
        };
        let mut found = index.below(function, k.variable_declarator).filter(declares);
        if let Some(declaration) = found.next() {
            let value = declaration.child_of(f.value, k.call_expression).filter(|_| found.next().is_none())?;
            return if js_regex!(r"^(?:React\.)?useState$").test(value.text_of(f.function)?) { use_state_value(value) } else { None };
        }
        scope = enclosing_function_node(index, function);
    }
    None
}

/// `refresh(api)`: a call of a function that the file declares or loads, with the names that it is given by their places and
/// nothing for any other argument. A function that is handed on is called with arguments that no call here states.
///
/// One function states the same call only once, by the text that names it.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#typedLocalArguments@4a8e46b85706
fn argument_locals<'t>(index: &Index<'t>, functions: &[NamedLines<'t>], known: &LookupSet<Text<'t>>) -> Vec<ArgumentLocals<'t>> {
    let (k, f) = (kinds(), fields());
    let around = innermost_by_line(functions);
    let mut seen: LookupSet<String> = LookupSet::default();
    let mut rows = Vec::new();
    let mut add = |callee: Node<'t>, at: Node<'t>, args: Option<Vec<Option<Text<'t>>>>| {
        let line = index.line(at);
        let function = around.get(line as usize).copied().flatten().map_or_else(|| SETUP.into(), |function| function.name.clone());
        let given =
            args.as_ref().map_or_else(|| "ref".to_string(), |args| args.iter().map(|arg| arg.as_deref().unwrap_or_default()).collect::<Vec<_>>().join(","));
        if seen.insert([&*function, "\0", callee.text(), "\0", &given].concat()) {
            rows.push(ArgumentLocals { callee: callee.text().into(), line, function, reference: args.is_none(), args: args.unwrap_or_default() });
        }
    };
    for call in index.of(k.call_expression) {
        let callee = call.child_of(f.function, k.identifier).filter(|callee| known.contains(callee.text()));
        let (Some(callee), Some(arguments)) = (callee, call.child(f.arguments)) else { continue };
        let name = |argument: Node<'t>| (argument.is(k.identifier) && argument.text() != "undefined").then(|| argument.text().into());
        add(callee, call, Some(arguments.named_children().map(name).collect()));
    }
    let mut handed = |node: Node<'t>| {
        if node.is_one_of(&[k.identifier, k.shorthand_property_identifier]) && known.contains(node.text()) {
            add(node, node, None);
        }
    };
    let holders = [k.arguments, k.array, k.jsx_expression, k.return_statement, k.object, k.pair, k.variable_declarator, k.assignment_expression];
    for holder in index.of_kinds(&holders) {
        if holder.is_one_of(&[k.pair, k.variable_declarator]) {
            holder.child(f.value).into_iter().for_each(&mut handed);
        } else if holder.is(k.assignment_expression) {
            holder.child(f.right).into_iter().for_each(&mut handed);
        } else {
            holder.named_children().for_each(&mut handed);
        }
    }
    rows
}

/// `:query="passedQuery"` in a template gives a component a name of the script, with the functions that write it.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#vueValueBindings@6d020fc736ce
// port: src/extractors/plugins/javascript/prop-flows.ts#NOT_PROPS@35b68b727657
fn bound_in_template<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Vec<PropWrite<'t>> {
    let raw = index.file.text;
    let Some((start, template)) = template_of(raw) else { return Vec::new() };
    let (scoped, lines) = (template_scope_names(template), LineStarts::of(raw));
    let mut writes: Option<LookupMap<&'t str, Vec<Write<'t>>>> = None;
    let mut bindings = Vec::new();
    for Attached { component, bound, value, at } in attached(template) {
        let Bound::Value(prop) = bound else { continue };
        let given = PropWrite { component: component.into(), prop: prop.into(), line: lines.line(start + at), ..PropWrite::default() };
        let value = trim(value);
        bindings.push(if !is_name(value) || scoped.contains(value) {
            given
        } else {
            let writes = writes.get_or_insert_with(|| ref_writes(index, functions));
            PropWrite { local: value.into(), writes: writes.get(value).cloned().unwrap_or_default(), ..given }
        });
    }
    bindings
}

/// The names that a template declares itself (`v-for="club in clubs"`, `#default="{ club }"`, `slot-scope`): none of the script.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#templateScopeNames@da0bbe0a175a
fn template_scope_names(template: &str) -> LookupSet<&str> {
    let loops = js_regex!(r#"\bv-for\s*=\s*"([^"]*?)\s+(?:in|of)\s"#, "g").match_all(template);
    let slots = js_regex!(r#"(?:\s#[\w-]+|\bv-slot(?::[\w-]+)?|\bslot-scope)\s*=\s*"([^"]*)""#, "g").match_all(template);
    let declared = loops.into_iter().chain(slots).filter_map(|found| found.get(1));
    declared.flat_map(|declared| js_regex!(r"[A-Za-z_$][\w$]*", "g").match_all(declared)).map(|name| name.as_str()).collect()
}

/// The functions that give a value to a ref (`passedQuery.value = x`, `passedQuery.value += 1`), by the name of the ref.
///
// port: src/extractors/plugins/javascript/prop-flows.ts#refWrites@61e8c4aa0c3e
fn ref_writes<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> LookupMap<&'t str, Vec<Write<'t>>> {
    let (k, f) = (kinds(), fields());
    let mut writes: LookupMap<&'t str, Vec<Write<'t>>> = LookupMap::new();
    for write in index.of_kinds(&[k.assignment_expression, k.augmented_assignment_expression, k.update_expression]) {
        let target = write.child_of(if write.is(k.update_expression) { f.argument } else { f.left }, k.member_expression);
        let of_value = target.filter(|target| target.text_of(f.property) == Some("value")).and_then(|target| target.child_of(f.object, k.identifier));
        let (Some(name), line) = (of_value.map(Node::text), index.line(write)) else { continue };
        let Some(function) = innermost(functions, line).map(|function| &function.name).filter(|function| !function.is_empty()) else { continue };
        let writes = writes.entry(name).or_default();
        if !writes.iter().any(|write| write.function == *function && write.line == line) {
            writes.push(Write { function: function.clone(), line, spelling: name.into() });
        }
    }
    writes
}

#[cfg(test)]
mod tests {
    use file_core::File;

    use super::*;
    use crate::testkit::with_tree;

    /// A file with its script, which is all of it unless it is a component file.
    fn with_file<R>(path: &'static str, text: &'static str, script: &str, ask: impl FnOnce(&Index) -> R) -> R {
        let tree = crate::read(crate::Grammar::Tsx, script).unwrap();
        ask(&Index::new(&File { path, text, ..File::default() }, &tree, "typescript", false))
    }

    fn flows(text: &'static str, functions: &[(&'static str, u32, u32)]) -> (Vec<String>, Vec<String>) {
        let functions: Vec<_> = functions.iter().map(|(name, line, end_line)| NamedLines { name: (*name).into(), line: *line, end_line: *end_line }).collect();
        with_file("page.tsx", text, text, |index| {
            let flows = prop_flows(index, &functions).unwrap_or_default();
            let state =
                |of: &PropWrite| of.state.as_ref().map(|state| format!(" {:?}/{:?}", state.of.as_deref(), state.factory.as_deref())).unwrap_or_default();
            let bindings =
                flows.bindings.iter().map(|of| format!("{} {} {} {}{} {:?}", of.component, of.prop, of.line, of.local, state(of), of.function.as_deref()));
            let args = |of: &ArgumentLocals| of.args.iter().map(|arg| arg.as_deref().unwrap_or("-").to_string()).collect::<Vec<_>>().join(",");
            let arguments = flows
                .argument_locals
                .iter()
                .map(|of| format!("{} {} {} {}{}", of.callee, of.line, of.function, args(of), if of.reference { "ref" } else { "" }));
            (bindings.collect(), arguments.collect())
        })
    }

    #[test]
    fn a_state_says_what_it_holds() {
        let value = |text: &str| {
            with_tree(text, |index| {
                let of = use_state_value(index.of(kinds().call_expression).next().unwrap());
                of.map(|of| format!("{}/{}", of.of.as_deref().unwrap_or_default(), of.factory.as_deref().unwrap_or_default()))
            })
        };
        let known = [("Club | null", "Club/"), ("undefined | Club |", "Club/")];
        for (of, expected) in known {
            assert_eq!(single_type_name(of), expected.strip_suffix('/'), "{of}");
        }
        assert_eq!(single_type_name("Club | Squad"), None);
        for (text, expected) in [
            ("useState<Club | null>(null)", Some("Club/")),
            ("useState<Club[]>(new Club())", None),
            ("useState<Club, Squad>()", None),
            ("useState(new Club())", Some("Club/")),
            ("useState(() => ((new Club())))", Some("Club/")),
            ("useState(() => { return new Club(); })", None),
            ("useState(makeClub())", Some("/makeClub")),
            ("useState(clubs.make())", None),
            ("useState(new league.Club())", None),
            ("useState()", None),
        ] {
            assert_eq!(value(text).as_deref(), expected, "{text}");
        }
    }

    #[test]
    fn what_a_component_is_given_in_jsx() {
        let text = "import Panel, { Card as ClubCard, Only } from './club';\nimport * as League from './league';\n\
            function Page() {\n const [api] = useState(new ClubApi());\n const show = () => <Panel api={api} key={api} onLoad={api} name='x' {...rest} />;\n\
             return <Card api={api}><ClubCard club={club} /><League /></Card>;\n}";
        let (bindings, _) = flows(text, &[("Page", 3, 7), ("show", 5, 5)]);
        let expected = [
            "Panel * 5  None",
            "Panel api 5 api Some(\"ClubApi\")/None Some(\"show\")",
            "Panel name 5  None",
            "Panel ... 5  None",
            "ClubCard * 6  None",
            "ClubCard club 6 club Some(\"Page\")",
        ];
        assert_eq!(bindings, expected);
        let twice =
            "import Panel from './club';\nfunction Page() { const [api] = useState(a()); { const [api] = useState(b()); } return <Panel api={api} />; }";
        assert_eq!(flows(twice, &[]).0, ["Panel * 2  None", "Panel api 2 api None"]);
    }

    #[test]
    fn names_that_a_function_is_given() {
        let text = "import { load } from './clubs';\nfunction refresh(api) {\n load(api, undefined, 7); load(api, null, 'x'); load(...rest);\n}\n\
            on(refresh); other(api); const x = { refresh, load: load }; [load]; y = load; const z = load;";
        let (_, arguments) = flows(text, &[("refresh", 2, 4)]);
        let expected = ["load 3 refresh api,-,-", "load 3 refresh -", "refresh 5 <setup> ref", "load 5 <setup> ref"];
        assert_eq!(arguments, expected);
    }

    #[test]
    fn a_template_has_names_of_its_own() {
        let names =
            template_scope_names("<li v-for=\"(club, at) in clubs\"><Card #title=\"{ name: title }\" v-slot:foot=\"foot\" slot-scope = \"row\" :a=\"b\"/>");
        for name in ["club", "at", "name", "title", "foot", "row"] {
            assert!(names.contains(name), "{name}");
        }
        assert!(!names.contains("clubs") && !names.contains("b"));
    }

    #[test]
    fn a_ref_is_written_by_functions() {
        let text = "function load() {\n page.value = 1; page.value++;\n page.value += 1; page = 2; page.other = 3; club.page.value = 4;\n}\npage.value = 5;";
        let functions = [NamedLines { name: "load".into(), line: 1, end_line: 4 }];
        with_tree(text, |index| {
            let writes = ref_writes(index, &functions);
            let lines: Vec<_> = writes.get("page").unwrap().iter().map(|write| (&*write.function, write.line, &*write.spelling)).collect();
            assert_eq!(lines, [("load", 2, "page"), ("load", 3, "page")]);
        });
    }

    #[test]
    fn what_a_component_is_given_in_a_template() {
        let raw = "<template>\n<ClubList :team-id=\"page\" :rows=\"clubs.all\"\n :key=\"page\" note=\"page\"/><li v-for=\"club in clubs\"><club-row v-bind:club=\"club\"/></li></template>";
        let functions = [NamedLines { name: "load".into(), line: 1, end_line: 1 }];
        let rows = with_file("page.vue", raw, "function load() { page.value = 1; }", |index| {
            let flows = prop_flows(index, &functions).unwrap();
            flows.bindings.iter().map(|of| format!("{} {} {} {} {}", of.component, of.prop, of.line, of.local, of.writes.len())).collect::<Vec<_>>()
        });
        assert_eq!(rows, ["ClubList teamId 2 page 1", "ClubList rows 2  0", "club-row club 3  0"]);
    }

    #[test]
    fn who_uses_a_component_runs_what_watches_its_properties() {
        let text = "import { watch, watchEffect } from 'vue';\n\
            const props = defineProps<{ team: string; bay: number }>();\n\
            function load() {}\n\
            function open() {\n\
              watch(() => props.team, () => load());\n\
            }\n\
            watch(() => props.team, load);\n\
            watch(() => props.team, wash);\n\
            watchEffect(() => { load(props.bay, props.team); });";
        let named = |name: &'static str, line, end_line| NamedLines { name: name.into(), line, end_line };
        let functions = [named("load", 3, 3), named("open", 4, 6), named("<watch@5>", 5, 5), named("<watchEffect@9>", 9, 9)];
        let rows = with_tree(text, |index| {
            let tell = |row: &PropWatcher| {
                let by = row.registered_by.as_ref().map(|by| format!(" by {} {}", by.function, by.hook)).unwrap_or_default();
                format!("{} {} {}{by}", row.prop, row.function, row.line)
            };
            watchers(index, &functions).iter().map(tell).collect::<Vec<_>>()
        });
        assert_eq!(
            rows,
            ["team <watch@5> 5 by open watch", "team load 7", "bay <watchEffect@9> 9 by <setup> watchEffect", "team <watchEffect@9> 9 by <setup> watchEffect"]
        );
    }
}
