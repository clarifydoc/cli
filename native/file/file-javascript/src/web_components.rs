//! Elements that a file registers: `customElements.define("club-card", ClubCard)`, `@customElement("club-card") class ClubCard`.
//! A page uses one by its tag, so nothing else says which class it is.

use js_regex::{js_regex, Match};

use crate::index::Index;
use crate::records::CustomElement;

// port: src/extractors/plugins/javascript/web-components.ts#extractCustomElements@6153f6935b2a
// port: src/extractors/plugins/javascript/web-components.ts#DEFINE_RE@fbaf25461324
// port: src/extractors/plugins/javascript/web-components.ts#LIT_RE@51ee39133ec2
pub fn extract_custom_elements<'t>(index: &Index<'t>) -> Vec<CustomElement<'t>> {
    let text = index.text;
    let mut found: Vec<CustomElement> = Vec::new();
    let mut add = |register: Match<'t>| {
        let (tag, class_name) = (register.get(1).unwrap_or_default(), register.get(2).unwrap_or_default());
        if !found.iter().any(|element| element.tag == tag) {
            found.push(CustomElement { tag: tag.into(), class_name: class_name.into(), line: index.line_of(register.start()) });
        }
    };
    if text.contains("customElements") {
        let defined = js_regex!(r#"customElements\s*\.\s*define\s*\(\s*['"]([a-z][a-z0-9]*-[\w-]*)['"]\s*,\s*([A-Za-z_$][\w$]*)"#, "g");
        defined.match_all(text).for_each(&mut add);
    }
    if text.contains("@customElement") {
        let decorated =
            js_regex!(r#"@customElement\s*\(\s*['"]([a-z][a-z0-9]*-[\w-]*)['"]\s*\)\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)"#, "g");
        decorated.match_all(text).for_each(&mut add);
    }
    found
}
