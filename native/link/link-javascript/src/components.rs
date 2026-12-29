//! The components that a file uses without an import of them: those that the project registers for the whole app, and those
//! that Nuxt finds by their place.

use crate::dispatch::namespace_tags::{Tag, TagSources};
use js_regex::js_regex;
use link_api::{NotAnswered, NumberMap, ResolveTarget, Run, Text};
use model::{FileAnalysis, FileId, Str};

/// The files among which components are looked for: those of the run, or those that a dispatch resolver sees. The TypeScript is
/// handed a list of analyses, and which file an import names depends on that list.
pub trait Among<'m> {
    fn run(&self) -> &Run<'m>;
    /// In the order of the analyses.
    fn files(&self) -> impl Iterator<Item = &'m FileAnalysis>;
    fn resolve_target(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered>;
    /// The components of a file in their order.
    fn components<'t>(&'t self, user: &'m FileAnalysis) -> impl DoubleEndedIterator<Item = Tag<'t, 'm>>
    where
        'm: 't;
}

/// All files of the run, with their components as they state them.
pub struct WholeRun<'q, 'm> {
    run: &'q Run<'m>,
    resolve: ResolveTarget<'q>,
    sources: TagSources,
}

impl<'q, 'm> WholeRun<'q, 'm> {
    pub fn new(run: &'q Run<'m>, resolve: ResolveTarget<'q>) -> Self {
        WholeRun { run, resolve, sources: TagSources::default() }
    }
}

impl<'m> Among<'m> for WholeRun<'_, 'm> {
    fn run(&self) -> &Run<'m> {
        self.run
    }

    fn files(&self) -> impl Iterator<Item = &'m FileAnalysis> {
        self.run.files().iter()
    }

    fn resolve_target(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
        (self.resolve)(source, from)
    }

    fn components<'t>(&'t self, user: &'m FileAnalysis) -> impl DoubleEndedIterator<Item = Tag<'t, 'm>>
    where
        'm: 't,
    {
        self.sources.components(self.run, user)
    }
}

/// The one file of a component by its tag (see [`tag_key`]). A tag that two files claim has none.
#[derive(Default)]
pub struct ByTag(NumberMap<Text, Option<FileId>>);

impl ByTag {
    pub fn claim(&mut self, tag: Text, file: FileId) {
        self.0.entry(tag).and_modify(|known| *known = known.filter(|known| *known == file)).or_insert(Some(file));
    }

    pub fn file(&self, tag: Text) -> Option<FileId> {
        self.0.get(&tag).copied().flatten()
    }
}

/// A tag as it is compared: `ClubCard` is `club-card`.
// port: src/extractors/plugins/javascript/dispatch.ts#tagKey@869798e4d9a3
pub fn tag_key(name: &str) -> String {
    if name.is_ascii() {
        return ascii_tag_key(name).map(char::from).collect();
    }
    name.to_lowercase().replace('-', "")
}

fn ascii_tag_key(name: &str) -> impl Iterator<Item = u8> + '_ {
    name.bytes().filter(|letter| *letter != b'-').map(|letter| letter.to_ascii_lowercase())
}

/// Whether a name has this [`tag_key`], without a new text for a name of ASCII letters.
pub fn has_tag_key(name: &str, key: &str) -> bool {
    if name.is_ascii() {
        return ascii_tag_key(name).eq(key.bytes());
    }
    tag_key(name) == key
}

/// The components that are registered for the whole app (`app.component("ClubCard", ClubCard)`). A name that two registrations
/// give to different files is left out.
// port: src/extractors/plugins/javascript/dispatch.ts#globalComponentFiles@9d2c5d9a04ee
pub fn global_component_files<'m>(among: &impl Among<'m>) -> Result<ByTag, NotAnswered> {
    let (run, model) = (among.run(), among.run().model());
    let mut components = ByTag::default();
    for analysis in among.files() {
        for Tag { info: component, source } in among.components(analysis) {
            let Some(source) = source.filter(|_| component.global.is_some()) else { continue };
            let Some(file) = among.resolve_target(source, analysis.file_path)? else { continue };
            // `Vue.component(card.name, card)`: the tag is the name that the component gives itself, and one without a name is no tag.
            let own = if component.registered_by_name.is_some() { run.analysis(file).component_name(model) } else { Some(component.name) };
            if let Some(own) = own.filter(|own| *own != Str::EMPTY) {
                components.claim(run.texts.keep(&tag_key(run.text(own))), file);
            }
        }
    }
    Ok(components)
}

