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

/// [`Cx::lists_original`] for who has no tables.
pub(super) fn lists_original(run: &Run, import: &ImportInfo, name: Text) -> bool {
    let is_key = || run.texts.in_model(name).is_some_and(|name| import.aliases(run.model()).unwrap_or_default().get(run.model(), name).is_some());
    run.specifiers(import).has(name) && renames_to(run, import, name) && !is_key()
}

fn renames_to(run: &Run, import: &ImportInfo, name: Text) -> bool {
    let aliases = import.aliases(run.model()).unwrap_or_default();
    aliases.rows(run.model()).iter().any(|alias| Text::from(alias.value) == name)
}

impl Cx<'_, '_> {
    /// Whether the import binds the name in its file.
    // port: src/core/import-scope.ts#binds@7147979ac3d2
    pub(crate) fn binds(self, import: &ImportInfo, name: Text) -> bool {
        self.run.specifiers(import).has(name) || self.own_value(import.aliases(self.run.model()), name).is_some()
    }

    /// Whether the import lists the name only as what it renames (`from model import Club as Side`): it binds the alias.
    // port: src/core/import-scope.ts#listsOriginal@17f009fe6ac9
    pub(crate) fn lists_original(self, import: &ImportInfo, name: Text) -> bool {
        lists_original(self.run, import, name)
    }

    /// Whether the import gives another name to what is called so where it is declared.
    pub(crate) fn renames_to(self, import: &ImportInfo, name: Text) -> bool {
        renames_to(self.run, import, name)
    }

    /// Whether the import spells the name, in its list or as what it gives another name to.
    pub(crate) fn names(self, import: &ImportInfo, name: Text) -> bool {
        self.run.specifiers(import).has(name) || self.renames_to(import, name)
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
            assert_eq!(names.map(|name| cx.lists_original(model, name)), [true, false, false, false]);
            assert!(!cx.lists_original(named, cx.name("cup")));
        });
    }
}
