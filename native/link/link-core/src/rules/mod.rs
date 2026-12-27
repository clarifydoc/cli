//! The rules that say what a call means, by what they know of it. Each part is a folder with its own answers kept
//! ([`Caches`]); they ask each other through functions of [`Cx`](crate::Cx) only.

mod around;
mod chains;
mod classes;
pub(crate) mod declared;
pub(crate) mod modules;
mod names;
mod owners;

use link_api::Run;

/// What the questions of the rules have found out, by the part that asks.
pub(crate) struct Caches {
    pub around: around::Cache,
    pub chains: chains::Cache,
    pub classes: classes::Cache,
    pub declared: declared::Cache,
    pub modules: modules::Cache,
    pub names: names::Cache,
    pub owners: owners::Cache,
}

impl Caches {
    pub fn new(run: &Run) -> Self {
        Caches {
            around: around::Cache::new(run),
            chains: chains::Cache::new(),
            classes: classes::Cache::new(run),
            declared: declared::Cache::new(run),
            modules: modules::Cache::new(run),
            names: names::Cache::new(run),
            owners: owners::Cache::new(run),
        }
    }
}
