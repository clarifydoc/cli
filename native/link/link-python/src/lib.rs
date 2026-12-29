//! What the Python plugin gives the linker.

mod builtins;
mod calls;
pub mod dispatch;
pub mod facts;
mod fixtures;
mod imports;
mod kept_routes;
mod packages;
mod services;
mod standard_library;
mod tuple_elements;

use link_api::{CallHooks, Hooks, PackageRules};
use link_shared::services::{first_service, service_of_iface};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    standard_import: Some(standard_library::standard_import),
    resolve_import: Some(imports::resolve_import),
    resolve_import_by_files: Some(imports::resolve_import_by_files),
    parameter_injector: Some(fixtures::parameter_injector),
    collection_element_of: Some(link_shared::collection_element),
    tuple_elements_of: Some(tuple_elements::tuple_elements),
    grpc_service_of: Some(|class, run| first_service(&[services::grpc_service, service_of_iface], class, run)),
    keep_uncalled_routes: Some(kept_routes::keep_uncalled_routes),
    calls: &CallHooks { super_start_class: Some(calls::super_start_class), ..CallHooks::NONE },
    packages: &[PackageRules { ecosystem: PackageEcosystem::Pypi, import_key: packages::import_key }],
    ..Hooks::NONE
};
