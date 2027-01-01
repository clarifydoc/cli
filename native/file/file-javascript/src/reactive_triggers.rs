//! What a template runs when a value changes.

use std::rc::Rc;

use js_regex::{dynamic, js_regex, JsRegex};
use lookup::LookupSet;

use crate::index::Index;
use crate::markup_calls::prop_function_name;
use crate::records::{Analysis, Call, Function, Import, Kind, SETUP};

/// A ref of the script, and what is made of it when the component is set up.
struct Ref<'t> {
    name: &'t str,
    users: Vec<User<'t>>,
}

/// A composable or a query factory that is handed a ref.
struct User<'t> {
    name: &'t str,
    /// The ref only says whether the request is sent.
    gate: bool,
}

/// `userSearch.value = q` in a function runs again what the component has made of that ref (`useUserSearch(userSearch)`):
/// the function calls the composable at the line of the write.
///
// port: src/extractors/plugins/javascript/reactive-triggers.ts#addReactiveTriggers@1d9a72886569
pub fn add_reactive_triggers<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>) {
    let raw = index.file.text;
    let refs = reactive_users(analysis, raw);
    if !refs.is_empty() {
        add_script_triggers(analysis, raw, &refs);
        add_template_triggers(analysis, &refs);
    }
}

/// Why no pattern around the name of a ref can fail.
const IS_PATTERN: &str = "a name is a pattern";

/// A call of what is made of a ref, at the line where the ref is written.
fn trigger<'t>(imports: &[Import<'t>], name: &'t str, line: u32) -> Call<'t> {
    let import = imports.iter().find(|import| import.specifiers.iter().any(|known| *known == name));
    Call {
        name: name.into(),
        kind: if import.is_some() { Kind::CrossFile } else { Kind::Internal },
        target: import.map(|import| import.source.clone()),
        line,
        column: Some(1),
        argument_count: Some(1),
        confidence: Some("INFERRED"),
        ..Call::default()
    }
}

/// A write that stands in the template itself (`@click="open = true"`): the calls of the element name what it runs, and
/// `<setup>` calls it.
///
// port: src/extractors/plugins/javascript/reactive-triggers.ts#addTemplateTriggers@7e425ad3f1a3
fn add_template_triggers<'t>(analysis: &mut Analysis<'t>, refs: &[Ref<'t>]) {
    let writes: Vec<Rc<JsRegex>> =
        refs.iter().map(|of| dynamic(&format!(r"(?<![\w$.]){}(?:\[[^\]]*\])?\s*=(?![=>])([^;]*)", of.name), "").expect(IS_PATTERN)).collect();
    let Analysis { elements, functions, imports, .. } = analysis;
    for element in elements {
        let Some(handler) = element.handler.clone().filter(|handler| !handler.is_empty()) else { continue };
        for (of, write) in refs.iter().zip(&writes) {
            let Some(write) = write.exec(&*handler, 0) else { continue };
            let is_off = is_disabling(write.get(1).unwrap_or_default());
            for user in &of.users {
                if user.gate && is_off || element.calls.iter().any(|known| *known == user.name) {
                    continue;
                }
                let setup = functions.iter().position(|function| function.name == SETUP).unwrap_or_else(|| {
                    functions.insert(0, Function { name: SETUP.into(), line: 1, end_line: 1, ..Function::default() });
                    0
                });
                element.calls.push(user.name.into());
                let call = trigger(imports, user.name, element.line);
                let calls = &mut functions[setup].calls;
                if !calls.iter().any(|known| known.name == call.name && known.line == call.line) {
                    calls.push(call.clone());
                }
                // An event of a child that is bound to nothing but the write is a function of its own.
                let Some(component) = element.component.as_deref().filter(|component| !component.is_empty() && element.element == "custom") else { continue };
                if element.event.starts_with('@') && !js_regex!(r"[\w$]\s*\(").test(&*handler) {
                    let name = prop_function_name(component, &element.event, element.line);
                    let bound = functions.iter().position(|function| function.name == name).unwrap_or_else(|| {
                        functions.push(Function { name, line: element.line, end_line: element.line, ..Function::default() });
                        functions.len() - 1
                    });
                    let calls = &mut functions[bound].calls;
                    if !calls.iter().any(|known| known.name == call.name) {
                        calls.push(call);
                    }
                }
            }
        }
    }
}

