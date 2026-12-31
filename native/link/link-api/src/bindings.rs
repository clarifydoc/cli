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

    /// Whether the names that the import lists are all others than this one, though it may give it another name or its path ends
    /// in it (`import { Club as Side }`, `using Side = League.Club;`, `import { lap } from "./Club"`): the name as the file
    /// writes it is not what this import brings. An import of everything, or of a module under its own name, says nothing here,
    /// unless it states that it brings no other name.
    // port: src/core/import-scope.ts#bindsOtherNames@1ea451cd39d8
    pub fn binds_other_names(&self, import: &ImportInfo, name: Text) -> bool {
        let whole = import.is_namespace && import.names_only.is_none();
        let names_only = !self.specifiers(import).is_empty() && !whole && import.glob(self.model()).is_none();
        names_only && !self.is_alias(import, name) && !self.binds_listed(import, name)
    }

    /// Whether the import gives another name to what is called so where it is declared.
    pub fn renames_to(&self, import: &ImportInfo, name: Text) -> bool {
        let aliases = import.aliases(self.model()).unwrap_or_default();
        aliases.rows(self.model()).iter().any(|alias| Text::from(alias.value) == name)
    }

    fn is_alias(&self, import: &ImportInfo, name: Text) -> bool {
        self.at_key(import.aliases(self.model()), name).is_some()
    }
}
