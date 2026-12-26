//! What the Rust plugin gives the linker.

mod modules;

use link_api::Hooks;

pub static HOOKS: Hooks = Hooks {
    resolve_import: Some(modules::resolve_import),
    child_modules: Some(modules::child_modules),
    imported_item_name: Some(modules::imported_item_name),
    import_confinement: Some(modules::import_confinement),
    ..Hooks::NONE
};
