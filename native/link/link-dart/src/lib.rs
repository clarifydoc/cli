//! What the Dart plugin gives the linker.

pub mod dispatch;
mod imports;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    imported_file: Some(imports::imported_file),
    collection_element_of: Some(link_shared::collection_element),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Pub, import_key: imports::import_key }],
    ..Hooks::NONE
};
