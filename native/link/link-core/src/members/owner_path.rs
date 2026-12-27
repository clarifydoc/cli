//! Types that are written with the classes around them (`HomeTable.Entry`), and what else a written type says beside its
//! name.

use crate::tables::{OwnerPackage, TypeRef};
use crate::{Cx, Res};
use link_api::Text;
use model::{FileId, Language};

/// What `ownerHead` gives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OwnerHead {
    /// The type with the owner under the name that its package gives it.
    pub written: String,
    /// The package that the file takes the owner from, `None` where the file does not say it or says two.
    pub path: Option<OwnerPackage>,
}

/// What an owner path is read against (`OwnerPathEnv`): `buildMemberTypes` answers from the index it makes, the main loop
/// from the tables.
pub(crate) trait OwnerPathEnv {
    /// The file that the name of an owner means from the written place.
    fn file_of(&self, name: Text) -> Res<Option<FileId>>;
    fn files_named(&self, name: Text) -> Res<Vec<FileId>>;
    /// The class that a type means that a file writes.
    fn type_of(&self, written: &str, file: FileId) -> Res<Option<TypeRef>>;
}

impl Cx<'_, '_> {
    /// The path `written` with its first name as its package spells it, and that package: by the names in front of it
    /// (`qualifier`, empty for none), else by the import that binds the name (`ownerHead`).
    pub(crate) fn owner_head(self, _file: FileId, _written: &str, _qualifier: &str) -> Res<OwnerHead> {
        outside!(23051)
    }

    /// The class at the end of an owner path (`ownerPathIn`). `namespaces`: names of namespaces may stand in front. `said`:
    /// the package of the owner, which no namesake of another one stands in for.
    pub(crate) fn owner_path(self, _written: &str, _env: &dyn OwnerPathEnv, _namespaces: bool, _said: Option<&OwnerPackage>) -> Res<Option<TypeRef>> {
        outside!(23128)
    }

    /// `receiverTypeName` with the path of the owners, and with the `::` in front that says a constant is looked up from the
    /// top (`scopedTypeName`).
    pub(crate) fn scoped_type_name(self, _written: Option<&str>, _language: Language) -> Res<Option<Text>> {
        outside!(18731)
    }

    /// The path with `::` that a written type spells for the name (`writtenTypePath`).
    pub(crate) fn written_type_path(self, _written: Option<&str>, _name: &str, _language: Language) -> Res<Option<String>> {
        outside!(25059)
    }
}

/// The names in front of the owner path in a type as it is written, empty for none (`ownerQualifier`).
pub(crate) fn owner_qualifier(_as_written: Option<&str>, _path: &str) -> Res<String> {
    outside!(23031)
}
