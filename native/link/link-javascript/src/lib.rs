//! What the plugin of JavaScript and TypeScript gives the linker: the two languages have the same functions.

mod imports;

use link_api::Hooks;

pub static HOOKS: Hooks = Hooks {
    standard_import: Some(imports::standard_import),
    imported_file: Some(imports::imported_file),
    foreign_import_target: Some(imports::foreign_import_target),
    ..Hooks::NONE
};
