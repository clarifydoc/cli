//! What the C# plugin gives the linker.

mod arg_kinds;
pub mod dispatch;
mod elements;
mod exceptions;
pub mod facts;
mod packages;
mod services;
mod tuple_elements;

use link_api::{CallHooks, Hooks, PackageRules, ValueOut};
use link_shared::services::{first_service, service_of_iface};
use link_shared::ValueOutTables;
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Nuget, import_key: packages::import_key }],
    calls: &CallHooks {
        overload_type_key: Some(arg_kinds::overload_type_key),
        refuses_argument: Some(|kind, written, _| arg_kinds::refuses_argument(kind, written)),
        handed_arguments: Some(elements::handed_arguments),
        library_ancestors: Some(exceptions::library_ancestors),
        ..CallHooks::NONE
    },
    collection_element_of: Some(link_shared::collection_element),
    value_out: &ValueOut { takes: Some(|hop| VALUES.takes(hop)), at: Some(|written, hop| VALUES.at(written, hop)) },
    tuple_elements_of: Some(tuple_elements::tuple_elements),
    grpc_service_of: Some(|class, run| first_service(&[services::grpc_service, service_of_iface], class, run)),
    ..Hooks::NONE
};

static VALUES: ValueOutTables =
    ValueOutTables { members: &[("Value", &["Lazy", "IOptions", "IOptionsSnapshot"]), ("CurrentValue", &["IOptionsMonitor"])], ..ValueOutTables::NONE };
