//! What the Rust plugin gives the linker.

mod modules;

use link_api::{CallHooks, Hook, Hooks, PackageRules, Resolver};
use model::{Language, PackageEcosystem};

pub static HOOKS: Hooks = Hooks {
    resolve_import: Hook::There(modules::resolve_import),
    child_modules: Hook::There(modules::child_modules),
    imported_item_name: Hook::There(modules::imported_item_name),
    import_confinement: Hook::There(modules::import_confinement),
    sees_restricted_member: Hook::NotPorted,
    collection_element_of: Hook::NotPorted,
    function_type_parameters: Hook::NotPorted,
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Cargo, import_key: Hook::NotPorted, package_key: Hook::NotPorted }],
    resolvers: &[&Resolver::not_ported("af-dispatch", &[Language::Rust, Language::Dart], 45)],
    ..Hooks::NONE
};
