//! Where the component of a tag is imported from, when the import of the file names a module that only hands it on.

use crate::dispatch::modules::imports_of_name;
use js_regex::js_regex;
use link_api::{NotAnswered, NumberMap, Run, Text};
use link_shared::dispatch::DispatchCx;
use link_shared::posix::{dirname, relative};
use model::{ExportInfo, ExportInfoKind, FileAnalysis, FileId, Str, SubComponentInfo, SubComponentInfoNamespaceMember};
use std::rc::Rc;

/// How many modules an export is followed through.
const MAX_HOPS: u32 = 4;

/// A component as the dispatch resolvers read it.
#[derive(Clone, Copy)]
pub struct Tag<'t, 'm> {
    pub info: &'m SubComponentInfo,
    /// What names its file: the import, or [`TagSources`] instead of it. Whoever reads `import_source` of the record misses
    /// those. None where the file states nothing or an empty text.
    pub source: Option<&'t str>,
}

/// The components whose file another name than their import states (`withNamespaceTags`): a member of a namespace
/// (`<UI.ConfirmDialog />` after `import * as UI from "./ui"`), and one that a barrel hands on (`import { ConfirmDialog } from
/// "./ui"`). The file is found through the exports of the module, never by the name of the member alone; a member that no
/// export leads to stays without one.
///
/// Every resolver of the scripts sees the components with these. The files that they see decide what an import names, so there
/// is one value for each list of files.
#[derive(Default)]
pub struct TagSources(NumberMap<(FileId, u32), Box<str>>);

impl TagSources {
    // port: src/extractors/plugins/javascript/namespace-tags.ts#withNamespaceTags@bd5b1925f94f
    pub fn of(cx: &DispatchCx) -> Result<Rc<TagSources>, NotAnswered> {
        cx.seen.once(|| Self::among(cx))
    }

    /// The components of a file in their order.
    pub fn components<'t, 'm: 't>(&'t self, run: &'t Run<'m>, user: &'m FileAnalysis) -> impl DoubleEndedIterator<Item = Tag<'t, 'm>> + 't {
        let file = user.file_path;
        user.sub_components.of(run.model()).iter().enumerate().map(move |(number, info)| {
            let own = info.import_source.map(|source| run.text(source)).filter(|source| !source.is_empty());
            Tag { info, source: self.0.get(&(file, number as u32)).map(AsRef::as_ref).or(own) }
        })
    }

    // port: src/extractors/plugins/javascript/namespace-tags.ts#resolveViews@8adc8ac39282
    fn among(cx: &DispatchCx) -> Result<TagSources, NotAnswered> {
        let (run, model) = (cx.run, cx.run.model());
        let has_barrel = cx.files().any(|file| file.exports.of(model).iter().any(|export| handed_on(export).is_some()));
        let mut sources = TagSources::default();
        for user in cx.files() {
            let from = user.file_path;
            for (number, component) in user.sub_components.of(model).iter().enumerate() {
                let source = component.import_source.filter(|source| *source != Str::EMPTY);
                let found = match (source, component.namespace_member) {
                    // A plain import: where it names a barrel, the file to which the exports lead for the name that is asked for.
                    (Some(source), None) if has_barrel => {
                        let Some(name) = imported_name(run, user, component.name, source) else { continue };
                        let Some(module) = cx.resolve_target(run.text(source), from)?.filter(|module| *module != from) else { continue };
                        member_file(cx, module, name, 0)?.filter(|file| *file != module)
                    }
                    (None, Some(member)) => namespaced_file(cx, from, member.of(model))?,
                    _ => continue,
                };
                if let Some(file) = found.filter(|file| *file != from) {
                    sources.0.insert((from, number as u32), specifier_for(run.path(from), run.path(file)).into());
                }
            }
        }
        Ok(sources)
    }
}

/// The module that a re-export takes from.
fn handed_on(export: &ExportInfo) -> Option<Str> {
    export.source.filter(|source| export.kind == ExportInfoKind::ReExport && *source != Str::EMPTY)
}

/// The first re-export of the module under the name, with the module that it takes from.
fn handed_on_as<'m>(cx: &DispatchCx<'_, 'm>, module: FileId, name: Text) -> Option<(&'m ExportInfo, Str)> {
    let exports = cx.run.analysis(module).exports.of(cx.run.model());
    exports.iter().filter(|export| Text::from(export.name) == name).find_map(|export| Some((export, handed_on(export)?)))
}

/// What `follow` finds through the `export *` of a module: only where they all lead to one file.
// port: src/extractors/plugins/javascript/namespace-tags.ts#uniqueStarHit@8151477380cc
fn unique_star_hit(cx: &DispatchCx, module: FileId, follow: impl Fn(FileId) -> Result<Option<FileId>, NotAnswered>) -> Result<Option<FileId>, NotAnswered> {
    let mut found: Option<FileId> = None;
    let mut is_unique = true;
    for export in cx.run.analysis(module).exports.of(cx.run.model()) {
        let Some(source) = handed_on(export).filter(|_| cx.run.text(export.name) == "*") else { continue };
        let Some(next) = target(cx, source, module)? else { continue };
        if let Some(hit) = follow(next)? {
            is_unique &= found.is_none_or(|known| known == hit);
            found = Some(hit);
        }
    }
    Ok(found.filter(|_| is_unique))
}

