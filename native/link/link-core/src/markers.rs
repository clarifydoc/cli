//! What a plugin derived about a class or a property (`src/core/markers.ts`).

use js_regex::js_regex;
use link_api::Run;
use model::{ClassInfo, List, Model, PropertyInfo, Str};

/// A record that can carry markers. One that was written before they had their own list has them among its decorators.
pub(crate) trait Marked {
    fn markers(&self, model: &Model) -> Option<List<Str>>;
    fn decorators(&self) -> Option<List<Str>>;
}

impl Marked for ClassInfo {
    fn markers(&self, _: &Model) -> Option<List<Str>> {
        self.markers
    }
    fn decorators(&self) -> Option<List<Str>> {
        Some(self.decorators)
    }
}

impl Marked for PropertyInfo {
    fn markers(&self, model: &Model) -> Option<List<Str>> {
        PropertyInfo::markers(self, model)
    }
    fn decorators(&self) -> Option<List<Str>> {
        self.decorators
    }
}

/// Whether the item carries the marker. Among its decorators only a text in the form of a marker is one.
// port: src/core/markers.ts#hasMarker@157b27824468
pub(crate) fn has_marker(run: &Run, item: &impl Marked, name: &str) -> bool {
    let model = run.model();
    let holds = |list: List<Str>| list.of(model).iter().any(|own| run.text(*own) == name);
    match item.markers(model) {
        Some(markers) => holds(markers),
        None => item.decorators().is_some_and(holds) && js_regex!(r"^[a-z][a-z0-9-]*(?::\S*)?$").test(name),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_marker_is_in_its_list_or_among_old_decorators() {
        let files = r#"[{"filePath":"kit.ts","language":"typescript","classes":[{"name":"Kit","markers":["entity"],"decorators":["private"],
            "properties":[{"name":"size","markers":["factory"]},{"name":"color","decorators":["embedded"]},{"name":"bare"}]},{"name":"Club","decorators":["private","Entity","table:clubs"]}]}]"#;
        with_facts(files, NO_FACTS, |run| {
            let [kit, club] = run.files()[0].classes.of(run.model()) else { panic!("two classes") };
            assert!(has_marker(run, kit, "entity") && !has_marker(run, kit, "private"));
            assert!(has_marker(run, club, "private") && has_marker(run, club, "table:clubs") && !has_marker(run, club, "Entity"));
            let [size, color, bare] = kit.properties.of(run.model()) else { panic!("three properties") };
            assert!(has_marker(run, size, "factory") && has_marker(run, color, "embedded") && !has_marker(run, bare, "embedded"));
        });
    }
}
