//! Which names one import binds (`src/core/import-scope.ts`).

use crate::Cx;
use link_api::{Run, Text};
use model::{said, ExportInfoKind, FileId, ImportInfo};

/// Whether the import binds every exported name and spells none (`from m import *`).
// port: src/core/import-scope.ts#isWildcardImport@67f86aa6b0a0
pub(crate) fn is_wildcard_import(run: &Run, import: &ImportInfo) -> bool {
    import.is_namespace && run.specifiers(import).is_empty()
}

/// Whether the import takes everything there is, whatever it lists beside that.
pub(crate) fn takes_all(run: &Run, import: &ImportInfo) -> bool {
    import.is_namespace || run.texts.find("*").is_some_and(|all| run.specifiers(import).has(all))
}

/// Whether a function's own import lists the name only as what it renames, and another import of the file binds that name.
pub(crate) fn hidden_by_another(run: &Run, of_file: &[ImportInfo], import: &ImportInfo, name: Text) -> bool {
    let bound_beside = || of_file.iter().any(|other| run.binds_listed(other, name));
    import.scope(run.model()).is_some() && run.lists_original(import, name) && bound_beside()
}

impl Cx<'_, '_> {
    /// Whether the import binds the name in its file.
    // port: src/core/import-scope.ts#binds@7147979ac3d2
    pub(crate) fn binds(self, import: &ImportInfo, name: Text) -> bool {
        self.run.specifiers(import).has(name) || self.own_value(import.aliases(self.run.model()), name).is_some()
    }

    /// Whether the import spells the name, in its list or as what it gives another name to.
    pub(crate) fn names(self, import: &ImportInfo, name: Text) -> bool {
        self.run.specifiers(import).has(name) || self.run.renames_to(import, name)
    }

    /// The name that a file gives what it exports as its default.
    pub(crate) fn default_export_name(self, file: FileId) -> Option<Text> {
        let exports = self.run.analysis(file).exports.of(self.run.model());
        exports.iter().find(|export| export.kind == ExportInfoKind::Default).and_then(|export| said(export.source_name)).map(Text::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn an_import_binds_what_it_lists_and_its_aliases() {
        let imports = r#""imports":[{"source":"kit","isNamespace":true},{"source":"model","specifiers":["Club","Match"],"aliases":{"Side":"Club"}},{"source":"cup","isNamespace":true,"specifiers":["cup"]}]"#;
        with_run(Given { language: "python", files: &[("club.py", imports)], ..Given::default() }, |cx| {
            let [all, model, named] = cx.run.imports_of(cx.file_of("club.py")) else { panic!("three imports") };
            assert_eq!([all, model, named].map(|import| is_wildcard_import(cx.run, import)), [true, false, false]);
            let names = ["Club", "Match", "Side", "Kit"].map(|name| cx.name(name));
            assert_eq!(names.map(|name| cx.binds(model, name)), [true, true, true, false]);
            assert_eq!(names.map(|name| cx.run.lists_original(model, name)), [true, false, false, false]);
            assert_eq!(names.map(|name| cx.run.binds_listed(model, name)), [false, true, false, false]);
            assert!(!cx.run.lists_original(named, cx.name("cup")));
        });
    }
}
