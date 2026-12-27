//! The class that a call names, by its name, its path or its construction.

mod bare_nested;
mod candidates;
mod construction;
pub(super) mod entries;
mod heads;
mod member;
mod memo;
mod nested;
mod packages;
mod paths;
mod stray;
mod through_namespace;

pub(crate) use construction::behind_new;
pub(crate) use memo::Cache;

#[cfg(test)]
mod tests;
