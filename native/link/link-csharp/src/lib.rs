//! What the C# plugin gives the linker.

mod packages;
mod services;
mod tuple_elements;

use link_api::{Hooks, PackageRules, ValueOut};
use link_shared::services::{first_service, service_of_iface};
use link_shared::ValueOutTables;
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Nuget, import_key: packages::import_key }],
    collection_element_of: Some(link_shared::collection_element),
    value_out: &ValueOut { takes: Some(|hop| VALUES.takes(hop)), at: Some(|written, hop| VALUES.at(written, hop)) },
    tuple_elements_of: Some(tuple_elements::tuple_elements),
    grpc_service_of: Some(|class, run| first_service(&[services::grpc_service, service_of_iface], class, run)),
    ..Hooks::NONE
};

static VALUES: ValueOutTables =
    ValueOutTables { members: &[("Value", &["Lazy", "IOptions", "IOptionsSnapshot"]), ("CurrentValue", &["IOptionsMonitor"])], ..ValueOutTables::NONE };
