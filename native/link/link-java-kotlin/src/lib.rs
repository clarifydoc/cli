//! What the Java and Kotlin plugin gives the linker.

mod collection_element;

use link_api::{Hooks, ValueOut};
use link_shared::ValueOutTables;

/// What the two languages have alike.
const BOTH: Hooks = Hooks::NONE;
pub static JAVA: Hooks = Hooks {
    collection_element_of: Some(collection_element::of_java),
    value_out: &ValueOut { takes: Some(|hop| JAVA_VALUES.takes(hop)), ..ValueOut::NONE },
    ..BOTH
};
pub static KOTLIN: Hooks = Hooks {
    collection_element_of: Some(collection_element::of_kotlin),
    value_out: &ValueOut { takes: Some(|hop| KOTLIN_VALUES.takes(hop)), ..ValueOut::NONE },
    ..BOTH
};

const JAVA_VALUES: ValueOutTables = ValueOutTables { calls: &["join", "get", "orElseThrow", "block"], members: &[], element_calls: &["get"], indexed: true };
const KOTLIN_VALUES: ValueOutTables =
    ValueOutTables { calls: &["join", "get", "orElseThrow", "block", "await"], members: &["value"], element_calls: &["get", "first", "last"], indexed: true };
