//! The rows that are told: one for each caller, callee and name, with what two that fell together both said.

mod call_columns;
mod callers;
mod dedupe;
mod delegation;
mod folded;
mod live;
mod merged;
mod nested_twins;
#[cfg(test)]
mod tests;
mod type_arguments;

pub(super) use dedupe::rows;
pub(super) use live::live;
pub use merged::folded_links;
pub(super) use merged::{appended, merged};