/// The file that an import or a re-export of a file names.
// port: src/extractors/plugins/javascript/namespace-tags.ts#target@56c634bb8561
fn target(cx: &DispatchCx, source: Str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
    cx.resolve_target(cx.run.text(source), from)
}

/// The file that the export of a module is declared in.
// port: src/extractors/plugins/javascript/namespace-tags.ts#memberFile@99dacefc2361
fn member_file(cx: &DispatchCx, module: FileId, member: Text, hop: u32) -> Result<Option<FileId>, NotAnswered> {
    if hop > MAX_HOPS {
        return Ok(None);
    }
    let (run, model) = (cx.run, cx.run.model());
    let is_own = |export: &ExportInfo| Text::from(export.name) == member && handed_on(export).is_none();
    if run.analysis(module).exports.of(model).iter().any(is_own) {
        return Ok(Some(module));
    }
    if let Some((export, source)) = handed_on_as(cx, module, member) {
        let Some(next) = target(cx, source, module)? else { return Ok(None) };
        let hit = member_file(cx, next, export.source_name.map_or(member, Text::from), hop + 1)?;
        if hit.is_some() || export.source_name.is_none_or(|name| run.text(name) != "default") {
            return Ok(hit);
        }
        // `export { default as ConfirmDialog } from "./ConfirmDialog.vue"`: a component file that states no default is itself the
        // default. One that hands on a default of its own was followed above.
        let states_default = || run.analysis(next).exports.of(model).iter().any(|export| run.text(export.name) == "default");
        return Ok(Some(next).filter(|next| js_regex!(r"\.(?:vue|svelte)$").test(run.path(*next)) && !states_default()));
    }
    // `export *` hands on no default.
    if run.texts.get(member) == "default" {
        return Ok(None);
    }
    unique_star_hit(cx, module, |next| member_file(cx, next, member, hop + 1))
}

/// The file that a name of a module stands for as a whole: `export * as Forms from "./forms"`, through a re-export under
/// another name (`export { Forms } from "./kit"`) and through `export *`.
// port: src/extractors/plugins/javascript/namespace-tags.ts#moduleOf@2e5ef61abdc5
fn module_of(cx: &DispatchCx, module: FileId, name: Text, hop: u32) -> Result<Option<FileId>, NotAnswered> {
    if hop > MAX_HOPS {
        return Ok(None);
    }
    let Some((export, source)) = handed_on_as(cx, module, name) else {
        return unique_star_hit(cx, module, |next| module_of(cx, next, name, hop + 1));
    };
    let Some(next) = target(cx, source, module)? else { return Ok(None) };
    if export.source_name.is_some_and(|name| cx.run.text(name) == "*") {
        return Ok(Some(next));
    }
    module_of(cx, next, export.source_name.map_or(name, Text::from), hop + 1)
}

/// The file of a member of a namespace: from the module that the first part of the tag names, over each part between.
// port: src/extractors/plugins/javascript/namespace-tags.ts#namespacedFile@ea0f261253cd
fn namespaced_file(cx: &DispatchCx, from: FileId, tag: &SubComponentInfoNamespaceMember) -> Result<Option<FileId>, NotAnswered> {
    let run = cx.run;
    let Some(mut module) = target(cx, tag.source, from)? else { return Ok(None) };
    // A name that nothing of the run is called is no export of any module.
    let named = |name: &str| run.texts.find(name);
    let member = run.text(tag.member);
    let (between, last) = member.rsplit_once('.').map_or((None, member), |(between, last)| (Some(between), last));
    let through = tag.through.map(|name| run.text(name)).filter(|name| !name.is_empty());
    for name in through.into_iter().chain(between.into_iter().flat_map(|between| between.split('.'))) {
        let Some(name) = named(name) else { return Ok(None) };
        let Some(next) = module_of(cx, module, name, 0)? else { return Ok(None) };
        module = next;
    }
    named(last).map_or(Ok(None), |last| member_file(cx, module, last, 0))
}

/// A file as an import of another one names it, without the ending of a script.
// port: src/extractors/plugins/javascript/namespace-tags.ts#specifierFor@b8c34af1458f
fn specifier_for(from: &str, file: &str) -> String {
    let path = relative(dirname(from), file);
    let path = &path[..js_regex!(r"\.(?:[mc]?[jt]sx?)$").exec(path.as_str(), 0).map_or(path.len(), |ending| ending.start())];
    if path.starts_with('.') {
        path.to_owned()
    } else {
        ["./", path].concat()
    }
}

/// The name that a component of the file has in the module of its import: `default` for the default import. None for one that
/// no static import of names binds.
// port: src/extractors/plugins/javascript/namespace-tags.ts#importedName@cb486ad6b91d
fn imported_name(run: &Run, user: &FileAnalysis, local: Str, source: Str) -> Option<Text> {
    let model = run.model();
    let binds = |import: &&model::ImportInfo| import.source == source && !import.is_namespace && import.dynamic(model).is_none() && !import.is_type;
    let import = imports_of_name(run, user.file_path, local.into()).find(binds)?;
    if let Some(asked) = import.aliases(model).and_then(|aliases| aliases.get(model, local)) {
        return Some((*asked).into());
    }
    // `import Foo, { Bar }`: the default is the first name.
    let is_default = import.is_default && run.specifiers(import).first() == Some(local.into());
    Some(if is_default { run.texts.keep("default") } else { local.into() })
}
