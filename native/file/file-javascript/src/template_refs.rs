//! The names by which a script reaches a component of its template.

use js_regex::js_regex;
use lookup::LookupMap;

use crate::node_utils::each_once;
use crate::records::{SubComponent, Text};
use crate::shared::dispatch_names::tag_key;
use crate::template_tree::is_component_tag;

/// `<ClubForm ref="form">`: the name of the ref, and each variable that `useTemplateRef("form")` gives it.
// port: src/extractors/plugins/javascript/template-refs.ts#addTemplateRefs@c7da1a5260ab
pub fn add_template_refs<'t>(components: &mut [SubComponent<'t>], template: &'t str, script: &str) {
    let mut variables: LookupMap<&str, Vec<&str>> = LookupMap::default();
    // port: src/extractors/plugins/javascript/template-refs.ts#USE_TEMPLATE_REF@31a424eee449
    let use_ref = js_regex!(r#"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*useTemplateRef\s*(?:<[^>]*>)?\s*\(\s*['"]([\w$-]+)['"]"#, "g");
    for found in use_ref.match_all(script) {
        if let (Some(variable), Some(name)) = (found.get(1), found.get(2)) {
            variables.entry(name).or_default().push(variable);
        }
    }
    let mut by_tag: LookupMap<String, usize> = LookupMap::default();
    for (at, component) in components.iter().enumerate() {
        by_tag.insert(tag_key(&component.name), at);
    }
    // port: src/extractors/plugins/javascript/template-refs.ts#OPEN_TAG@09e8be26dc94
    let tags = js_regex!(r#"<([A-Za-z][\w.-]*)((?:"[^"]*"|'[^']*'|[^>'"])*)>"#, "g");
    for tag in tags.match_all(template) {
        let Some(name) = tag.get(1).filter(|name| is_component_tag(name)) else { continue };
        // port: src/extractors/plugins/javascript/template-refs.ts#STATIC_REF@a192ec7ef5d9
        let written = js_regex!(r#"(?:^|\s)ref\s*=\s*(?:"\s*([A-Za-z_$][\w$]*)\s*"|'\s*([A-Za-z_$][\w$]*)\s*')"#);
        let Some(reference) = written.exec(tag.get(2).unwrap_or_default(), 0).and_then(|found| found.first_of(1..=2)) else { continue };
        let Some(&at) = by_tag.get(&tag_key(name)) else { continue };
        let component = &mut components[at];
        let held = variables.get(reference).into_iter().flatten().map(|name| Text::from(name.to_string()));
        component.refs = each_once(std::mem::take(&mut component.refs).into_iter().chain([reference.into()]).chain(held));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ref_and_its_variables_are_names_of_the_component() {
        let mut components = [SubComponent { name: "ClubForm".into(), ..Default::default() }];
        let template = "<ClubForm ref=\"form\" @save='a > b' /><ClubForm ref='other' /><ClubForm :ref=\"none\" /><input ref=\"input\">";
        add_template_refs(&mut components, template, "const held = useTemplateRef<X>('form'); const input = useTemplateRef('input')");
        assert_eq!(components[0].refs, ["form", "held", "other"]);
    }
}
