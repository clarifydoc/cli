use lookup::{LookupMap, LookupSet};
use model::Language;

/// A pattern of a plugin, as JavaScript writes it.
pub struct Pattern {
    pub source: String,
    pub flags: String,
}

/// What the plugins state as data (`src/core/plugin-facts.ts`): of the table, the part that a ported function reads. An
/// ending of a file is named by a plugin alone, so no crate below has a list of them.
pub struct PluginFacts {
    /// By the ending with its dot, in lower case.
    pub language_of_extension: LookupMap<String, Language>,
    /// By the ending without its dot.
    pub family_of_extension: LookupMap<String, String>,
    /// By the family: the endings, with their dots, of the pieces of a file that its includes name.
    pub fragment_extensions: LookupMap<String, Vec<String>>,
    /// Finds the ending of a source file at the end of its path.
    pub source_extension: Pattern,
    pub external_module_prefixes: Vec<String>,
    /// The endings that an import's path is tried with, in the order they are tried in.
    pub match_extensions: Vec<String>,
    /// The endings, in lower case with their dot, of the languages whose imports name a path that they resolve themselves.
    pub own_import_rule_extensions: LookupSet<String>,
    /// Finds the ending of a compiled script at the end of a path: the source it was made from has another one.
    pub compiled_extension: Pattern,
    /// Finds an ending that a path behind an alias of the source root (`@/`, `~/`) is written with.
    pub aliased_extension: Pattern,
    /// What one language states. A language without any of it need not be here.
    pub languages: LookupMap<Language, LanguageFacts>,
}

/// By the names of `LanguagePluginManifest`.
#[derive(Clone, Default)]
pub struct LanguageFacts {
    pub partial_prefix: Option<String>,
    pub platform_suffixes: Vec<String>,
    pub imports_declared_packages: bool,
}
