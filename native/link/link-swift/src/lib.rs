//! What the Swift plugin gives the linker.

mod arg_kinds;
mod collection_element;
mod packages;

use link_api::{CallHooks, Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[
        PackageRules { ecosystem: PackageEcosystem::Swiftpm, import_key: packages::module_key },
        PackageRules { ecosystem: PackageEcosystem::Cocoapods, import_key: packages::module_key },
    ],
    calls: &CallHooks { is_function_type: Some(arg_kinds::is_function_type), ..CallHooks::NONE },
    collection_element_of: Some(collection_element::collection_element),
    ..Hooks::NONE
};
