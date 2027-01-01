//! The markup of a file of Svelte, and what of it calls functions of the script.

use std::hash::Hash;

use js_regex::js_regex;
use lookup::LookupSet;

use crate::node_utils::is_name;
use crate::records::{ElementRequest, FunctionProp, InteractiveElement, TemplateNode, Text};
use crate::shared::text_scan::LineStarts;
use crate::template_tree::{build_html_template_tree, resolve_interactive_element_kind, Dialect};

/// The markup of a file of Svelte: the file without its scripts and its styles, of which only the ends of their lines stay.
pub struct SvelteMarkup {
    text: String,
    lines: LineStarts,
}

impl SvelteMarkup {
    /// None where a file has no element and no loop.
    // port: src/parsers/svelte-sfc.ts#parseSvelteSfc@e00ed8f5f996
    pub fn of(source: &str) -> Option<Self> {
        let text = blank_non_markup(source);
        let has_markup = js_regex!(r"<[A-Za-z]").test(&*text) || js_regex!(r"\{#each\b").test(&*text);
        has_markup.then(|| SvelteMarkup { lines: LineStarts::of(&text), text })
    }

    pub fn tree<'t>(&self) -> Vec<TemplateNode<'t>> {
        build_html_template_tree(&self.text, 0, &self.lines, &SVELTE)
    }

    /// What its user can do. `page` is the path that the file is served at, to which a form without a whole `action` is sent.
    // port: src/parsers/svelte-sfc.ts#extractSvelteInteractiveElements@ac219531a8ea
    pub fn interactive_elements<'t>(&self, page: Option<&str>) -> Vec<InteractiveElement<'t>> {
        let mut elements = Vec::new();
        for Tag { name: tag, at, attributes } in scan_svelte_tags(&self.text) {
            let line = self.lines.line(at);
            let element = resolve_interactive_element_kind(tag);
            // A component takes functions as properties, `onCheckedChange`.
            let is_component = is_component(tag);
            if let Some(target) = page.filter(|_| tag == "form").and_then(|page| form_target(page, &attributes)) {
                let request = Some(ElementRequest { method: "POST".into(), target: target.into(), attribute: None });
                elements.push(InteractiveElement { element: "form", event: "submit".into(), line, request, ..Default::default() });
            }
            for Attribute { name, value } in attributes {
                let is_event = name.starts_with("on:")
                    || js_regex!(r"^on[a-z]+$").test(name) && SVELTE5_EVENTS.contains(&&name[2..])
                    || is_component && js_regex!(r"^on[A-Z]\w*$").test(name);
                if is_event {
                    let component = (is_component && element == "custom").then(|| owned(tag));
                    elements.push(InteractiveElement { element, event: owned(name), handler: clean_handler(value), line, component, ..Default::default() });
                } else if name.starts_with("bind:") {
                    elements.push(InteractiveElement { element, event: owned(name), line, ..Default::default() });
                }
            }
        }
        elements
    }

    /// The functions that a component is given, under whatever name: `release={releasePlayer}`, `{closeDialog}`. What is called
    /// `on…` is among the elements, and a name that `hands_on` does not know is data.
    // port: src/parsers/svelte-sfc.ts#extractSvelteFunctionProps@e60b49cdc10e
    pub fn function_props<'t>(&self, hands_on: impl Fn(&str) -> bool) -> Vec<FunctionProp<'t>> {
        // port: src/parsers/svelte-sfc.ts#NOT_A_FUNCTION_PROP@affdf598d479
        let is_data = js_regex!(r"^(?:class|style|this|slot|id|key|href|src|alt|name|type|value|title)$");
        let mut props = Vec::new();
        for Tag { name: tag, at, attributes } in scan_svelte_tags(&self.text).into_iter().filter(|tag| is_component(tag.name)) {
            for Attribute { name, value } in attributes {
                let Some(value) = value.map(model::trim) else { continue };
                if name.contains(':') || js_regex!(r"^on[A-Z]").test(name) || is_data.test(name) || name.starts_with("...") {
                    continue;
                }
                let handler = if is_name(value) { Some(value) } else { sole_call(value) };
                if let Some(handler) = handler.filter(|handler| hands_on(handler)) {
                    let (component, prop, handler) = (owned(tag), owned(name), owned(handler));
                    props.push(FunctionProp { component, prop, handler, line: self.lines.line(at), ..Default::default() });
                }
            }
        }
        props
    }

    /// Whether it has a component that a function can be given to.
    pub fn has_components(&self) -> bool {
        js_regex!(r"<[A-Z]|<[a-z]\w*\.").test(&*self.text)
    }
}

fn owned<'t>(text: &str) -> Text<'t> {
    text.to_string().into()
}

fn is_component(tag: &str) -> bool {
    tag.starts_with(|first: char| first.is_ascii_uppercase()) || tag.contains('.')
}

