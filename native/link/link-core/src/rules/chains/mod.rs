//! What the receiver of a call is, step by step (`chainPoint`, `linkedHeadDef`).

mod declared;
mod generic;
mod links;
pub(super) mod memo;
mod points;
mod results;
#[cfg(test)]
mod tests;
pub(crate) mod walk;

pub(crate) use memo::Cache;

/// As many steps has the longest path that a member of an inline object type is stated by.
const MAX_STATED_PATH: usize = 4;
