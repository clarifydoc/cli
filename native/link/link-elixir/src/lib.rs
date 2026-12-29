//! What the Elixir plugin gives the linker.

pub mod dispatch;
mod module_imports;
mod packages;

use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Hex, import_key: packages::import_key }],
    resolve_import: Some(module_imports::resolve_import),
    ..Hooks::NONE
};
