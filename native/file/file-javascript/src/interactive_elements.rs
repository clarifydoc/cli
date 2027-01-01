//! The elements of JSX that do something, and what the lists hold that a template goes over.

use crate::node_utils::{is_capital, is_dotted};
use crate::shared::node_helpers::is_function_expression;
use file_tree::Node;
use js_regex::{dynamic, js_regex};
use model::trim;

use crate::index::Index;
use crate::jsx::{attributes, is_event_prop, jsx_kinds, tag_name};
use crate::records::{InteractiveElement, Keyed, Text};
use crate::shared::text_scan::matching_bracket;
use crate::syntax::{fields, kinds, Steps};
use crate::template_tree::interactive_html;
use crate::vue_elements::{split_literal_items, STRINGS};

/// One for each event that a tag takes: `<Button onClick={save}>`.
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractInteractiveElements@bc140be876c9
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractEventProps@456c6557e26e
pub fn extract_interactive_elements<'t>(index: &Index<'t>) -> Vec<InteractiveElement<'t>> {
    let mut elements = Vec::new();
    for tag in index.of_kinds(&[jsx_kinds().jsx_opening_element, jsx_kinds().jsx_self_closing_element]) {
        let Some(name) = tag_name(tag) else { continue };
        for (event, attribute) in attributes(tag).filter(|(name, _)| is_event_prop(name)) {
            let element = element_type(name);
            elements.push(InteractiveElement {
                element,
                event: event.into(),
                handler: handler_name(index, attribute).map(Into::into),
                handler_object: handler_object(attribute).map(Into::into),
                line: index.line(tag),
                component: (element == "custom").then(|| name.into()),
                ..Default::default()
            });
        }
    }
    elements
}

/// `actions` of `onClick={actions.sellCar}`.
// port: src/extractors/plugins/javascript/interactive-elements.ts#memberHandlerObject@7fba21d805b8
fn handler_object<'t>(attribute: Node<'t>) -> Option<&'t str> {
    let value = attribute.children().find(|child| child.is(kinds().jsx_expression))?;
    let member = value.named_child(0).filter(|member| value.named_child_count() == 1 && member.is(kinds().member_expression))?;
    let object = member.text_of(fields().object)?;
    let is_chain = is_dotted(object);
    (is_chain && object.split('.').next() != Some("this")).then_some(object)
}

/// The function that an attribute hands on, or the first one that the function written there calls.
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractHandlerName@0c95ecd42a68
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractCallFromArrow@91050febee9d
fn handler_name<'t>(index: &Index<'t>, attribute: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let value = attribute.child(f.value).or_else(|| attribute.children().find(|child| child.is_one_of(&[k.jsx_expression, k.string])))?;
    let handler = value.children().find(|child| child.is_one_of(&[k.identifier, k.member_expression, k.arrow_function, k.function_expression]))?;
    if is_function_expression(handler) {
        first_call(index, handler.child(f.body)?)
    } else {
        Some(last_name(handler))
    }
}

/// The name itself, or the last one of a chain.
fn last_name<'t>(node: Node<'t>) -> &'t str {
    node.text_of(fields().property).unwrap_or(node.text())
}

/// What a handler calls on the way to what it does.
// port: src/extractors/plugins/javascript/interactive-elements.ts#NOISE_CALLS@64b7db9efeb1
const NOISE_CALLS: [&str; 16] = [
    "stopPropagation",
    "preventDefault",
    "stopImmediatePropagation",
    "persist",
    "Number",
    "String",
    "Boolean",
    "parseInt",
    "parseFloat",
    "trim",
    "toString",
    "log",
    "warn",
    "error",
    "debug",
    "info",
];

/// Where there is no other, it is the first of those.
// port: src/extractors/plugins/javascript/interactive-elements.ts#findFirstCall@c8d86bcb567d
// port: src/extractors/plugins/javascript/interactive-elements.ts#getCalleeIdentifier@de5f9a993561
fn first_call<'t>(index: &Index<'t>, body: Node<'t>) -> Option<&'t str> {
    let callees = || {
        let callees = index.below(body, kinds().call_expression).filter_map(|call| call.child(fields().function));
        callees.filter(|callee| callee.is_one_of(&[kinds().identifier, kinds().member_expression])).map(last_name).filter(|name| !name.is_empty())
    };
    callees().find(|name| !NOISE_CALLS.contains(name)).or_else(|| callees().next())
}

