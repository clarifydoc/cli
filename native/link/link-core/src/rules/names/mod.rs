//! What a name is where it is read: its type, and the class that this means.

mod aliases;
mod bindings;
mod fields;
mod initializer;
pub(super) mod memo;
mod qualified;
mod scope;
mod scoped;
#[cfg(test)]
mod tests;
mod types;

pub(crate) use memo::Cache;

/// As many values are followed at most that one local after another is made from (`a = f(); b = a.g(); b.h()`).
const MAX_INITIALIZER_DEPTH: u32 = 3;

/// As many steps of a receiver are followed at most.
const MAX_RECEIVER_CHAIN: usize = 64;
