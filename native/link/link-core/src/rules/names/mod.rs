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