/// What a tag is to its user. React Native has names of its own.
// port: src/extractors/plugins/javascript/interactive-elements.ts#resolveElementType@95a2ca091c9c
// port: src/extractors/plugins/javascript/interactive-elements.ts#NATIVE_TAGS@a435b20d4a2c
fn element_type(tag: &str) -> &'static str {
    match tag {
        "Pressable" | "TouchableOpacity" | "TouchableHighlight" | "TouchableWithoutFeedback" | "TouchableNativeFeedback" => "button",
        "TextInput" | "Switch" => "input",
        "Picker" => "select",
        _ => interactive_html(&tag.to_lowercase()).unwrap_or(if is_capital(tag) { "custom" } else { "button" }),
    }
}

/// An expression that is a function: `(a, b) => ..`, `async () => ..`, `function () { .. }`.
// port: src/extractors/plugins/javascript/interactive-elements.ts#INLINE_FUNCTION@90aaf055a056
// port: src/extractors/plugins/javascript/prop-bindings.ts#INLINE_FN@189a0ea56420
pub fn is_inline_function(text: &str) -> bool {
    js_regex!(r"^(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|^(?:async\s+)?function\b").test(text)
}

/// The functions under each key of the objects of a list.
#[derive(Default)]
struct Callbacks<'t>(Vec<(Text<'t>, Vec<Text<'t>>)>);

impl<'t> Callbacks<'t> {
    fn add(&mut self, key: impl Into<Text<'t>>, function: impl Into<Text<'t>>) {
        let (key, function) = (key.into(), function.into());
        match self.0.iter_mut().find(|(known, _)| *known == key) {
            Some((_, functions)) if functions.contains(&function) => {}
            Some((_, functions)) => functions.push(function),
            None => self.0.push((key, vec![function])),
        }
    }

    fn keyed(self) -> Option<Keyed<'t, Vec<Text<'t>>>> {
        (!self.0.is_empty()).then(|| self.0.into_iter().collect())
    }
}

/// An object without its braces.
pub fn inside_braces(item: &str) -> Option<&str> {
    trim(item).strip_prefix('{')?.strip_suffix('}')
}

/// `items = [{ label: "Sell", action: this.sell }]`: the functions that the objects of the one list of this name hold, by key.
/// One that is written there has the name of a held function, `<items[].action@`, up to its line.
// port: src/extractors/plugins/javascript/interactive-elements.ts#literalCallbacksOf@c1760b51fb43
pub fn literal_callbacks_of<'t>(source: &'t str, script: &str, depth: u32) -> Option<Keyed<'t, Vec<Text<'t>>>> {
    let mut callbacks = Callbacks::default();
    add_literal_callbacks(source, script, depth, &mut callbacks);
    callbacks.keyed()
}

fn add_literal_callbacks(source: &str, script: &str, depth: u32, callbacks: &mut Callbacks) {
    let Some(name) = js_regex!(r"^(?:this\.)?([A-Za-z_$][\w$]*)$").first_group(trim(source)) else { return };
    let Some(list) = literal_list(name, script) else { return };
    for item in split_literal_items(list).into_iter().map(trim) {
        if let Some(spread) = js_regex!(r"^\.\.\.\s*([A-Za-z_$][\w$]*|this\.[A-Za-z_$][\w$]*)$").first_group(item) {
            if depth < 2 && spread != name {
                add_literal_callbacks(spread, script, depth + 1, callbacks);
            }
            continue;
        }
        for entry in inside_braces(item).map(split_literal_items).unwrap_or_default() {
            let named = js_regex!(r#"^\s*['"]?([A-Za-z_$][\w$]*)['"]?\s*(?::\s*(?:this\.)?([A-Za-z_$][\w$]*)(?:\.bind\(this\))?)?\s*$"#).exec(entry, 0);
            if let Some((key, function)) = named.and_then(|entry| Some((entry.get(1)?, entry.get(2).or(entry.get(1))?))) {
                if !matches!(function, "undefined" | "null" | "true" | "false" | "this") {
                    callbacks.add(key.to_string(), function.to_string());
                }
                continue;
            }
            let written = js_regex!(r#"^\s*['"]?([A-Za-z_$][\w$]*)['"]?\s*:\s*([\s\S]+)$"#).exec(entry, 0);
            if let Some((key, _)) = written.and_then(|entry| entry.get(1).zip(entry.get(2))).filter(|(_, value)| is_inline_function(trim(value))) {
                callbacks.add(key.to_string(), format!("<{name}[].{key}@"));
            }
        }
    }
}

/// What stands in the list that a script gives a name, or returns from a function of that name. There has to be one.
fn literal_list<'s>(name: &str, script: &'s str) -> Option<&'s str> {
    // The name stands in a pattern as it is, where a `$` is the end of the text.
    if name.contains('$') {
        return None;
    }
    // `(?<![\w$.])name\s*[:=]\s*(?:(?:ref|shallowRef|reactive|computed)\s*(?:<[^>()]*>)?\s*\(\s*(?:\(\s*\)\s*=>\s*)?)?\[`
    // `(?<![\w$.])name\s*\(\s*\)\s*\{\s*return\s*\[`
    let mut opened = Vec::new();
    for behind in [r"\s*[:=]\s*(?:(?:ref|shallowRef|reactive|computed)\s*(?:<[^>()]*>)?\s*\(\s*(?:\(\s*\)\s*=>\s*)?)?\[", r"\s*\(\s*\)\s*\{\s*return\s*\["] {
        let list = dynamic(&[r"(?<![\w$.])", name, behind].concat(), "g").ok()?;
        opened.extend(list.match_all(script).map(|list| list.end() - 1).take(2));
    }
    let [open] = opened[..] else { return None };
    Some(&script[open + 1..matching_bracket(script, open, STRINGS)?])
}

