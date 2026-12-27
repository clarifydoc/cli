//! The file of a type as another file writes it: `typeFileFor` and the rules it asks.

#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod bases;
pub(crate) mod changes;

use crate::{Cx, Res};
use link_api::{Run, Text};
use model::FileId;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}

#[expect(dead_code, reason = "asked by the builders that are not ported")]
impl Cx<'_, '_> {
    /// Whether the file takes the name from a package or the standard library (`importedExternally`).
    pub(crate) fn imported_externally(self, _file: FileId, _name: Text) -> Res<bool> {
        outside!(25188)
    }

    /// Whether the type that the file names is a library's (`importedLibraryClassIn`). `written` is the name the file writes for
    /// it, where that is another one.
    pub(crate) fn imported_library_class(self, _file: FileId, _name: Text, _written: Option<Text>) -> Res<bool> {
        outside!(24375)
    }

    /// The file of the one class of the name in the sub-project or in the language family, the closest of several
    /// (`locateClass`).
    pub(crate) fn locate_class(self, _name: Text, _near: FileId, _project: Text) -> Res<Option<FileId>> {
        outside!(27774)
    }
}
