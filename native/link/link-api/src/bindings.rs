use crate::{Run, Text};
use model::ImportInfo;

impl Run<'_> {
    /// Whether the import lists the name only as what it renames (`from model import Club as Side`): it binds the alias.
    // port: src/core/import-scope.ts#listsOriginal@17f009fe6ac9
    pub fn lists_original(&self, import: &ImportInfo, name: Text) -> bool {
        self.specifiers(import).has(name) && self.renames_to(import, name) && !self.is_alias(import, name)
    }

    /// Whether the import lists the name and binds it as listed: [`Run::lists_original`] is not so.
    pub fn binds_listed(&self, import: &ImportInfo, name: Text) -> bool {
        self.specifiers(import).has(name) && (!self.renames_to(import, name) || self.is_alias(import, name))
    }

    /// Whether the import gives another name to what is called so where it is declared.
    pub fn renames_to(&self, import: &ImportInfo, name: Text) -> bool {
        let aliases = import.aliases(self.model()).unwrap_or_default();
        aliases.rows(self.model()).iter().any(|alias| Text::from(alias.value) == name)
    }

    fn is_alias(&self, import: &ImportInfo, name: Text) -> bool {
        self.texts.in_model(name).is_some_and(|name| import.aliases(self.model()).unwrap_or_default().get(self.model(), name).is_some())
    }
}
