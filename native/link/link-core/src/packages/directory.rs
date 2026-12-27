//! The directory that an import names where imports name directories (`src/core/import-directories.ts`).

use crate::context::Told;
use crate::{Cx, Res};
use link_api::{Patch, Text};
use model::FileId;

/// `packageDirectory`: what `buildImportDirectoryResolver` gives. It is asked with the source of an import, or a path the
/// code writes, and the file that says it.
#[derive(Default)]
pub struct ImportDirectory {}

/// It is made before the patches, so it reads the records themselves and no name that a patch may change.
pub(crate) fn build(_cx: Cx) -> Res<ImportDirectory> {
    outside!("import-directories", 96)
}

impl ImportDirectory {
    /// The call itself: the directory, by any of the rules.
    pub fn of(&self, _cx: Cx, _source: &str, _from: FileId) -> Res<Option<Text>> {
        outside!("import-directories", 96)
    }

    /// `.exact`
    pub fn exact(&self, _cx: Cx, _source: &str, _from: FileId) -> Res<Told<Text>> {
        outside!("import-directories", 96)
    }

    /// `.certain`
    pub fn certain(&self, _cx: Cx, _source: &str, _from: FileId) -> Res<Told<Text>> {
        outside!("import-directories", 96)
    }
}

/// `narrowedImportBindings`: the first half of the patches. It reads the import directory.
pub(crate) fn narrowed_import_bindings(_cx: Cx) -> Res<Vec<Patch>> {
    outside!("import-directories", 57)
}

/// `namespacedPartPlaces`: the other half.
pub(crate) fn namespaced_part_places(_cx: Cx) -> Res<Vec<Patch>> {
    outside!("class-namespaces", 19)
}
