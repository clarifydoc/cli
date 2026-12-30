//! The languages of the linker, in the one place that knows them all. A function of a language is in that
//! language's crate, or in its file of `link-import-keys`.

mod resolvers;

pub use resolvers::RESOLVERS;

use link_api::Plugin;
use link_shared::launch::LaunchRule;
use model::Language;

/// What opens components and forms, in the order in which their launches are listed.
pub const LAUNCHES: &[LaunchRule] = &[link_javascript::launches::component_launches, link_pascal::launches::form_launches];

/// The languages with a function here, in any order. What the plugin of a language has, and the order of the
/// plugins, says the plugin table.
pub const PLUGINS: &[Plugin] = &[
    Plugin { language: Language::Asm, hooks: &link_asm::HOOKS },
    Plugin { language: Language::Cobol, hooks: &link_cobol::HOOKS },
    Plugin { language: Language::Commonlisp, hooks: &link_import_keys::lisp::COMMONLISP },
    Plugin { language: Language::Cpp, hooks: &link_cpp::HOOKS },
    Plugin { language: Language::Crystal, hooks: &link_import_keys::crystal::HOOKS },
    Plugin { language: Language::Csharp, hooks: &link_csharp::HOOKS },
    Plugin { language: Language::Dart, hooks: &link_dart::HOOKS },
    Plugin { language: Language::Dlang, hooks: &link_import_keys::dlang::HOOKS },
    Plugin { language: Language::Elixir, hooks: &link_elixir::HOOKS },
    Plugin { language: Language::Gdscript, hooks: &link_gdscript::HOOKS },
    Plugin { language: Language::Go, hooks: &link_go::HOOKS },
    Plugin { language: Language::Groovy, hooks: &link_groovy::HOOKS },
    Plugin { language: Language::Haskell, hooks: &link_import_keys::haskell::HOOKS },
    Plugin { language: Language::Haxe, hooks: &link_import_keys::haxe::HOOKS },
    Plugin { language: Language::Java, hooks: &link_java_kotlin::JAVA },
    Plugin { language: Language::Javascript, hooks: &link_javascript::HOOKS },
    Plugin { language: Language::Jcl, hooks: &link_jcl::HOOKS },
    Plugin { language: Language::Julia, hooks: &link_import_keys::julia::HOOKS },
    Plugin { language: Language::Kotlin, hooks: &link_java_kotlin::KOTLIN },
    Plugin { language: Language::Lua, hooks: &link_import_keys::lua::HOOKS },
    Plugin { language: Language::Mojo, hooks: &link_import_keys::mojo::HOOKS },
    Plugin { language: Language::Nim, hooks: &link_import_keys::nim::HOOKS },
    Plugin { language: Language::Ocaml, hooks: &link_import_keys::ocaml::HOOKS },
    Plugin { language: Language::Perl, hooks: &link_import_keys::perl::HOOKS },
    Plugin { language: Language::Php, hooks: &link_php::HOOKS },
    Plugin { language: Language::Powershell, hooks: &link_import_keys::powershell::HOOKS },
    Plugin { language: Language::Python, hooks: &link_python::HOOKS },
    Plugin { language: Language::R, hooks: &link_r::HOOKS },
    Plugin { language: Language::Racket, hooks: &link_import_keys::lisp::RACKET },
    Plugin { language: Language::Raku, hooks: &link_import_keys::raku::HOOKS },
    Plugin { language: Language::Ruby, hooks: &link_ruby::HOOKS },
    Plugin { language: Language::Rust, hooks: &link_rust::HOOKS },
    Plugin { language: Language::Scala, hooks: &link_scala::HOOKS },
    Plugin { language: Language::Swift, hooks: &link_swift::HOOKS },
    Plugin { language: Language::Systemverilog, hooks: &link_systemverilog::HOOKS },
    Plugin { language: Language::Typescript, hooks: &link_javascript::HOOKS },
    Plugin { language: Language::Vlang, hooks: &link_import_keys::vlang::HOOKS },
    Plugin { language: Language::Zig, hooks: &link_import_keys::zig::HOOKS },
];
