//! Listeners that a component of Vue is given in one object: `<ClubDialog v-bind="listeners" />`.

use js_regex::{dynamic, escape, js_regex};
use model::{split_top_level, Split};

use crate::records::{InteractiveElement, Text};
use crate::shared::text_scan::matching_bracket;
use crate::vue_elements::{opening_tags, Template, STRINGS};

/// `v-bind="listeners"` with `const listeners = { onConfirm: save }` in the script: each key is what `@confirm="save"` would be.
// port: src/extractors/plugins/javascript/bound-listeners.ts#boundListeners@0a8c4d4e01c1
pub fn bound_listeners<'t>(template: Template<'_, 't>, script: &str) -> Vec<InteractiveElement<'t>> {
    let mut elements = Vec::new();
    if !js_regex!(r"\bv-bind\s*=").test(template.text) {
        return elements;
    }
    for tag in opening_tags(template.text) {
        let (Some(component), attributes) = (tag.get(1), tag.get(2).unwrap_or_default()) else { continue };
        let object = js_regex!(r#"(?:^|\s)v-bind\s*=\s*(?:"([A-Za-z_$][\w$]*)"|'([A-Za-z_$][\w$]*)')"#).exec(attributes, 0);
        let Some(name) = object.and_then(|object| object.first_of(1..=2)) else { continue };
        // A tag of HTML, `slot`, `template` and `component` take no listeners in an object.
        if component.bytes().all(|sign| sign.is_ascii_lowercase()) {
            continue;
        }
        for (event, handler) in object_literal(script, name).map(listeners_of).unwrap_or_default() {
            // What the tag itself says wins.
            // `(?:^|\s)(?:@|v-on:)event(?:[.=\s]|$)`
            let written = dynamic(&[r"(?:^|\s)(?:@|v-on:)", &event, r"(?:[.=\s]|$)"].concat(), "i");
            if written.is_ok_and(|written| written.test(attributes)) {
                continue;
            }
            elements.push(InteractiveElement {
                element: "custom",
                event: format!("@{event}").into(),
                handler: Some(handler.to_string().into()),
                line: template.line(&tag),
                component: Some(component.into()),
                ..Default::default()
            });
        }
    }
    elements
}

/// What stands in the object that a script gives a name: `const name = { .. }`, `computed(() => ({ .. }))`, `reactive({ .. })`.
// port: src/extractors/plugins/javascript/bound-listeners.ts#objectLiteral@6ef346fac7ff
pub fn object_literal<'s>(script: &'s str, name: &str) -> Option<&'s str> {
    // `(?:const|let|var)\s+name\s*(?::[^=\n]+)?=\s*(?:computed\s*\(\s*\(\s*\)\s*=>\s*\(?\s*|reactive\s*\(\s*)?\{`
    let value = r"\s*(?::[^=\n]+)?=\s*(?:computed\s*\(\s*\(\s*\)\s*=>\s*\(?\s*|reactive\s*\(\s*)?\{";
    let declaration = dynamic(&[r"(?:const|let|var)\s+", &escape(name), value].concat(), "").ok()?.exec(script, 0)?;
    let open = declaration.end() - 1;
    Some(&script[open + 1..matching_bracket(script, open, STRINGS)?])
}

/// The entries of an object, as they are written.
// port: src/extractors/plugins/javascript/bound-listeners.ts#objectEntries@1792be0ba1a9
fn object_entries(body: &str) -> Vec<&str> {
    split_top_level(body, Split { escapes: STRINGS, ..Split::default() })
}

/// The event and the handler of each `onConfirm: save`: a function, a name, or the key itself where nothing else is said.
// port: src/extractors/plugins/javascript/bound-listeners.ts#listenersOf@64445f15e214
fn listeners_of(body: &str) -> Vec<(Text<'_>, &str)> {
    let entry = js_regex!(r"^\s*(?:\/\/[^\n]*\n\s*)*(on[A-Z][\w$]*)\s*(?::\s*([\s\S]+?))?\s*$");
    let is_handler = js_regex!(r"^(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*=>|^(?:async\s+)?function\b|^[A-Za-z_$][\w$.]*$");
    let listener = |text| {
        let entry = entry.exec(text, 0)?;
        let key = entry.get(1)?;
        let handler = entry.get(2).unwrap_or(key);
        let event = [&*key[2..3].to_ascii_lowercase(), &key[3..]].concat();
        is_handler.test(handler).then_some((event.into(), handler))
    };
    object_entries(body).into_iter().filter_map(listener).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::text_scan::LineStarts;

    fn bound(template: &str, script: &str) -> Vec<String> {
        let elements = bound_listeners(Template { raw: template, text: template, start: 0, lines: &LineStarts::of(template) }, script);
        elements.iter().map(|e| format!("{} {} {} {}", e.component.as_deref().unwrap(), e.event, e.handler.as_deref().unwrap(), e.line)).collect()
    }

    #[test]
    fn an_object_is_a_list_of_listeners() {
        let script = "const all = computed(() => ({ onConfirm: () => emit('confirm', '}'), onCancel: close, onDelete, size: 2, // sold\n onSell: sell() }))";
        let template = "<div>\n<ClubDialog v-bind=\"all\" @delete=\"drop\" />\n<div v-bind='all'></div></div>";
        assert_eq!(bound(template, script), ["ClubDialog @confirm () => emit('confirm', '}') 2", "ClubDialog @cancel close 2"]);
        assert!(bound("<club-dialog v-bind=\"other\" />", script).is_empty());
    }
}
