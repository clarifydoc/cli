//! What the SystemVerilog plugin gives the linker.

mod imports;

use link_api::Hooks;

pub static HOOKS: Hooks = Hooks { resolve_import: Some(imports::resolve_import), ..Hooks::NONE };
