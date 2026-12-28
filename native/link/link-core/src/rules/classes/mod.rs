//! The class that a call names, by its name, its path or its construction.

mod bare_nested;
mod candidates;
mod construction;
pub(super) mod entries;
mod heads;
mod library_package;
mod member;
mod memo;
mod namesakes;
mod nested;
mod packages;
mod paths;
mod specialization;
mod strangers;
mod stray;
mod through_namespace;
mod written_path;

pub(crate) use construction::behind_new;
pub(crate) use memo::Cache;
pub(crate) use specialization::Specialized;
pub(crate) use written_path::Declarer;

#[cfg(test)]
mod tests;
