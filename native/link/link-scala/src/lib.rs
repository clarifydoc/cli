//! What the Scala plugin gives the linker.

mod collection_element;

use link_api::Hooks;

pub static HOOKS: Hooks = Hooks { collection_element_of: Some(collection_element::collection_element), ..Hooks::NONE };
