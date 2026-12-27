//! What an import means before a class is looked up by it: the directory it names, whether it leads out of the project, the
//! files a file reaches, and which imports bind a type name.

pub(crate) mod directory;
#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod imported;
pub(crate) mod outside;
pub(crate) mod projects;
pub(crate) mod scope;

pub use directory::ImportDirectory;
pub use outside::{OutsidePackages, PackageKeys};
pub use scope::{ImportReach, LibraryImport, NameScope};

use link_api::Run;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}
