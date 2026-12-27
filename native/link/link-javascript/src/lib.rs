//! What the plugin of JavaScript and TypeScript gives the linker: the two languages have the same functions.

mod collection_element;
mod imports;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    standard_import: Some(imports::standard_import),
    imported_file: Some(imports::imported_file),
    foreign_import_target: Some(imports::foreign_import_target),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Npm, import_key: imports::import_key }],
    collection_element_of: Some(collection_element::collection_element),
    ..Hooks::NONE
};