/// Where a form of a page sends what is in it: `action="?/rename"` is an action of the page itself.
fn form_target(page: &str, attributes: &[Attribute]) -> Option<String> {
    let value = |attribute: &Attribute| model::trim(attribute.value.unwrap_or_default()).to_string();
    attributes.iter().find(|attribute| attribute.name == "method" && js_regex!(r"^post$", "i").test(&*value(attribute)))?;
    let action = attributes.iter().find(|attribute| attribute.name == "action").map(value).unwrap_or_default();
    let target = match action.chars().next() {
        None => page.to_string(),
        Some('?') => format!("{page}{action}"),
        Some('/') => action,
        Some(_) => return None,
    };
    (!target.contains(['{', '}', '$'])).then_some(target)
}

// port: src/parsers/svelte-sfc.ts#SVELTE_DIALECT@152f76faedb4
const SVELTE: Dialect = Dialect {
    // port: src/parsers/svelte-sfc.ts#SVELTE_DIALECT.isLoopAttr@0482ac348c60
    is_loop: |_| false,
    // port: src/parsers/svelte-sfc.ts#SVELTE_DIALECT.hasBinding@7fd0b539fefc
    has_binding: |attributes| js_regex!(r"\bon:[a-zA-Z]").test(attributes) || js_regex!(r"\bbind:[a-zA-Z]").test(attributes),
    props: extract_svelte_props,
    listeners: None,
    has_blocks: true,
};

// port: src/parsers/svelte-sfc.ts#blankNonMarkup@77826c91aa7f
fn blank_non_markup(source: &str) -> String {
    let text = js_regex!(r"<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>", "gi").replace_with(source, |part| only_line_ends(part.as_str()));
    js_regex!(r"<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>", "gi").replace_with(&*text, |part| only_line_ends(part.as_str()))
}

fn only_line_ends(text: &str) -> String {
    "\n".repeat(text.matches('\n').count())
}

// port: src/parsers/svelte-sfc.ts#extractSvelteProps@f392c71055da
fn extract_svelte_props(attributes: &str) -> Vec<String> {
    let names = js_regex!(r"(?:^|\s)((?:bind:|on:|class:)?[a-zA-Z][a-zA-Z0-9:-]*)\s*=", "g").match_all(attributes);
    let is_event = |name: &str| name.starts_with("on:") || name.strip_prefix("on").is_some_and(|event| SVELTE5_EVENTS.contains(&event));
    let mut props: Vec<String> =
        names.filter_map(|name| name.get(1)).filter(|name| !is_event(name) && *name != "class" && *name != "style").map(str::to_string).collect();
    // `{club}` alone names the attribute too.
    let short = js_regex!(r"(?<!=)\{(\.\.\.)?([a-zA-Z][a-zA-Z0-9]*)\}", "g").match_all(attributes);
    props.extend(short.map(|name| if name.get(1).is_some() { "...spread" } else { name.get(2).unwrap_or_default() }.to_string()));
    props
}

/// The events of a page that an attribute without a colon can name: a property called `once` or `onboarding` is none.
// port: src/parsers/svelte-sfc.ts#SVELTE5_EVENTS@f1bc2e0d8605
const SVELTE5_EVENTS: [&str; 40] = [
    "click",
    "dblclick",
    "input",
    "change",
    "submit",
    "reset",
    "keydown",
    "keyup",
    "keypress",
    "blur",
    "focus",
    "focusin",
    "focusout",
    "mousedown",
    "mouseup",
    "mouseenter",
    "mouseleave",
    "mouseover",
    "mouseout",
    "mousemove",
    "contextmenu",
    "touchstart",
    "touchend",
    "touchmove",
    "pointerdown",
    "pointerup",
    "pointermove",
    "drop",
    "dragstart",
    "dragend",
    "dragover",
    "scroll",
    "wheel",
    "load",
    "error",
    "toggle",
    "select",
    "paste",
    "copy",
    "cut",
];

struct Tag<'m> {
    name: &'m str,
    at: usize,
    attributes: Vec<Attribute<'m>>,
}

struct Attribute<'m> {
    name: &'m str,
    /// What stands in its quotes or its braces. None where it is a name alone.
    value: Option<&'m str>,
}

/// Every tag with its attributes. A value can hold braces of its own.
// port: src/parsers/svelte-sfc.ts#scanSvelteTags@36da73ab27d9
fn scan_svelte_tags(markup: &str) -> Vec<Tag<'_>> {
    let bytes = markup.as_bytes();
    let mut tags = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'{' {
            // No tag stands in what a text shows.
            at = brace_end(markup, at);
            continue;
        }
        if bytes[at] != b'<' || !bytes.get(at + 1).is_some_and(u8::is_ascii_alphabetic) {
            at += 1;
            continue;
        }
        let name = js_regex!(r"^[a-zA-Z][\w.:-]*").exec(model::first_units(&markup[at + 1..], 199), 0).map_or("", |name| name.as_str());
        let (attributes, end) = attributes_from(markup, at + 1 + name.len());
        tags.push(Tag { name, at, attributes });
        at = end + 1;
    }
    tags
}

