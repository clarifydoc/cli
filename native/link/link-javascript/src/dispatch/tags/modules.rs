//! What a file imports by name from a module of the project, and the walk through what a module hands on of others.

use crate::dispatch::tags::scripts::Scripts;
use crate::prop_values::at_key;
use js_regex::js_regex;
use link_api::{NotAnswered, Run, Text};
use model::{says, ExportInfoKind, FileAnalysis, FileId, ImportInfo, Str};

/// How many modules a name is followed through that others hand on. That also ends a circle of them.
const MAX_MODULES: u32 = 4;

/// A name of another module.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Imported {
    /// The module as the import writes it.
    pub source: Str,
    /// The name inside the module.
    pub name: Text,
}

/// What the first import that `counts` binds a name to. An import of a default, of a whole module or of a type binds none, and
/// neither does one that only runs the module.
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#importOfName@5cab5e27544f
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#bindingsWhere@122c2475f251
pub fn import_of(run: &Run, file: FileId, name: Text, counts: impl Fn(&ImportInfo) -> Result<bool, NotAnswered>) -> Result<Option<Imported>, NotAnswered> {
    let model = run.model();
    for import in run.imports_of(file) {
        let is_named = !import.is_type && import.executes(model).is_none() && !import.is_default && !import.is_namespace;
        if is_named && run.specifiers(import).has(name) && counts(import)? {
            let own = at_key(run, import.aliases(model), name).map(|own| Text::from(*own));
            return Ok(Some(Imported { source: import.source, name: own.unwrap_or(name) }));
        }
    }
    Ok(None)
}

/// The file of the first import that lists a name, whatever the name is inside of it.
pub fn module_of(scripts: &Scripts, file: FileId, name: Text) -> Result<Option<FileId>, NotAnswered> {
    let run = scripts.cx.run;
    let import = run.imports_of(file).iter().find(|import| run.specifiers(import).has(name));
    match import.and_then(|import| model::said(Some(import.source))) {
        Some(source) => scripts.module(run.text(source), file),
        None => Ok(None),
    }
}

/// The file that declares a class: the one that names it, or else that of its import.
pub fn module_of_type(scripts: &Scripts, file: &FileAnalysis, name: Text) -> Result<Option<FileId>, NotAnswered> {
    let run = scripts.cx.run;
    if file.classes.of(run.model()).iter().any(|class| run.class_name(class) == name) {
        return Ok(Some(file.file_path));
    }
    module_of(scripts, file.file_path, name)
}

/// Whether an import names a module of the project: it is written as a path or by an alias of the sources, or the alias is already
/// replaced and the source is the path of a file.
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#isResolvedProjectImport@c94c17dc06d6
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#importedBindings@b779dbbf0c31
pub fn is_of_the_project(scripts: &Scripts, import: &ImportInfo) -> Result<bool, NotAnswered> {
    let source = scripts.cx.run.text(import.source);
    if js_regex!(r"^(?:\.{1,2}(?:\/|$)|\/|@\/|~\/?|#)").test(source) {
        return Ok(true);
    }
    Ok(import.rewritten.is_some() && scripts.cx.paths()?.get(source).is_some())
}

/// What `find` finds under a name in the module of an import, or else in the first module that this one hands the name on from: by
/// the name (`export { a as b } from`), and only without such a line by everything (`export *`).
pub fn behind_exports<T>(
    scripts: &Scripts,
    (source, from): (Str, FileId),
    name: Text,
    find: &dyn Fn(FileId, Text) -> Option<T>,
) -> Result<Option<T>, NotAnswered> {
    through_exports(scripts, (source, from), name, 0, find)
}

fn through_exports<T>(
    scripts: &Scripts,
    (source, from): (Str, FileId),
    name: Text,
    hop: u32,
    find: &dyn Fn(FileId, Text) -> Option<T>,
) -> Result<Option<T>, NotAnswered> {
    let run = scripts.cx.run;
    let Some(module) = scripts.module(run.text(source), from)?.filter(|_| hop < MAX_MODULES) else { return Ok(None) };
    if let Some(found) = find(module, name) {
        return Ok(Some(found));
    }
    let handed_on = || run.analysis(module).exports.of(run.model()).iter().filter(|export| export.kind == ExportInfoKind::ReExport && says(export.source));
    let is_named = |export: &&model::ExportInfo| export.name == name;
    let by_name = handed_on().any(|export| is_named(&export));
    for export in handed_on().filter(|export| if by_name { is_named(export) } else { run.text(export.name) == "*" }) {
        let inner = model::said(export.source_name).filter(|_| is_named(&export)).map_or(name, Text::from);
        let source = export.source.expect("one that names no module hands nothing on");
        if let Some(found) = through_exports(scripts, (source, module), inner, hop + 1, find)? {
            return Ok(Some(found));
        }
    }
    Ok(None)
}
