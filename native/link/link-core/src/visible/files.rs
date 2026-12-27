//! The files that a file imports and includes.

use crate::tables::FileSet;
use crate::{Cx, Res};
use link_api::Text;
use model::FileId;
use std::borrow::Cow;

impl<'r> Cx<'r, '_> {
    /// Those of the files that lie in the sub-project or in one that its build references, all of them where that leaves none
    /// (`declaredReferenceFiles`).
    pub(crate) fn declared_reference_files<'a>(self, _project: Text, _files: &'a [FileId]) -> Res<Cow<'a, [FileId]>> {
        outside!(8201)
    }

    /// The files that an import leads to (`importFiles`). It is given by its source and the names it lists, for those who ask
    /// about one that no file writes.
    pub(crate) fn import_files(self, _source: &str, _names: &[Text], _from: FileId) -> Res<Vec<FileId>> {
        outside!(7606)
    }

    /// The files that the imports of a file lead to, without itself (`importedFiles`). Made once for a file.
    pub(crate) fn imported_files(self, _file: FileId) -> Res<&'r [FileId]> {
        outside!(24674)
    }

    /// The files that the imports of a file lead to, as `importsFile` asks for them (`importedFilesOf`). Made once for a file.
    pub(crate) fn imported_files_of(self, _file: FileId) -> Res<&'r FileSet> {
        outside!(7581)
    }

    /// Whether the file imports the other one by its path, by its package or by the package of its sub-project
    /// (`importsFile`).
    pub(crate) fn imports_file(self, _file: FileId, _other: FileId) -> Res<bool> {
        outside!(7948)
    }

    /// The file and all that it includes, directly or not, in the order they are found (`includeClosure`). Made once for a
    /// file.
    pub(crate) fn include_closure(self, _file: FileId) -> Res<&'r FileSet> {
        outside!(24695)
    }
}
