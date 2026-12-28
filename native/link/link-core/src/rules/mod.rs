//! The rules that say what a call means, by what they know of it. Each part is a folder with its own answers kept
//! ([`Caches`]); they ask each other through functions of [`Cx`](crate::Cx) only. `resolve.rs` runs them all for a call.

mod around;
pub(crate) mod chains;
mod classes;
pub(crate) mod declared;
pub(crate) mod modules;
pub(crate) mod names;
mod owners;
pub(crate) mod resolve;

pub(crate) use classes::{Declarer, Specialized};
pub(crate) use owners::{paths_down_to, OtherMember};
pub(crate) use resolve::BY_RECEIVER_TYPE;

/// What the questions of the rules have found out, by the part that asks.
#[derive(Default)]
pub(crate) struct Caches {
    pub around: around::Cache,
    pub chains: chains::Cache,
    pub classes: classes::Cache,
    pub declared: declared::Cache,
    pub modules: modules::Cache,
    pub names: names::Cache,
    pub owners: owners::Cache,
}
