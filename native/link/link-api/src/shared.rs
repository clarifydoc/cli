use js_regex::{dynamic, JsRegex};
use lookup::{LookupMap, LookupSet};
use model::{Id, Language, Model, Pattern, SharedFacts};
use std::rc::Rc;

/// What the linker looks up in the part of the plugin table that is one for all languages, made once for a run. An ending
/// is in lower case and has its dot. A plugin alone names one, so no crate below has a list of them.
pub struct Shared<'m> {
    language_of_ending: LookupMap<&'m str, Language>,
    /// By the ending without its dot, as the table has it.
    family_of_ending: LookupMap<&'m str, &'m str>,
    own_import_rules: LookupSet<&'m str>,
    /// The endings that an import's path is tried with, in the order they are tried in.
    pub match_extensions: Vec<&'m str>,
    /// Finds the ending of a source file at the end of its path.
    pub source_extension: Rc<JsRegex>,
}

impl<'m> Shared<'m> {
    pub(crate) fn new(facts: &'m SharedFacts, model: &'m Model) -> Self {
        let text = |string| model.strings.get(string);
        let (mut language_of_ending, mut family_of_ending) = (LookupMap::new(), LookupMap::new());
        for row in facts.language_of_extension.rows(model) {
            language_of_ending.insert(text(row.key), row.value);
        }
        for row in facts.family_of_extension.rows(model) {
            family_of_ending.insert(text(row.key), text(row.value));
        }
        Shared {
            language_of_ending,
            family_of_ending,
            own_import_rules: facts.own_import_rule_extensions.0.of(model).iter().map(|ending| text(*ending)).collect(),
            match_extensions: facts.match_extensions.of(model).iter().map(|ending| text(*ending)).collect(),
            source_extension: compiled(facts.source_extension, model),
        }
    }

    pub fn language_of_ending(&self, ending: &str) -> Option<Language> {
        self.language_of_ending.get(ending).copied()
    }

    pub fn family_of_ending(&self, ending: &str) -> Option<&'m str> {
        self.family_of_ending.get(ending.strip_prefix('.')?).copied()
    }

    /// Whether the imports of the language name a path that it resolves itself.
    pub fn has_own_import_rules(&self, ending: &str) -> bool {
        self.own_import_rules.contains(ending)
    }
}

/// A pattern of the plugin table. Who asks for one more than once asks [`Run::pattern`](crate::Run::pattern).
pub(crate) fn compiled(pattern: Id<Pattern>, model: &Model) -> Rc<JsRegex> {
    let Pattern { source, flags } = pattern.of(model);
    let source = model.strings.get(*source);
    dynamic(source, model.strings.get(*flags)).unwrap_or_else(|error| panic!("/{source}/ of the plugin table: {error:?}"))
}
