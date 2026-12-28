//! What a name is where it is read: its type, and the class that this means.

mod aliases;
mod arguments;
mod bindings;
mod fields;
mod initializer;
pub(super) mod memo;
mod qualified;
mod scope;
mod scoped;
#[cfg(test)]
mod tests;
mod type_parameters;
mod types;
pub(crate) mod variables;

pub(crate) use memo::Cache;
