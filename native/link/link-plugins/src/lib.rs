//! The languages of the linker, in the one place that knows them all. A function of a language is in that language's crate.

mod resolvers;

pub use resolvers::RESOLVERS;

use link_api::Plugin;
use model::Language;

/// The languages with a crate, in any order. What the plugin of a language has, and the order of the plugins, says the
/// plugin table.
pub const PLUGINS: &[Plugin] = &[
    Plugin { language: Language::Cpp, hooks: &link_cpp::HOOKS },
    Plugin { language: Language::Csharp, hooks: &link_csharp::HOOKS },
    Plugin { language: Language::Dart, hooks: &link_dart::HOOKS },
    Plugin { language: Language::Go, hooks: &link_go::HOOKS },
    Plugin { language: Language::Java, hooks: &link_java_kotlin::HOOKS },
    Plugin { language: Language::Javascript, hooks: &link_javascript::HOOKS },
    Plugin { language: Language::Kotlin, hooks: &link_java_kotlin::HOOKS },
    Plugin { language: Language::Php, hooks: &link_php::HOOKS },
    Plugin { language: Language::Python, hooks: &link_python::HOOKS },
    Plugin { language: Language::Ruby, hooks: &link_ruby::HOOKS },
    Plugin { language: Language::Rust, hooks: &link_rust::HOOKS },
    Plugin { language: Language::Scala, hooks: &link_scala::HOOKS },
    Plugin { language: Language::Swift, hooks: &link_swift::HOOKS },
    Plugin { language: Language::Typescript, hooks: &link_javascript::HOOKS },
];
