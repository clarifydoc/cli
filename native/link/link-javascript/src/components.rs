//! The components that a file uses without an import of them: those that the project registers for the whole app, and those
//! that Nuxt finds by their place.

use js_regex::js_regex;
use link_api::{NotAnswered, NumberMap, ResolveTarget, Run, Text};
use model::{FileId, Str};

/// The one file of a component by its tag (see [`tag_key`]). A tag that two files claim has none.
#[derive(Default)]
pub struct ByTag(NumberMap<Text, Option<FileId>>);

impl ByTag {
    fn claim(&mut self, tag: Text, file: FileId) {
        self.0.entry(tag).and_modify(|known| *known = known.filter(|known| *known == file)).or_insert(Some(file));
    }

    pub fn file(&self, tag: Text) -> Option<FileId> {
        self.0.get(&tag).copied().flatten()
    }
}

/// A tag as it is compared: `ClubCard` is `club-card`.
// port: src/extractors/plugins/javascript/dispatch.ts#tagKey@869798e4d9a3
pub fn tag_key(name: &str) -> String {
    name.to_lowercase().replace('-', "")
}

/// The components that are registered for the whole app (`app.component("ClubCard", ClubCard)`). A name that two registrations
/// give to different files is left out.
// port: src/extractors/plugins/javascript/dispatch.ts#globalComponentFiles@9d2c5d9a04ee
pub fn global_component_files(run: &Run, resolve: ResolveTarget) -> Result<ByTag, NotAnswered> {
    let model = run.model();
    let mut components = ByTag::default();
    for analysis in run.files() {
        for component in analysis.sub_components.of(model) {
            let Some(source) = component.import_source.filter(|source| component.global.is_some() && *source != Str::EMPTY) else { continue };
            let Some(file) = resolve(run.text(source), analysis.file_path)? else { continue };
            // `Vue.component(card.name, card)`: the tag is the name that the component gives itself, and one without a name is no tag.
            let own = if component.registered_by_name.is_some() { run.analysis(file).component_name(model) } else { Some(component.name) };
            if let Some(own) = own.filter(|own| *own != Str::EMPTY) {
                components.claim(run.texts.keep(&tag_key(run.text(own))), file);
            }
        }
    }
    Ok(components)
}

/// The components that a Nuxt project uses without an import line, by the sub-project: each `.vue` file in a directory `components`,
/// by its name and by that with its folders before it. `components/club/ClubCard.vue` is `ClubCard` alone, for Nuxt leaves out what the
/// folders have said. A name that two files claim is left out.
// port: src/extractors/plugins/javascript/dispatch.ts#autoImportedComponents@814c8f2b99be
pub fn auto_imported_components(run: &Run) -> NumberMap<Text, ByTag> {
    let mut projects: NumberMap<Text, ByTag> = NumberMap::default();
    for analysis in run.files() {
        if js_regex!(r"(?:^|\/)nuxt\.config\.[cm]?[jt]s$").test(run.path(analysis.file_path)) {
            projects.entry(project_of(analysis.project_id)).or_default();
        }
    }
    for analysis in run.files() {
        let project = project_of(analysis.project_id);
        if !projects.contains_key(&project) {
            continue;
        }
        let Some(found) = js_regex!(r"(?:^|\/)components\/(.+)\.vue$").exec(run.path(analysis.file_path), 0) else { continue };
        let mut folders: Vec<&str> = found.get(1).unwrap_or_default().split('/').collect();
        let name = folders.pop().unwrap_or_default();
        let own = tag_key(if name == "index" { folders.last().copied().unwrap_or(name) } else { name });
        let before = tag_key(&folders.concat());
        let components = projects.entry(project).or_default();
        if !own.starts_with(&before) {
            components.claim(run.texts.keep(&[before.as_str(), &own].concat()), analysis.file_path);
        }
        components.claim(run.texts.keep(&own), analysis.file_path);
    }
    projects
}

/// The sub-project of a file as [`auto_imported_components`] has it. A file outside of all of them has the empty one.
pub fn project_of(project: Str) -> Text {
    project.into()
}
