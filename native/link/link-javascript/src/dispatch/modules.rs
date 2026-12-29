//! What a name of a file is imported as, and what a module exports under a name. Which imports count differs from resolver to
//! resolver, so each caller says it: of a type, of a default, of a whole module, or one that only runs the module.

use link_api::{Run, Text};
use model::{says, ExportInfo, FileId, ImportInfo};

/// The imports of a file that list a name, of whatever form.
pub fn imports_of_name<'r, 'm>(run: &'r Run<'m>, file: FileId, name: Text) -> impl Iterator<Item = &'m ImportInfo> + use<'r, 'm> {
    run.imports_of(file).iter().filter(move |import| run.specifiers(import).has(name))
}

/// The first import that lists a name, a type too, with the name inside the module.
pub fn first_import<'m>(run: &Run<'m>, file: FileId, name: Text) -> Option<(&'m ImportInfo, Text)> {
    imports_of_name(run, file, name).next().map(|import| (import, own_name(run, import, name)))
}

/// The first import that brings a name as a value.
pub fn value_import<'m>(run: &Run<'m>, file: FileId, name: Text) -> Option<&'m ImportInfo> {
    imports_of_name(run, file, name).find(|import| !import.is_type)
}

/// What a name that an import lists is called inside the module: `Club` for `import { Club as Team }`. The name of a default import
/// stays as the file writes it.
pub fn own_name(run: &Run, import: &ImportInfo, name: Text) -> Text {
    run.at_key(import.aliases(run.model()), name).map_or(name, |own| Text::from(*own))
}

/// Under which name the module exports what an import binds to a name: `default` for a default import.
pub fn exported_name(run: &Run, import: &ImportInfo, name: Text) -> Text {
    match run.at_key(import.aliases(run.model()), name) {
        Some(own) => Text::from(*own),
        None if import.is_default => run.texts.keep("default"),
        None => name,
    }
}

/// The name inside a file of what it exports: `export default createStore` is `createStore`.
// port: src/extractors/plugins/javascript/vuex-factories.ts#localName@680e77ee1651
// port: src/extractors/plugins/javascript/vuex.ts#localName@5c8751fb9a16
pub fn local_name(run: &Run, file: FileId, exported: Text) -> Text {
    own_export(run, file, exported).and_then(|export| export.source_name).map_or(exported, Text::from)
}

/// The export of a name that the file declares itself, and does not hand on from another one.
pub fn own_export<'m>(run: &Run<'m>, file: FileId, name: Text) -> Option<&'m ExportInfo> {
    run.analysis(file).exports.of(run.model()).iter().find(|export| export.name == name && !says(export.source))
}
