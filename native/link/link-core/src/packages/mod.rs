//! What an import means before a class is looked up by it: the directory it names, whether it leads out of the project, the
//! files a file reaches, and which imports bind a type name.

pub(crate) mod directory;
pub(crate) mod imported;
mod named;
pub(crate) mod outside;
pub(crate) mod projects;
pub(crate) mod scope;
mod sources;
#[cfg(test)]
mod tests;

pub(crate) use named::packages_around;

pub use directory::ImportDirectory;
pub use outside::{OutsidePackages, PackageKeys};
pub use scope::{ImportReach, LibraryImport, NameScope};

use link_api::{Cached, Run, Text};
use model::FileId;

/// What the questions of this part have found out.
pub struct Cache {
    directory: directory::Asked,
    outside: outside::Asked,
    wide: projects::Wide,
    scope: scope::Asked,
    /// Whether a name of a file is that of a library's class, by the name it is declared under and the one the file writes.
    library_classes: Cached<(FileId, Text, Text), bool>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache {
            directory: directory::Asked::default(),
            outside: outside::Asked::default(),
            wide: projects::Wide::default(),
            scope: scope::Asked::new(run.files().len()),
            library_classes: Cached::default(),
        }
    }
}