/// The attributes of a tag, and where it ends.
fn attributes_from(markup: &str, from: usize) -> (Vec<Attribute<'_>>, usize) {
    let bytes = markup.as_bytes();
    let mut attributes = Vec::new();
    let mut at = from;
    while let Some(first) = markup[at..].chars().next().filter(|first| *first != '>') {
        if first == '{' {
            let end = brace_end(markup, at);
            let inner = model::trim(in_braces(markup, at, end));
            if js_regex!(r"^[a-zA-Z_$][\w$]*$").test(inner) {
                attributes.push(Attribute { name: inner, value: Some(inner) });
            }
            at = end;
            continue;
        }
        let key = js_regex!(r"^[^\s=>/{]+").exec(model::first_units(&markup[at..], 200), 0).map_or("", |key| key.as_str());
        if key.is_empty() {
            at += first.len_utf8();
            continue;
        }
        at += key.len();
        let equals = after_space(markup, at);
        if bytes.get(equals) != Some(&b'=') {
            attributes.push(Attribute { name: key, value: None });
            continue;
        }
        let start = after_space(markup, equals + 1);
        let (value, end) = value_from(markup, start);
        attributes.push(Attribute { name: key, value: Some(value) });
        at = end;
    }
    (attributes, at)
}

/// The value that starts there, and where it ends.
fn value_from(markup: &str, start: usize) -> (&str, usize) {
    let bytes = markup.as_bytes();
    match bytes.get(start) {
        Some(b'{') => {
            let end = brace_end(markup, start);
            (in_braces(markup, start, end), end)
        }
        Some(quote @ (b'"' | b'\'')) => {
            let mut end = start + 1;
            while bytes.get(end).is_some_and(|byte| byte != quote) {
                end = if bytes[end] == b'{' { brace_end(markup, end) } else { end + 1 };
            }
            let value = &markup[start + 1..end];
            let trimmed = model::trim(value);
            let is_expression = trimmed.len() > 1 && trimmed.starts_with('{') && trimmed.ends_with('}');
            (if is_expression { &trimmed[1..trimmed.len() - 1] } else { value }, (end + 1).min(bytes.len()))
        }
        _ => {
            let value = js_regex!(r"^[^\s>]+").exec(&markup[start..], 0).map_or("", |value| value.as_str());
            (value, start + value.len())
        }
    }
}

fn after_space(text: &str, from: usize) -> usize {
    text.len() - model::trim_start(&text[from..]).len()
}

/// Behind the brace that closes the one at `open`, or the end of the text.
fn brace_end(text: &str, open: usize) -> usize {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, open);
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'\'' | b'"' | b'`' => {
                at += 1;
                while bytes.get(at).is_some_and(|next| *next != byte) {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
            }
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return at + 1;
                }
            }
            _ => {}
        }
        at += 1;
    }
    bytes.len()
}

/// What stands between two braces. Of a text that ends before the second, all but the last sign.
fn in_braces(text: &str, open: usize, end: usize) -> &str {
    let last = text.floor_char_boundary(end - 1);
    text.get(open + 1..last).unwrap_or_default()
}

/// The one function that `() => sign(id)` calls: none where it calls two.
// port: src/parsers/svelte-sfc.ts#soleCall@4c391f65091d
fn sole_call(text: &str) -> Option<&str> {
    // port: src/parsers/svelte-sfc.ts#INLINE_CALL@bc7866dce452
    let inline = js_regex!(r"^(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{?\s*(?:(?:void|await|return)\s+)?([A-Za-z_$][\w$]*)\s*\(");
    let call = inline.exec(text, 0)?;
    let mut depth = 1;
    let mut at = call.end();
    while let Some(byte) = text.as_bytes().get(at).filter(|_| depth > 0) {
        depth += i32::from(*byte == b'(') - i32::from(*byte == b')');
        at += 1;
    }
    call.get(1).filter(|_| !js_regex!(r"[A-Za-z_$][\w$]*\s*\(").test(&text[at..]))
}

