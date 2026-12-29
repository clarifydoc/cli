//! What a store binds to a name.

mod actions;
mod factories;
mod getters;
mod methods;
mod names;
mod registry;
pub mod vuex_action;
pub mod vuex_state_watch;

/// How deep the tables are followed that a table spreads in (`{ ...crudMutations }`).
const MAX_TABLES: u32 = 3;
