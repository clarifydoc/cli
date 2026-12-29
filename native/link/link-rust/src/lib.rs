//! What the Rust plugin gives the linker.

mod collection_element;
pub mod dispatch;
mod function_types;
mod modules;
mod privacy;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    resolve_import: Some(modules::resolve_import),
    child_modules: Some(modules::child_modules),
    imported_item_name: Some(modules::imported_item_name),
    import_confinement: Some(modules::import_confinement),
    sees_restricted_member: Some(privacy::sees_restricted_member),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Cargo, import_key: modules::import_key }],
    collection_element_of: Some(collection_element::collection_element),
    function_type_parameters: Some(function_types::parameters),
    ..Hooks::NONE
};
