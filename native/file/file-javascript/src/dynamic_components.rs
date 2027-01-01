//! `<component :is="..">`: the components that such a tag can stand for.

use js_regex::js_regex;

use crate::bound_listeners::{object_entries, object_literal};
use crate::records::{Analysis, SubComponent, Text};
use crate::svelte_sfc::each_once;
use crate::template_scopes::is_plain_name;
use crate::vue_elements::Template;

/// The most that one tag may stand for.
// port: src/extractors/plugins/javascript/dynamic-components.ts#MAX_CANDIDATES@d059dd0e21cb
const MOST: usize = 8;

/// Each that the script names is a component of the file, and has what is bound on the tag. Where one of them is not loaded, or
/// is no name, there is none.
// port: src/extractors/plugins/javascript/dynamic-components.ts#addDynamicComponents@e5d3da1e5077
pub fn add_dynamic_components<'t>(analysis: &mut Analysis<'t>, template: Template<'_, 't>, script: &str) {
    if !js_regex!(r"<component\b").test(template.text) {
        return;
    }
    for tag in js_regex!(r#"<component\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>"#, "g").match_all(template.text) {
        let is = js_regex!(r#"(?:^|\s)(?::is|v-bind:is)\s*=\s*(?:"([^"]*)"|'([^']*)')"#).exec(tag.get(1).unwrap_or_default(), 0);
        let Some(names) = is.and_then(|is| candidates_of(model::trim(is.first_of(1..=2)?), script)) else { continue };
        let source_of =
            |name: &str| analysis.imports.iter().find(|import| import.specifiers.iter().any(|known| known == name)).map(|import| import.source.clone());
        let candidates: Vec<(Text, Option<Text>)> = names.into_iter().map(|name| (name.to_string().into(), source_of(name))).collect();
        if candidates.is_empty() || candidates.len() > MOST || candidates.iter().any(|(_, source)| source.is_none()) {
            continue;
        }
        let line = template.line(&tag);
        for element in &mut analysis.elements {
            if element.element == "custom" && element.component.as_deref() == Some("component") && element.line == line {
                element.component_candidates = candidates.iter().map(|(name, _)| name.clone()).collect();
            }
        }
        for (name, import_source) in candidates {
            if !analysis.components.iter().any(|known| known.name == name) {
                analysis.components.push(SubComponent { name, import_source, line, ..Default::default() });
            }
        }
    }
}

/// `wide ? WideCard : NarrowCard`, `CARDS[kind]`, `Card`.
// port: src/extractors/plugins/javascript/dynamic-components.ts#candidatesOf@324ed72eee0a
fn candidates_of<'s>(expression: &'s str, script: &'s str) -> Option<Vec<&'s str>> {
    if let Some(either) = js_regex!(r"^[^?]+\?\s*([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$").exec(expression, 0) {
        return Some(each_once([either.get(1)?, either.get(2)?]));
    }
    if let Some(table) = js_regex!(r"^([A-Za-z_$][\w$]*)\s*(?:\[[^\]]+\]|\.[A-Za-z_$][\w$]*)$").first_group(expression) {
        let entries = object_entries(object_literal(script, table)?).into_iter().filter(|entry| !model::trim(entry).is_empty());
        let names = entries.map(|entry| {
            js_regex!(r#"^\s*(?:['"]?[\w$-]+['"]?|\[[^\]]+\])\s*:\s*([A-Za-z_$][\w$]*)\s*$"#)
                .first_group(entry)
                .or_else(|| js_regex!(r"^\s*([A-Za-z_$][\w$]*)\s*$").first_group(entry))
        });
        return names.collect::<Option<Vec<_>>>().map(each_once);
    }
    (is_plain_name(expression) && expression.starts_with(|first: char| first.is_ascii_uppercase())).then(|| vec![expression])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tag_stands_for_what_the_script_names() {
        let script = "const CARDS = { club: ClubCard, 'home-team': TeamCard, PlayerCard, }; const OTHER = { club: h(ClubCard) }";
        assert_eq!(candidates_of("CARDS[kind]", script).unwrap(), ["ClubCard", "TeamCard", "PlayerCard"]);
        assert_eq!(candidates_of("CARDS.club", script).unwrap().len(), 3);
        assert_eq!(candidates_of("wide ? WideCard : WideCard", script).unwrap(), ["WideCard"]);
        assert_eq!(candidates_of("ClubCard", "").unwrap(), ["ClubCard"]);
        assert!(["OTHER[kind]", "NONE[kind]", "card", "cardOf(kind)"].iter().all(|text| candidates_of(text, script).is_none()));
    }
}
