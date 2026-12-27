//! The names of a language that no project declares a class for (`src/extractors/shared/builtin-types.ts`).

use link_api::Run;
use model::Language;

/// Whether the name is a type of the language itself or of its standard library.
// port: src/extractors/shared/builtin-types.ts#isBuiltinType@b81730c4b2c0
pub fn is_builtin_type(name: &str, language: Language, run: &Run) -> bool {
    let builtin = run.loaded_facts_for(language).and_then(|loaded| loaded.builtin_types);
    // The names of a set stand in the order that `compare` gives them.
    builtin.is_some_and(|names| names.0.of(run.model()).binary_search_by(|one| model::compare(run.text(*one), name)).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::type_parser::tests::with_loaded;

    #[test]
    fn a_language_lists_its_own_types() {
        with_loaded(r#""builtinTypes":["Map","int","string"]"#, |run| {
            let asked = ["Map", "int", "string", "Club", "", "strin"].map(|name| is_builtin_type(name, Language::Java, run));
            assert_eq!(asked, [true, true, true, false, false, false]);
        });
        with_loaded("", |run| assert!(!is_builtin_type("int", Language::Java, run)));
    }
}
