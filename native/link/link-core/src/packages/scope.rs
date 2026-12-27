//! What a file can name (`NameScope`).

use crate::name_set::NameSet;
use crate::{Cx, Res};
use link_api::Text;
use model::{FileId, ImportInfo};

/// `nameScope`, by the two tables that make it. The other answers need no table: they are found when they are first asked
/// for and kept in the [`Cache`](super::Cache).
#[derive(Default)]
pub struct NameScope {
    pub reach: ImportReach,
    pub library: LibraryImport,
}

/// What `importReachLookup` gives.
#[derive(Default)]
pub struct ImportReach {}

pub(crate) fn import_reach(_cx: Cx) -> Res<ImportReach> {
    outside!(24280)
}

impl ImportReach {
    /// The files that a file reaches through its imports, exports and parts, itself too, by their numbers. `None` where
    /// that is not known.
    pub fn of<'r>(&self, _cx: Cx<'r, '_>, _file: FileId) -> Res<Option<&'r [FileId]>> {
        outside!(24280)
    }
}

/// What `libraryImportTest` gives.
#[derive(Default)]
pub struct LibraryImport {}

pub(crate) fn library_import(_cx: Cx) -> Res<LibraryImport> {
    outside!("definition-pick", 126)
}

impl LibraryImport {
    /// Whether what the import of the file binds to the name comes from a package or the standard library.
    pub fn binds(&self, _cx: Cx, _file: FileId, _import: &ImportInfo, _name: Text) -> Res<bool> {
        outside!("definition-pick", 126)
    }
}

impl NameScope {
    /// The directory of the sub-project of a file with `/` between its parts, empty for the root (`projectRoot`).
    pub fn project_root<'r>(&self, _cx: Cx<'r, '_>, _file: FileId) -> Res<&'r str> {
        outside!(347)
    }

    /// The namespaces whose types the file names bare (`namespacesInScope`).
    pub fn namespaces<'r>(&self, _cx: Cx<'r, '_>, _file: FileId) -> Res<&'r NameSet> {
        outside!(24111)
    }

    /// The names that the file writes through a path (`namesWrittenByPath`).
    pub fn written_by_path<'r>(&self, _cx: Cx<'r, '_>, _file: FileId) -> Res<&'r NameSet> {
        outside!(24046)
    }

    /// Whether an import path of the file names a declared package that shares no word with the packages of the repository.
    pub fn foreign_dependency(&self, _cx: Cx, _file: FileId, _path: &str) -> Res<bool> {
        outside!(350)
    }

    /// Every class by the package of its file and its name (`com.example.league.Club`).
    pub fn declared_paths<'r>(&self, _cx: Cx<'r, '_>) -> Res<&'r NameSet> {
        outside!(351)
    }
}
