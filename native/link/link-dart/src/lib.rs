//! What the Dart plugin gives the linker.

mod imports;

use link_api::Hooks;

pub static HOOKS: Hooks = Hooks { imported_file: Some(imports::imported_file), ..Hooks::NONE };
