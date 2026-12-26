//! The languages of the linker, in the one place that knows them all. A function of a language is in that language's crate.

mod resolvers;

pub use resolvers::RESOLVERS;

use link_api::Plugin;
use model::Language;

/// The languages with a crate, in any order. What the plugin of a language has, and the order of the plugins, says the
/// plugin table.
pub const PLUGINS: &[Plugin] = &[
    Plugin { language: Language::Dart, hooks: &link_dart::HOOKS },
    Plugin { language: Language::Javascript, hooks: &link_javascript::HOOKS },
    Plugin { language: Language::Rust, hooks: &link_rust::HOOKS },
    Plugin { language: Language::Typescript, hooks: &link_javascript::HOOKS },
];
