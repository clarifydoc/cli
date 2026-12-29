//! What a name of a module stands for in the module that it is imported from.

use crate::dispatch::modules::{exported_name, local_name, value_import};
use link_api::{NotAnswered, Text};
use link_shared::dispatch::{self, DispatchCx};
use model::{FileId, FunctionInfo};

/// How many files a function is looked for in: the one that names it, and those that its imports lead to.
const MAX_FILES: u32 = 3;

/// The file that a name is imported from, and the name that this file exports it under. None for a namespace, whose name stands for
/// all of the module.
// port: src/extractors/plugins/javascript/vuex-factories.ts#importedName@c6e0dc6346ff
pub fn imported_name(cx: &DispatchCx, file: FileId, name: Text) -> Result<Option<(FileId, Text)>, NotAnswered> {
    let run = cx.run;
    let Some(import) = value_import(run, file, name).filter(|import| !import.is_namespace) else { return Ok(None) };
    Ok(cx.resolve_target(run.text(import.source), file)?.map(|module| (module, exported_name(run, import, name))))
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
        (file, name) = (module, local_name(cx.run, module, exported));
    }
    Ok(None)
}

/// The function of the project that a name of a file stands for: its own, or the one that it imports.
// port: src/extractors/plugins/javascript/vuex-factories.ts#functionNamed@c5a6bdb10103
pub fn function_named<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, name: Text) -> Result<Option<(FileId, &'m FunctionInfo)>, NotAnswered> {
    follow_name(cx, file, name, |file, name| dispatch::function_named(cx.run, cx.run.analysis(file), name).map(Some))
}
