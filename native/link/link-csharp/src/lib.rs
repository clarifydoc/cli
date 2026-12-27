//! What the C# plugin gives the linker.

mod packages;

use link_api::{Hooks, PackageRules, ValueOut};
use link_shared::ValueOutTables;
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Nuget, import_key: packages::import_key }],
    collection_element_of: Some(link_shared::collection_element),
    value_out: &ValueOut { takes: Some(|hop| VALUES.takes(hop)), ..ValueOut::NONE },
    ..Hooks::NONE
};

const VALUES: ValueOutTables = ValueOutTables { calls: &[], members: &["Value", "CurrentValue"], element_calls: &[], indexed: false };
