//! What the plugin of JavaScript and TypeScript gives the linker: the two languages have the same functions.

pub mod components;
pub mod dispatch;
mod imports;
mod kept_routes;
pub mod launches;
pub mod prop_values;
mod record_choice;
mod tuple_elements;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    standard_import: Some(imports::standard_import),
    imported_file: Some(imports::imported_file),
    foreign_import_target: Some(imports::foreign_import_target),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Npm, import_key: imports::import_key }],
    collection_element_of: Some(link_shared::collection_element),
    tuple_elements_of: Some(tuple_elements::tuple_elements),
    record_choice: Some(record_choice::record_choice),
    keep_uncalled_routes: Some(kept_routes::keep_uncalled_routes),
    ..Hooks::NONE
};
