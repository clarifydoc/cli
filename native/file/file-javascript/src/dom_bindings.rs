//! Listeners on elements of a page, by the selector of the elements: what ties the buttons of a page that a server renders to
//! the functions they run.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::records::{DomBinding, Text};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// The methods of jQuery that bind by their name alone: `$("#save").click(save)`.
///
// port: src/extractors/plugins/javascript/dom-bindings.ts#SHORTHAND@ed1597942b4a
const SHORTHAND: [&str; 9] = ["click", "submit", "change", "dblclick", "keyup", "keydown", "input", "focus", "blur"];

/// The selector of each name that is bound to a lookup. One that is bound to two different ones has none.
type Lookups<'t> = LookupMap<&'t str, Option<Text<'t>>>;

/// The calls that bind a listener, then the assignments (`button.onclick = save`). A handler that has a name is told by it.
///
// port: src/extractors/plugins/javascript/dom-bindings.ts#extractDomBindings@2251acb6b665
// port: src/extractors/plugins/javascript/dom-bindings.ts#GATE@1cb80128a161
pub fn extract_dom_bindings<'t>(index: &Index<'t>) -> Vec<DomBinding<'t>> {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"addEventListener|\.on\s*\(|\.(?:click|submit|change)\s*\(|\.on(?:click|submit|change|input)\s*=").test(index.text) {
        return Vec::new();
    }
    let lookups = lookups_of(index);
    let binding = |selector: Option<Text<'t>>, event: &str, handler: Option<Node<'t>>, line: u32| {
        let selector = selector.filter(|selector| !selector.is_empty())?;
        Some(DomBinding { selector, event: event.to_lowercase().into(), handler: handler_name(handler?), line })
    };
    let received = |member: Node<'t>| member.child(f.object).and_then(|receiver| receiver_selector(receiver, &lookups));
    let by_call = |call: Node<'t>| {
        let callee = call.child_of(f.function, k.member_expression)?;
        let method = callee.text_of(f.property)?;
        let is_listener = matches!(method, "addEventListener" | "on");
        if !is_listener && !SHORTHAND.contains(&method) {
            return None;
        }
        let arguments: Vec<Node> = call.child(f.arguments).into_iter().flat_map(Node::named_children).filter(|child| !child.is(k.comment)).collect();
        let string = |at: usize| arguments.get(at).filter(|argument| argument.is(k.string)).map(|argument| strip_quotes(argument.text()));
        if !is_listener {
            return if arguments.len() == 1 { binding(received(callee), method, Some(arguments[0]), index.line(call)) } else { None };
        }
        let event = string(0).filter(|event| !event.is_empty())?;
        let event = js_regex!(r"[\s.]").exec(event, 0).map_or(event, |end| &event[..end.start()]);
        // `.on("click", ".player", release)`: the elements are those inside the receiver.
        match string(1).filter(|_| method == "on") {
            Some(inner) => binding(Some(inner.into()), event, arguments.get(2).copied(), index.line(call)),
            None => binding(received(callee), event, arguments.get(1).copied(), index.line(call)),
        }
    };
    let by_assignment = |assignment: Node<'t>| {
        let left = assignment.child_of(f.left, k.member_expression)?;
        let event = left.text_of(f.property).filter(|name| js_regex!(r"^on[a-z]+$").test(*name))?;
        binding(received(left), &event["on".len()..], assignment.child(f.right), index.line(assignment))
    };
    let calls = index.of(k.call_expression).filter_map(by_call);
    calls.chain(index.of(k.assignment_expression).filter_map(by_assignment)).collect()
}

fn lookups_of<'t>(index: &Index<'t>) -> Lookups<'t> {
    let mut lookups = Lookups::new();
    for declarator in index.of(kinds().variable_declarator) {
        let Some(name) = declarator.child_of(fields().name, kinds().identifier) else { continue };
        let Some(selector) = declarator.child(fields().value).and_then(lookup_selector) else { continue };
        let known = lookups.entry(name.text()).or_insert_with(|| Some(selector.clone()));
        if known.as_ref() != Some(&selector) {
            *known = None;
        }
    }
    lookups
}

/// What a lookup selects: `getElementById`, `querySelector`, `$` and the like. Any other expression is none.
///
// port: src/extractors/plugins/javascript/dom-bindings.ts#lookupSelector@aacdfed299d3
fn lookup_selector<'t>(node: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let call = node.under(&[k.await_expression, k.parenthesized_expression]).filter(|call| call.is(k.call_expression))?;
    let argument = call.child(f.arguments)?.named_child(0).filter(|argument| argument.is(k.string))?;
    let (callee, literal) = (call.child(f.function)?, strip_quotes(argument.text()));
    if callee.is(k.identifier) && matches!(callee.text(), "$" | "jQuery") {
        return Some(literal.into());
    }
    if !callee.is(k.member_expression) || literal.is_empty() {
        return None;
    }
    match callee.text_of(f.property)? {
        "getElementById" => Some(Text::Owned(["#", literal].concat())),
        "getElementsByClassName" => Some(Text::Owned([".", literal].concat())),
        "querySelector" | "querySelectorAll" => Some(literal.into()),
        _ => None,
    }
}

/// The selector of the elements that a receiver stands for: a lookup, the parameter of a `forEach` over one, or a name for one.
///
// port: src/extractors/plugins/javascript/dom-bindings.ts#receiverSelector@310f4c117572
fn receiver_selector<'t>(receiver: Node<'t>, lookups: &Lookups<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if let Some(selector) = lookup_selector(receiver) {
        return Some(selector);
    }
    if !receiver.is(k.identifier) {
        return None;
    }
    for function in receiver.around().filter(|node| node.is_one_of(&[k.arrow_function, k.function_expression])) {
        let params = function.child(f.parameters).or_else(|| function.child(f.parameter));
        let first = params.and_then(|params| if params.is(k.identifier) { Some(params) } else { params.named_child(0) });
        if first.map(Node::text) != Some(receiver.text()) {
            continue;
        }
        let call = function.parent()?.parent().filter(|call| call.is(k.call_expression))?;
        let callee = call.child_of(f.function, k.member_expression)?;
        let is_each = matches!(callee.text_of(f.property), Some("forEach" | "each" | "map"));
        return callee.child(f.object).filter(|_| is_each).and_then(lookup_selector);
    }
    lookups.get(receiver.text()).cloned().flatten()
}

/// The name of a handler: `deleteClub`, or `save` of `this.save`. A function that is written in place has none.
///
// port: src/extractors/plugins/javascript/dom-bindings.ts#handlerName@f94cd31bb4ee
fn handler_name<'t>(node: Node<'t>) -> Option<Text<'t>> {
    let name = if node.is(kinds().identifier) { Some(node) } else { node.child(fields().property).filter(|_| node.is(kinds().member_expression)) };
    name.map(|name| name.text().into())
}
