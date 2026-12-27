//! What the Python plugin gives the linker.

mod collection_element;
mod imports;
mod packages;
mod standard_library;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    standard_import: Some(standard_library::standard_import),
    resolve_import: Some(imports::resolve_import),
    resolve_import_by_files: Some(imports::resolve_import_by_files),
    collection_element_of: Some(collection_element::collection_element),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Pypi, import_key: packages::import_key }],
    ..Hooks::NONE
};
