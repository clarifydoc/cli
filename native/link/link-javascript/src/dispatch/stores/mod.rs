//! What a store, a page or a template binds to a name.

mod actions;
pub mod dom_binding;
mod factories;
mod getters;
pub mod lwc_template;
mod names;
mod pages;
mod registry;
pub mod scoped_handler;
pub mod vuex_action;
pub mod vuex_state_watch;

/// How deep the tables are followed that a table spreads in (`{ ...crudMutations }`).
const MAX_TABLES: u32 = 3;
