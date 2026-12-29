//! What a name of a module stands for in the module that it is imported from.

use crate::prop_values::at_key;
use link_api::{NotAnswered, Text};
use link_shared::dispatch::DispatchCx;
use model::{says, FileId, FunctionInfo};

/// How many files a function is looked for in: the one that names it, and those that its imports lead to.
const MAX_FILES: u32 = 3;

/// The file that a name is imported from, and the name that this file exports it under. None for a namespace, whose name stands for
/// all of the module.
// port: src/extractors/plugins/javascript/vuex-factories.ts#importedName@c6e0dc6346ff
pub fn imported_name(cx: &DispatchCx, file: FileId, name: Text) -> Result<Option<(FileId, Text)>, NotAnswered> {
    let run = cx.run;
    let binds = |import: &&model::ImportInfo| run.specifiers(import).has(name) && !import.is_type;
    let Some(import) = run.imports_of(file).iter().find(binds).filter(|import| !import.is_namespace) else { return Ok(None) };
    let exported = || match at_key(run, import.aliases(run.model()), name) {
        Some(alias) => Text::from(*alias),
        None if import.is_default => run.texts.keep("default"),
        None => name,
    };
    Ok(cx.resolve_target(run.text(import.source), file)?.map(|module| (module, exported())))
}

/// The name inside a file of what it exports: `export default createStore` is `createStore`.
// port: src/extractors/plugins/javascript/vuex-factories.ts#localName@680e77ee1651
// port: src/extractors/plugins/javascript/vuex.ts#localName@5c8751fb9a16
pub fn local_name(cx: &DispatchCx, file: FileId, exported: Text) -> Text {
    own_export(cx, file, exported).and_then(|export| export.source_name).map_or(exported, Text::from)
}

/// The export of a name that the file declares itself, and does not hand on from another one.
pub fn own_export<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, name: Text) -> Option<&'m model::ExportInfo> {
    cx.run.analysis(file).exports.of(cx.run.model()).iter().find(|export| export.name == name && !says(export.source))
}

/// The function of a file with this very name.
pub fn function_of<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, name: Text) -> Option<&'m FunctionInfo> {
    cx.run.analysis(file).functions.of(cx.run.model()).iter().find(|function| function.name == name)
}

/// The answer of `ask` for a name in its file, or else in the files that its imports lead to. `Some(None)` of it says that the name ends
/// in this file and stands for nothing.
pub fn follow_name<T>(cx: &DispatchCx, file: FileId, name: Text, ask: impl Fn(FileId, Text) -> Option<Option<T>>) -> Result<Option<(FileId, T)>, NotAnswered> {
    let (mut file, mut name) = (file, name);
    for _ in 0..MAX_FILES {
        if let Some(end) = ask(file, name) {
            return Ok(end.map(|found| (file, found)));
        }
        let Some((module, exported)) = imported_name(cx, file, name)? else { return Ok(None) };
        (file, name) = (module, local_name(cx, module, exported));
    }
    Ok(None)
}

/// The function of the project that a name of a file stands for: its own, or the one that it imports.
// port: src/extractors/plugins/javascript/vuex-factories.ts#functionNamed@c5a6bdb10103
pub fn function_named<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, name: Text) -> Result<Option<(FileId, &'m FunctionInfo)>, NotAnswered> {
    follow_name(cx, file, name, |file, name| function_of(cx, file, name).map(Some))
}
