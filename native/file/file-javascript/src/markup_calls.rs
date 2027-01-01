//! What the handlers of a template call.

use crate::node_utils::each_once;
use js_regex::js_regex;
use lookup::LookupSet;

use crate::index::{Index, Names};
use crate::records::{Call, Function, InteractiveElement, Text};

/// Whether a file has its markup outside of every function of its script.
// port: src/extractors/plugins/javascript/markup-calls.ts#SFC@ff2e9cc06aa3
fn is_component_file(path: &str) -> bool {
    js_regex!(r"\.(?:vue|svelte)$").test(path)
}

// port: src/extractors/plugins/javascript/markup-calls.ts#CHAIN@9aa509154eb4
fn is_chain(text: &str) -> bool {
    js_regex!(r"^[\w$]+(?:\.[\w$]+)*$").test(text)
}

/// The names that an expression calls, in its order.
// port: src/extractors/plugins/javascript/markup-calls.ts#CALLEE@1e07d217fc07
fn callees(expression: &str) -> impl Iterator<Item = &str> {
    js_regex!(r"(?:^|[^\w$.])([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*\(", "g").match_all(expression).filter_map(|call| call.get(1))
}

/// A name that code of the project can have: no word of the language, no function that every page has, and no member of the
/// framework but a child that the template names (`$refs.kit.open`).
// port: src/extractors/plugins/javascript/markup-calls.ts#projectCallee@c2377c855553
fn is_project_callee(name: &str) -> bool {
    let skip = js_regex!(
        r"^(?:\$?emit|if|for|while|switch|return|function|typeof|await|new|void|console\..*|JSON\..*|Math\..*|Object\..*|Array\..*|String|Number|Boolean|alert|confirm|setTimeout|clearTimeout|parseInt|parseFloat)$"
    );
    (!name.starts_with('$') || name.starts_with("$refs.")) && !skip.test(name)
}

/// Whether an expression calls anything that the project can have.
// port: src/extractors/plugins/javascript/markup-calls.ts#projectCalleeIn@98133354eb63
pub fn has_project_callee(expression: &str) -> bool {
    callees(expression).any(is_project_callee)
}

/// Whether a text has a `;` outside of its strings and brackets, or is not whole.
// port: src/extractors/plugins/javascript/markup-calls.ts#hasStatementBreak@36590b094521
fn has_statement_break(expression: &str) -> bool {
    let bytes = expression.as_bytes();
    let (mut depth, mut at) = (0, 0);
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'"' | b'\'' | b'`' => match bytes[at + 1..].iter().position(|other| *other == byte) {
                Some(end) => at += 1 + end,
                None => return true,
            },
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b';' if depth == 0 => return true,
            _ => {}
        }
        at += 1;
    }
    depth != 0
}

/// Whether a handler sends a request in one statement. It is read as an expression of the template then, and is no call of its
/// element.
// port: src/extractors/plugins/javascript/markup-calls.ts#sendsRequest@d2df7bf79306
pub fn sends_request(handler: &str) -> bool {
    js_regex!(r#"(?<![\w$.])\$?fetch\s*\(|\.\s*(?:get|post|put|patch|delete|head|request)\s*\(\s*[`'"]"#).test(handler) && !has_statement_break(handler)
}

/// `kit?.open()` calls `kit.open`.
// port: src/extractors/plugins/javascript/markup-calls.ts#plainChains@188f7ccabde5
fn plain_chains(handler: &str) -> String {
    js_regex!(r"\?\.(?=[A-Za-z_$])", "g").replace(handler, ".")
}

/// A name that a handler states without calling it, `void` and `await` aside.
fn bare_chain(handler: &str) -> Option<&str> {
    Some(js_regex!(r"^(?:void|await)\s+").strip_start(handler)).filter(|bare| is_chain(bare))
}

/// What the handlers of a component file call: `@click="save"` names a function, `@click="kit.save(club)"` calls one, and a
/// function that is written there calls each that it names. In every other file a handler stands in a function of its own.
// port: src/extractors/plugins/javascript/markup-calls.ts#markupCalls@93108350f8de
pub fn markup_calls<'t>(index: &Index<'t>, elements: &[InteractiveElement<'t>], declared: &Names<'t>) -> Vec<Call<'t>> {
    let mut calls = Vec::new();
    if !is_component_file(index.file.path) {
        return calls;
    }
    let mut seen: LookupSet<(u32, String)> = LookupSet::default();
    for element in elements {
        let Some(handler) = element.handler.as_deref().filter(|handler| !handler.is_empty()).map(|handler| plain_chains(model::trim(handler))) else {
            continue;
        };
        if handler.is_empty() || is_prop_function(element) || is_event_function(element, declared) {
            continue;
        }
        let names: Vec<&str> = bare_chain(&handler).map_or_else(|| callees(&handler).collect(), |bare| vec![bare]);
        for name in names {
            if is_project_callee(name) && seen.insert((element.line, name.to_string())) {
                calls.extend(call_in(element, name));
            }
        }
    }
    calls
}

