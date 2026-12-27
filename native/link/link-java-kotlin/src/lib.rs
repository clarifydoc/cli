//! What the Java and Kotlin plugin gives the linker.

mod collection_element;

use link_api::Hooks;

/// What the two languages have alike.
const BOTH: Hooks = Hooks::NONE;
pub static JAVA: Hooks = Hooks { collection_element_of: Some(collection_element::of_java), ..BOTH };
pub static KOTLIN: Hooks = Hooks { collection_element_of: Some(collection_element::of_kotlin), ..BOTH };
