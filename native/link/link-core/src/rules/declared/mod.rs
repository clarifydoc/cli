//! What a call means by the type that its receiver is declared with.

mod below;
mod binding;
mod collections;
mod declared_library;
mod extensions;
mod from;
mod interfaces;
mod library_parts;
pub(crate) mod library_types;
pub(super) mod memo;
mod nearer;
mod point;
mod receiver;
mod refusals;
mod stated;
#[cfg(test)]
mod tests;

pub(crate) use memo::Cache;
