//! What the Python plugin gives the linker.

mod calls;
mod fixtures;
mod imports;
mod packages;
mod standard_library;

use link_api::{CallHooks, Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    standard_import: Some(standard_library::standard_import),
    resolve_import: Some(imports::resolve_import),
    resolve_import_by_files: Some(imports::resolve_import_by_files),
    parameter_injector: Some(fixtures::parameter_injector),
    collection_element_of: Some(link_shared::collection_element),
    calls: &CallHooks { super_start_class: Some(calls::super_start_class), ..CallHooks::NONE },
    packages: &[PackageRules { ecosystem: PackageEcosystem::Pypi, import_key: packages::import_key }],
    ..Hooks::NONE
};