/// The same of a list that is written where it is gone over: what each function of it calls, and the functions it names.
// port: src/extractors/plugins/javascript/interactive-elements.ts#inlineCallbacksOf@cdb470e6eac9
pub fn inline_callbacks_of<'t>(source: &'t str) -> Option<Keyed<'t, Vec<Text<'t>>>> {
    let list = trim(source).strip_prefix('[')?.strip_suffix(']')?;
    let mut callbacks = Callbacks::default();
    for entry in split_literal_items(list).into_iter().filter_map(inside_braces).flat_map(split_literal_items) {
        let entry = js_regex!(r#"^\s*['"]?([A-Za-z_$][\w$]*)['"]?\s*:\s*([\s\S]+?)\s*$"#).exec(entry, 0);
        let Some((key, value)) = entry.and_then(|entry| entry.get(1).zip(entry.get(2))) else { continue };
        if is_inline_function(value) {
            let calls = js_regex!(r"(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(", "g").match_all(value).filter_map(|call| call.get(1));
            calls.filter(|name| !js_regex!(r"^(?:async|function|if|return|await|emit|\$emit)$").test(*name)).for_each(|name| callbacks.add(key, name));
        } else if js_regex!(r"^[a-z_$][\w$]*$").test(value) && !matches!(value, "undefined" | "null" | "true" | "false") {
            callbacks.add(key, value);
        }
    }
    callbacks.keyed()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn elements(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let say = |e: InteractiveElement| {
                let object = e.handler_object.map(|object| format!("{object}.")).unwrap_or_default();
                format!("{} {} {object}{}", e.component.unwrap_or(e.element.into()), e.event, e.handler.unwrap_or("-".into()))
            };
            extract_interactive_elements(index).into_iter().map(say).collect()
        })
    }

    #[test]
    fn a_tag_has_its_handlers() {
        assert_eq!(
            elements("<div><a onClick={props.actions.sell} onFocus={this.look} title='x'/><Card onOpen={open}>b</Card></div>"),
            ["link onClick props.actions.sell", "link onFocus look", "Card onOpen open"]
        );
        assert_eq!(elements("<Pressable onPress={(e) => { e.preventDefault(); club.save(Number(id)); }} />"), ["button onPress save"]);
        assert_eq!(
            elements("<b onClick={function () { log(1) }} onBlur='x' onKeyUp onDrop={drops[0]}/>"),
            ["button onClick log", "button onBlur -", "button onKeyUp -", "button onDrop -"]
        );
    }

    fn callbacks(found: Option<Keyed<'_, Vec<Text<'_>>>>) -> Vec<String> {
        found.map(|found| found.rows().iter().map(|(key, functions)| format!("{key}:{}", functions.join("|"))).collect()).unwrap_or_default()
    }

    #[test]
    fn a_list_holds_functions() {
        let script = "const items = computed<Item[]>(() => [{ run: () => go(), 'end': this.stop.bind(this), off: null }, ...more, 'x']);
const more = [...items, { end: halt }];";
        // A type with brackets is none that is passed over.
        assert!(literal_callbacks_of("this.items", &script.replace("Item[]", "(Item)"), 0).is_none());
        assert_eq!(callbacks(literal_callbacks_of("this.items", script, 0)), ["run:<items[].run@", "end:stop|halt"]);
        assert_eq!(callbacks(literal_callbacks_of("rows", "rows() { return [{ sell }] }", 0)), ["sell:sell"]);
        assert!(literal_callbacks_of("rows", "let rows = [{ sell }]; rows = [{ buy }]", 0).is_none());
        assert!(literal_callbacks_of("rows$", "rows$ = [{ sell }]", 0).is_none());
        let written = " [{ run: () => { if (a) go(); emit('x') }, end: stop, of: Club }] ";
        assert_eq!(callbacks(inline_callbacks_of(written)), ["run:go", "end:stop"]);
    }
}
