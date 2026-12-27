//! How a type is written: names, arguments and the white space of JavaScript's patterns.

use crate::{split_top_level, Split, Tail};
use model::is_space;
use std::borrow::Cow;

/// `\w`.
pub fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `/^[A-Za-z_]\w*$/`.
pub fn is_name(text: &str) -> bool {
    text.starts_with(|first: char| !first.is_ascii_digit()) && text.chars().all(is_word)
}

/// `/^\w+$/`.
pub fn is_one_word(text: &str) -> bool {
    !text.is_empty() && text.chars().all(is_word)
}

/// `/^[A-Z]/`.
pub fn is_capitalized(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_uppercase())
}

/// `/^[A-Z]\w*$/`.
pub fn is_class_like(text: &str) -> bool {
    is_capitalized(text) && text.chars().all(is_word)
}

/// What stands before the first separator, or all of it.
pub fn first_part(text: &str, separator: char) -> &str {
    text.split(separator).next().unwrap_or(text)
}

/// `/^[A-Za-z_][\w.]*$/`: names with dots anywhere behind the first letter.
pub fn is_dotted_name(text: &str) -> bool {
    text.starts_with(|first: char| first != '.' && !first.is_ascii_digit()) && text.chars().all(|c| is_word(c) || c == '.')
}

/// The package that an import names with all of its text, in lower case. None for a path from the importing file.
pub fn whole_import_key(source: &str) -> Option<Cow<'_, str>> {
    (!source.starts_with('.')).then(|| source.to_lowercase().into())
}

pub fn trim_start(text: &str) -> &str {
    text.trim_start_matches(is_space)
}

pub fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_space)
}

/// What stands behind a word and the white space that has to follow it (`readonly Club[]`: `Club[]`).
pub fn after_word<'t>(text: &'t str, word: &str) -> Option<&'t str> {
    text.strip_prefix(word).filter(|rest| rest.starts_with(is_space)).map(trim_start)
}

/// The name before the first `<` and all that stands between it and the `>` at the very end (`List<Club>`: `List`, `Club`).
/// What the name may look like is for who asks to say.
pub fn type_arguments(text: &str) -> Option<(&str, &str)> {
    let (name, rest) = text.split_once('<')?;
    let inner = rest.strip_suffix('>').filter(|inner| !inner.is_empty())?;
    Some((trim_end(name), inner))
}

/// The arguments of a generic type, each trimmed and none blank (`Boot, Map<Club, Player>`: two).
// port: src/extractors/plugins/shared/element-chain.ts#splitTypeArgs@acbc5758c08d
pub fn split_type_args(inner: &str) -> Vec<&str> {
    split_top_level(inner, Split { brackets: "<>()[]", quotes: "", trim: true, tail: Tail::Keep, drop_blank: true, ..Split::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_letters_digits_and_underscores() {
        assert!(is_name("Club_2") && is_name("_club"));
        assert!(!is_name("") && !is_name("2Club") && !is_name("cup.Club") && !is_name("Clüb"));
        assert!(is_dotted_name("cup.Club") && is_dotted_name("cup..") && is_dotted_name("Club"));
        assert!(!is_dotted_name("") && !is_dotted_name(".Club") && !is_dotted_name("2.Club") && !is_dotted_name("cup/Club"));
        assert!(is_one_word("2Club") && !is_one_word("") && !is_one_word("cup.Club") && !is_one_word("Clüb"));
        assert!(is_class_like("MatchReport_2") && !is_class_like("") && !is_class_like("club") && !is_class_like("Clüb") && !is_class_like("Élan"));
    }

    #[test]
    fn a_path_begins_with_its_first_part() {
        assert_eq!([first_part("league.Club", '.'), first_part("league", '.'), first_part(".Club", '.')], ["league", "league", ""]);
    }

    #[test]
    fn a_word_has_white_space_behind_it() {
        assert_eq!(after_word("readonly \t Club", "readonly"), Some("Club"));
        assert_eq!(after_word("readonlyClub", "readonly"), None);
        assert_eq!(after_word("readonly", "readonly"), None);
    }

    #[test]
    fn the_arguments_reach_to_the_last_bracket() {
        assert_eq!(type_arguments("Map \n<Boot, List<Club>>"), Some(("Map", "Boot, List<Club>")));
        assert_eq!(type_arguments("Map<>"), None);
        assert_eq!(type_arguments("Map<Boot>?"), None);
        assert_eq!(type_arguments("Map"), None);
        assert_eq!(split_type_args("Boot, Map<Club, (Player, Coach)>,, [Boot, Club] ,"), ["Boot", "Map<Club, (Player, Coach)>", "[Boot, Club]"]);
        assert!(split_type_args(" ").is_empty());
    }
}
