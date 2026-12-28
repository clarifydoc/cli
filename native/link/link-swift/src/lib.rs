//! What the Swift plugin gives the linker.

mod arg_kinds;
mod collection_element;
mod library_types;
mod packages;
mod tuple_elements;
mod value_out;

use link_api::{CallHooks, Hooks, PackageRules, ValueOut};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[
        PackageRules { ecosystem: PackageEcosystem::Swiftpm, import_key: packages::module_key },
        PackageRules { ecosystem: PackageEcosystem::Cocoapods, import_key: packages::module_key },
    ],
    calls: &CallHooks { is_function_type: Some(arg_kinds::is_function_type), ..CallHooks::NONE },
    collection_element_of: Some(collection_element::collection_element),
    library_property_type: Some(library_types::library_property_type),
    library_supertypes: Some(library_types::library_supertypes),
    value_out: &ValueOut { takes: Some(value_out::takes), at: Some(value_out::at) },
    tuple_elements_of: Some(tuple_elements::tuple_elements),
    ..Hooks::NONE
};