/// Whether the file configures a project of Nuxt (`NUXT_CONFIG`).
pub(crate) fn is_nuxt_config(path: &str) -> bool {
    js_regex!(r"(?:^|\/)nuxt\.config\.[cm]?[jt]s$").test(path)
}

/// The components that a Nuxt project uses without an import line, by the sub-project: each `.vue` file in a directory `components`,
/// by its name and by that with its folders before it. `components/club/ClubCard.vue` is `ClubCard` alone, for Nuxt leaves out what the
/// folders have said. A name that two files claim is left out.
// port: src/extractors/plugins/javascript/dispatch.ts#autoImportedComponents@814c8f2b99be
pub fn auto_imported_components<'m>(among: &impl Among<'m>) -> NumberMap<Text, ByTag> {
    let run = among.run();
    let mut projects: NumberMap<Text, ByTag> = NumberMap::default();
    for analysis in among.files() {
        if is_nuxt_config(run.path(analysis.file_path)) {
            projects.entry(project_of(analysis.project_id)).or_default();
        }
    }
    for analysis in among.files() {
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

/// The components that a file has without an import: what the app registers comes before what Nuxt finds.
#[derive(Default)]
pub struct AppWide {
    globals: ByTag,
    auto_imported: NumberMap<Text, ByTag>,
}

impl AppWide {
    pub fn among<'m>(among: &impl Among<'m>) -> Result<Self, NotAnswered> {
        Ok(AppWide { globals: global_component_files(among)?, auto_imported: auto_imported_components(among) })
    }

    /// The file of a tag in the project of the user.
    pub fn file(&self, run: &Run, user: &FileAnalysis, tag: &str) -> Option<FileId> {
        let tag = run.texts.find(&tag_key(tag))?;
        self.globals.file(tag).or_else(|| self.auto_imported.get(&project_of(user.project_id))?.file(tag))
    }

    /// What the tags of a file stand for by their name.
    pub fn tags_of<'t, 'm: 't, A: Among<'m>>(&'t self, among: &'t A, user: &'m FileAnalysis) -> TagsOf<'t, 'm, A> {
        // The last import of a tag counts.
        let used = among.components(user).rev().filter(|tag| tag.info.global.is_none());
        let imported = used.filter_map(|tag| Some((tag_key(among.run().text(tag.info.name)), tag.source?))).collect();
        TagsOf { app_wide: self, among, user, imported }
    }
}

/// The tags of one file by their name.
pub struct TagsOf<'t, 'm, A> {
    app_wide: &'t AppWide,
    among: &'t A,
    user: &'m FileAnalysis,
    imported: Vec<(String, &'t str)>,
}

impl<'t, 'm: 't, A: Among<'m>> TagsOf<'t, 'm, A> {
    /// What names the file of a tag: its import, before what the app registers and what Nuxt finds. Of those it is the path of the
    /// file, which the TypeScript reads like the source of an import.
    pub fn source(&self, tag: &str) -> Option<&'t str> {
        let key = tag_key(tag);
        let imported = self.imported.iter().find(|(name, _)| *name == key).map(|(_, source)| *source);
        imported.or_else(|| self.app_wide.file(self.among.run(), self.user, tag).map(|file| self.among.run().path(file)))
    }

    /// The file of a tag. None for a component of a package.
    pub fn child(&self, tag: &str) -> Result<Option<FileId>, NotAnswered> {
        self.source(tag).map_or(Ok(None), |source| self.among.resolve_target(source, self.user.file_path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_and_its_tag_have_one_key() {
        // The last letter of a Greek word has a lower case of its own.
        for (name, key) in [("ClubCard", "clubcard"), ("club-card", "clubcard"), ("-", ""), ("", ""), ("ΣΑΣ-Club", "σαςclub"), ("Fußball-Card", "fußballcard")]
        {
            assert_eq!(tag_key(name), key);
            assert!(has_tag_key(name, key), "{name}");
            assert!(!has_tag_key(name, "club"), "{name}");
        }
    }
}