/// A handler as the name of what it calls. `$table.nextPage()` is the method of the store `table`: the `$` only listens to it.
// port: src/parsers/svelte-sfc.ts#cleanHandler@c10141dbc4c0
fn clean_handler<'t>(value: Option<&str>) -> Option<Text<'t>> {
    let text = model::trim(value.filter(|value| !value.is_empty())?);
    if let Some(call) = js_regex!(r"(?:^|=>\s*|[^A-Za-z0-9_$.])\$([A-Za-z_][\w$]*)\.([A-Za-z_$][\w$]*)\s*(?:\(|$)").exec(text, 0) {
        return Some(format!("{}.{}", call.get(1)?, call.get(2)?).into());
    }
    let first_call = js_regex!(r"(?:^|[^\w$.])(?!(?:if|for|while|switch|return|await|void|new|typeof|catch)\b)([a-zA-Z_$][\w$]*)\s*\(");
    let name = js_regex!(r"=>\s*([a-zA-Z_$][\w$]*)")
        .first_group(text)
        .or_else(|| first_call.first_group(js_regex!(r"=>\s*\{([\s\S]*)\}\s*$").first_group(text)?))
        .or_else(|| js_regex!(r"^([a-zA-Z_$][\w$]*)").first_group(text));
    Some(owned(name.unwrap_or(text)))
}

/// What is in a list, each once.
pub fn each_once<T: Clone + Eq + Hash>(all: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut seen = LookupSet::default();
    all.into_iter().filter(|one| seen.insert(one.clone())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn elements(source: &str) -> Vec<String> {
        let markup = SvelteMarkup::of(source).unwrap();
        let elements = markup.interactive_elements(Some("/clubs"));
        elements
            .into_iter()
            .map(|e| {
                let request = e.request.map(|request| format!(" {}", request.target)).unwrap_or_default();
                format!("{}{} {}={}{request}", e.line, e.component.map(|c| format!(" {c}")).unwrap_or_default(), e.event, e.handler.unwrap_or("-".into()))
            })
            .collect()
    }

    #[test]
    fn a_handler_is_named_by_what_it_calls() {
        let of = |text| clean_handler(Some(text)).unwrap().into_owned();
        assert_eq!(
            ["save", "() => save(club)", "() => { void run({ id }); }", "() => $kit.next()", "$kit.next", "(1)"].map(of),
            ["save", "save", "run", "kit.next", "kit.next", "(1)"]
        );
        assert_eq!((clean_handler(None), clean_handler(Some(""))), (None, None));
    }

    #[test]
    fn a_tag_has_the_events_that_it_listens_to() {
        let source = "<script>\nlet a;\n</script><style>\n</style>\n<button onclick={() => { save({ id }); }} once={x}>{'<p onclick={a}>'}</button>\n<Kit.Root onOpenChange={change} on:done bind:open {onclick}/><p a=b\"c on:x='{go}' on:y=\"a{'\"'}b\">";
        assert_eq!(
            elements(source),
            [
                "5 onclick=save",
                "6 Kit.Root onOpenChange=change",
                "6 Kit.Root on:done=-",
                "6 bind:open=-",
                "6 Kit.Root onclick=onclick",
                "6 on:x=go",
                "6 on:y=a"
            ]
        );
    }

    #[test]
    fn a_form_is_sent_to_its_page() {
        let form = |attributes: &str| elements(&format!("<form {attributes}>")).pop();
        assert_eq!(form("method='post' action='?/rename'").as_deref(), Some("1 submit=- /clubs?/rename"));
        assert_eq!(form("method=POST").as_deref(), Some("1 submit=- /clubs"));
        assert_eq!([form("method=GET"), form("method=post action={to}"), form("method=post action='/a/{id}'")], [None, None, None]);
    }

    #[test]
    fn a_component_is_given_functions() {
        let markup = SvelteMarkup::of(
            "<Card release={drop} {close} title={drop} sign={() => add('9')} two={() => a() && add()} other={x} />\n<div a={drop}/><Ui.card go=\"{drop}\"/>",
        )
        .unwrap();
        let props = markup.function_props(|name| ["drop", "close", "add", "a"].contains(&name));
        let props: Vec<String> = props.iter().map(|prop| format!("{}.{}={}@{}", prop.component, prop.prop, prop.handler, prop.line)).collect();
        assert_eq!(props, ["Card.release=drop@1", "Card.close=close@1", "Card.sign=add@1", "Ui.card.go=drop@2"]);
    }

    #[test]
    fn what_nothing_closes_ends_with_the_text() {
        assert_eq!(elements("<p on:a={go"), ["1 on:a=g"]);
        assert_eq!(elements("<p on:a={é"), ["1 on:a=-"]);
        assert_eq!(elements("<p on:a='go"), ["1 on:a=go"]);
        assert!(SvelteMarkup::of("<script><p></script>").is_none());
    }

    #[test]
    fn a_tag_says_the_names_of_its_properties() {
        assert_eq!(
            extract_svelte_props(" club={a} bind:value={b} on:click={c} onclick={d} class=\"e\" {kit} {...rest}"),
            ["club", "bind:value", "kit", "...spread"]
        );
    }
}