/// The call of a name in an element, by what the template binds there.
fn call_in<'t>(element: &InteractiveElement<'t>, name: &str) -> Option<Call<'t>> {
    let head = name.split('.').next().unwrap_or_default();
    let is_member = head != name;
    let bound = element.scope.iter().find(|bound| bound.name == head);
    if bound.is_some_and(|bound| bound.slot.is_some()) && !is_member {
        // The function is one of the component that gives it to its slot.
        return None;
    }
    let list = bound.and_then(|bound| bound.element_of.as_ref()).filter(|list| is_member && !list.is_empty());
    Some(Call {
        name: list.map_or_else(|| name.to_string(), |list| format!("{list}[]{}", &name[head.len()..])).into(),
        line: element.line,
        from_template: true,
        receiver_type: bound.and_then(|bound| bound.of.clone()).filter(|of| is_member && !of.is_empty()),
        order: vec![("fromTemplate", "line")],
        ..Call::default()
    })
}

/// Whether a component is given a function there.
// port: src/extractors/plugins/javascript/markup-calls.ts#isPropFunction@6f37d16a8250
fn is_prop_function(element: &InteractiveElement) -> bool {
    has_component(element) && element.event.starts_with(':')
}

fn has_component(element: &InteractiveElement) -> bool {
    element.element == "custom" && element.component.as_ref().is_some_and(|component| !component.is_empty())
}

/// Whether what is bound to the event of a component is a function of its own: it is none that the file declares, and it does
/// not send the event on.
// port: src/extractors/plugins/javascript/markup-calls.ts#isEventFunction@7ee2cb7f0167
fn is_event_function(element: &InteractiveElement, declared: &Names) -> bool {
    let Some(handler) = element.handler.as_deref().filter(|handler| !handler.is_empty() && has_component(element) && element.event.starts_with('@')) else {
        return false;
    };
    let handler = model::trim(handler);
    if bare_handler(handler).is_some_and(|name| declared.contains(name)) {
        return false;
    }
    !js_regex!(r"^(?:(?:\([^()]*\)|[\w$]+)\s*=>\s*)?\$?emit\s*\(").test(handler) && !event_calls(handler).is_empty()
}

/// The one function that a handler calls by its name: `save(club)`, and not `save(); close()`.
// port: src/extractors/plugins/javascript/markup-calls.ts#bareHandler@42adee576948
fn bare_handler(handler: &str) -> Option<&str> {
    let found = js_regex!(r"^(?:void\s+|await\s+)?([A-Za-z_$][\w$]*)\s*(\(.*\))?$", "s").exec(handler, 0)?;
    let bytes = found.get(2).unwrap_or_default().as_bytes();
    let (mut depth, mut quote, mut at) = (0, None, 0);
    while let Some(&byte) = bytes.get(at) {
        match (quote, byte) {
            (Some(_), b'\\') => at += 1,
            (Some(open), _) => quote = Some(open).filter(|open| *open != byte),
            (None, b'\'' | b'"' | b'`') => quote = Some(byte),
            (None, b'(') => depth += 1,
            (None, b')') => {
                depth -= 1;
                if depth == 0 && at < bytes.len() - 1 {
                    return None;
                }
            }
            _ => {}
        }
        at += 1;
    }
    found.get(1)
}

/// What the binding of an event calls, each once.
// port: src/extractors/plugins/javascript/markup-calls.ts#eventCalls@7c121b8549eb
fn event_calls(handler: &str) -> Vec<String> {
    let plain = &*plain_chains(handler);
    let names = bare_chain(plain).map_or_else(|| callees(plain).collect(), |bare| vec![bare]);
    of_project(names)
}

/// Each name once that the project can have.
fn of_project<'x>(names: impl IntoIterator<Item = &'x str>) -> Vec<String> {
    each_once(names.into_iter().filter(|name| is_project_callee(name)).map(str::to_string))
}

/// `<ClubList:add@14>`, `<ClubList@delete@14>`.
// port: src/extractors/plugins/javascript/markup-calls.ts#propFunctionName@69856e9adec0
pub fn prop_function_name<'t>(component: &str, event: &str, line: u32) -> Text<'t> {
    format!("<{component}{event}@{line}>").into()
}