/// Whether what is written can only switch something off: `false`, `null`, `undefined`, `''`, `0`.
///
// port: src/extractors/plugins/javascript/reactive-triggers.ts#DISABLING@bc06d0910902
fn is_disabling(value: &str) -> bool {
    js_regex!(r#"^\s*(?:false|null|undefined|''|""|``|0)\s*;?\s*(?:\/\/.*)?$"#).test(value)
}

/// Whether the arguments name the ref only as `enabled: open` or `enabled: open.value`.
///
// port: src/extractors/plugins/javascript/reactive-triggers.ts#isGateOnly@c182cb831bc8
fn is_gate_only(name: &str, text: &str) -> bool {
    let all = dynamic(&format!(r"(?<![\w$.]){name}(?![\w$])"), "g").expect(IS_PATTERN).match_all(text).count();
    let gates = dynamic(&format!(r"\benabled\s*:\s*{name}(?:\.value)?(?![\w$.])"), "g").expect(IS_PATTERN).match_all(text).count();
    all > 0 && all == gates
}

/// The refs that something is made of at the top of the script.
///
// port: src/extractors/plugins/javascript/reactive-triggers.ts#reactiveUsers@58144877c997
fn reactive_users<'t>(analysis: &Analysis<'t>, raw: &'t str) -> Vec<Ref<'t>> {
    if !raw.contains(".value") && !raw.contains("<template") {
        return Vec::new();
    }
    let lines: Vec<&str> = raw.split('\n').collect();
    let mut known = LookupSet::new();
    let declared =
        lines.iter().filter_map(|line| js_regex!(r"^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:ref|shallowRef)\s*(?:<[^(]*>)?\s*\(").exec(*line, 0)?.get(1));
    let refs: Vec<(&str, Rc<JsRegex>)> =
        declared.filter(|name| known.insert(*name)).map(|name| (name, dynamic(&format!(r"(?<![\w$.]){name}(?![\w$])"), "").expect(IS_PATTERN))).collect();
    if refs.is_empty() {
        return Vec::new();
    }
    let is_of_project = |name: &str| {
        analysis.imports.iter().any(|import| {
            let source = &*import.source;
            import.specifiers.iter().any(|known| *known == name) && js_regex!(r"^[./]|\/").test(source) && !source.starts_with("@tanstack/")
        })
    };
    let mut found: Vec<Ref> = Vec::new();
    let mut from = 0;
    for (at, line) in lines.iter().enumerate() {
        let start = from;
        from += line.len() + 1;
        let Some(call) = js_regex!(r"^(?:const|let)\s+[^=]+=\s*(use[A-Z][\w$]*)\s*\(").exec(*line, 0) else { continue };
        let hook = call.get(1).unwrap_or_default();
        if js_regex!(r"^use(?:Mutation|Infinite)?Mutation$").test(hook) {
            continue;
        }
        // What it is handed stands on this line and on the next five, up to one that begins at the edge.
        let more = lines[at + 1..].iter().take(5).take_while(|next| !js_regex!(r"^\S").test(**next));
        let text = &raw[start + call.end()..start + line.len() + more.map(|next| next.len() + 1).sum::<usize>()];
        // The query factories of the project in the arguments are what a hook of a library runs.
        let mut runs: Vec<&str> = Vec::new();
        if is_of_project(hook) {
            runs.push(hook);
        } else {
            for name in js_regex!(r"(?:^|[^\w$.]|\.\.\.)([A-Za-z_$][\w$]*)\s*\(", "g").match_all(text).filter_map(|call| call.get(1)) {
                if !runs.contains(&name) && is_of_project(name) {
                    runs.push(name);
                }
            }
        }
        for (name, _) in refs.iter().filter(|(_, mention)| mention.test(text)) {
            let gate = is_gate_only(name, text);
            for run in &runs {
                let place = found.iter().position(|of| of.name == *name).unwrap_or_else(|| {
                    found.push(Ref { name, users: Vec::new() });
                    found.len() - 1
                });
                found[place].users.push(User { name: run, gate });
            }
        }
    }
    found
}

// port: src/extractors/plugins/javascript/reactive-triggers.ts#addScriptTriggers@c1486431ac5e
fn add_script_triggers<'t>(analysis: &mut Analysis<'t>, raw: &'t str, refs: &[Ref<'t>]) {
    let lines: Vec<&str> = raw.split('\n').collect();
    let writes: Vec<Rc<JsRegex>> =
        refs.iter().map(|of| dynamic(&format!(r"(?<![\w$.]){}\.value(?:\[[^\]]*\])?\s*=(?!=)(.*)", of.name), "").expect(IS_PATTERN)).collect();
    let Analysis { functions, imports, .. } = analysis;
    for function in functions.iter_mut().filter(|function| function.name != SETUP) {
        for line in function.line..=function.end_line {
            let Some(text) = (line as usize).checked_sub(1).and_then(|at| lines.get(at)) else { break };
            for (of, write) in refs.iter().zip(&writes) {
                let Some(write) = write.exec(*text, 0) else { continue };
                let is_off = is_disabling(write.get(1).unwrap_or_default());
                for user in &of.users {
                    if !(user.gate && is_off) && !function.calls.iter().any(|known| known.name == user.name) {
                        function.calls.push(trigger(imports, user.name, line));
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use file_core::File;

    use super::*;
    use crate::records::InteractiveElement;
    use crate::{read, Grammar};

    const TEXT: &str = r#"<script setup>
const search = ref("");
const open = ref(false);
const page = shallowRef<number>(1);
const free = ref(1);
const { rows } = useClubs(search,
  { enabled: open.value });
const { data } = useQuery(computed(() => clubQuery(page.value, search.value)));
const save = useMutation(search);
const local = useLocal(free);
function find(q) {
  search.value = q;
  open.value = false;
}
function show() { open.value = true; page.value[1] = 2; if (search.value == 1) {} }
</script>
<template></template>
"#;

    fn function(name: &str, line: u32, end_line: u32) -> Function<'_> {
        Function { name: name.into(), line, end_line, ..Function::default() }
    }

    fn element<'t>(line: u32, component: Option<&'t str>, event: &'t str, handler: &'t str) -> InteractiveElement<'t> {
        let element = if component.is_some() { "custom" } else { "button" };
        InteractiveElement {
            element,
            component: component.map(Into::into),
            event: event.into(),
            handler: Some(handler.into()),
            line,
            ..InteractiveElement::default()
        }
    }

    fn calls(function: &Function) -> String {
        let calls = function.calls.iter().map(|call| format!(" {}@{} {}", call.name, call.line, call.target.as_deref().unwrap_or("-")));
        format!("{}:{}", function.name, calls.collect::<Vec<_>>().join(","))
    }

    fn with_triggers(elements: Vec<InteractiveElement<'static>>, check: impl FnOnce(&Analysis)) {
        let import = |source: &'static str, name: &'static str| Import { source: source.into(), specifiers: vec![name.into()], ..Import::default() };
        let mut analysis = Analysis {
            imports: vec![
                import("./clubs", "useClubs"),
                import("@/queries", "clubQuery"),
                import("./local", "useLocal"),
                import("@tanstack/vue-query", "useQuery"),
            ],
            functions: vec![function("find", 11, 14), function("show", 15, 15)],
            elements,
            ..Analysis::default()
        };
        let tree = read(Grammar::TypeScript, "").expect("there is a tree");
        let file = File { text: TEXT, ..File::default() };
        add_reactive_triggers(&Index::new(&file, &tree, "typescript", false), &mut analysis);
        check(&analysis);
    }

    #[test]
    fn who_writes_a_ref_calls_what_is_made_of_it() {
        with_triggers(Vec::new(), |analysis| {
            let find = "find: useClubs@12 ./clubs, clubQuery@12 @/queries";
            assert_eq!(analysis.functions.iter().map(calls).collect::<Vec<_>>(), [find, "show: useClubs@15 ./clubs, clubQuery@15 @/queries"]);
        });
    }

    #[test]
    fn a_template_writes_too() {
        let mut elements = vec![
            element(20, None, "@click", "open = false"),
            element(21, Some("ClubList"), "@pick", "search = $event"),
            element(21, Some("ClubList"), "@drop", "go(page = 1)"),
            element(22, None, "@click", "search == 1"),
            element(23, None, "@click", "page[id] = 1"),
        ];
        elements[4].calls.push("clubQuery".into());
        with_triggers(elements, |analysis| {
            let of_elements: Vec<String> = analysis.elements.iter().map(|element| element.calls.join(" ")).collect();
            assert_eq!(of_elements, ["", "useClubs clubQuery", "clubQuery", "", "clubQuery"]);
            assert_eq!(calls(&analysis.functions[0]), "<setup>: useClubs@21 ./clubs, clubQuery@21 @/queries");
            let bound = format!("{}: useClubs@21 ./clubs, clubQuery@21 @/queries", prop_function_name("ClubList", "@pick", 21));
            assert_eq!(analysis.functions[3..].iter().map(calls).collect::<Vec<_>>(), [bound]);
        });
    }

    #[test]
    fn a_switch_runs_nothing_when_it_is_off() {
        assert!(is_gate_only("open", "{ enabled: open.value, retry: 1 }") && is_gate_only("open", "{ enabled : open }"));
        assert!(!is_gate_only("open", "open, { enabled: open }") && !is_gate_only("open", "{ enabled: open.values }"));
        assert!(is_disabling(" false; // off") && is_disabling(" ''") && !is_disabling(" !open"));
    }
}
