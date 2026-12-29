//! What the R plugin gives the linker.

pub mod dispatch;

use link_api::{Hooks, PackageRules};
use link_shared::written::is_dotted_name;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Cran, import_key }], ..Hooks::NONE };

/// The name of a package. None for a path, and none for a file of the language.
// port: src/extractors/plugins/r/package-manifests.ts#cranPackageManager.importKey@84848413a2db
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let is_file = source.ends_with(".r") || source.ends_with(".R");
    (is_dotted_name(source) && !source.starts_with('_') && !is_file).then(|| source.to_lowercase().into())
}
