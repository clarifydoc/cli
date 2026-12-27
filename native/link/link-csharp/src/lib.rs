//! What the C# plugin gives the linker.

mod collection_element;
mod packages;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Nuget, import_key: packages::import_key }],
    collection_element_of: Some(collection_element::collection_element),
    ..Hooks::NONE
};