/// The functions that a template gives to its components, with what each of them calls.
// port: src/extractors/plugins/javascript/markup-calls.ts#markupFunctions@2a52f7f402ad
pub fn markup_functions<'t>(index: &Index<'t>, elements: &[InteractiveElement<'t>], declared: &Names<'t>) -> Vec<Function<'t>> {
    if !is_component_file(index.file.path) {
        return Vec::new();
    }
    let functions = elements.iter().filter_map(|element| {
        let handler = element.handler.as_deref().filter(|handler| !handler.is_empty())?;
        let names = if is_event_function(element, declared) {
            event_calls(model::trim(handler))
        } else if is_prop_function(element) {
            of_project(callees(&plain_chains(handler)))
        } else {
            return None;
        };
        let calls: Vec<_> = names.into_iter().map(|name| Call { name: name.into(), line: element.line, ..Call::default() }).collect();
        let name = prop_function_name(element.component.as_deref().unwrap_or_default(), &element.event, element.line);
        Some(Function { name, calls: calls.into(), line: element.line, end_line: element.line, ..Function::default() })
    });
    functions.collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_handler_sends_a_request_in_one_statement() {
        let send = ["fetch('/clubs')", "(c) => axios.post(`/clubs/${c.id}`)", "$fetch(url, { a: ';' })"].map(sends_request);
        assert_eq!(send, [true; 3]);
        let not = ["save(club)", "fetch('/a'); close()", "fetch('/a", "axios.post(url)", "(fetch('/a')", "kit.fetch(url)"].map(sends_request);
        assert_eq!(not, [false; 6]);
    }

    #[test]
    fn a_name_can_be_one_of_the_project() {
        assert_eq!(["save(club)", "$refs.kit.open()", "x && kit.save ()"].map(has_project_callee), [true; 3]);
        assert_eq!(["$emit('save')", "$t('club')", "console.log(1)", "if (club)", "JSON.parse(x)", "club"].map(has_project_callee), [false; 6]);
    }

    #[test]
    fn a_function_of_a_template_calls_what_the_project_has() {
        assert_eq!(of_project(callees("(c) => { if (c) save(c); $emit('done'); kit.save(c); save(1) }")), ["save", "kit.save"]);
    }

    #[test]
    fn a_handler_that_only_calls_one_function_has_its_name() {
        assert_eq!(["save", "void save(a, ')')", "await save ( (b) )", "save('\\')')"].map(bare_handler), [Some("save"); 4]);
        assert_eq!(["save(); close()", "save(a) && close()", "kit.save()", "() => save()"].map(bare_handler), [None; 4]);
    }

    fn element(event: &str, handler: &str) -> InteractiveElement<'static> {
        InteractiveElement {
            element: "custom",
            event: event.to_string().into(),
            handler: Some(handler.to_string().into()),
            line: 4,
            component: Some("Kit".into()),
            ..Default::default()
        }
    }

    #[test]
    fn what_is_bound_to_an_event_is_a_function_unless_the_file_has_it() {
        let declared = Names::from_iter(["save".into()]);
        let is = |handler| is_event_function(&element("@done", handler), &declared);
        assert_eq!(["club.save", "close($event)", "save(); close()", "() => kit?.save(1)"].map(is), [true; 4]);
        assert_eq!(["save", "save($event)", "$emit('save')", "(c) => emit('save', c)", "$t('x')", ""].map(is), [false; 6]);
        assert!(!is_event_function(&element(":done", "close()"), &declared));
    }

    #[test]
    fn a_call_is_named_by_what_the_template_binds() {
        let bound = |name: &'static str| crate::records::ScopeName { name: name.into(), ..Default::default() };
        let scope = vec![
            crate::records::ScopeName { slot: Some(Default::default()), ..bound("give") },
            crate::records::ScopeName { element_of: Some("actions".into()), ..bound("a") },
            crate::records::ScopeName { of: Some("Club".into()), ..bound("c") },
        ];
        let element = InteractiveElement { scope, ..element("@done", "") };
        let name = |name| call_in(&element, name).map(|call| (call.name.into_owned(), call.receiver_type));
        assert_eq!([name("give"), name("give.x"), name("a.run")], [None, Some(("give.x".into(), None)), Some(("actions[].run".into(), None))]);
        assert_eq!([name("c.save"), name("c")], [Some(("c.save".into(), Some("Club".into()))), Some(("c".into(), None))]);
    }
}
