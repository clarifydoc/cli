//! The loose English that the conventions of a framework put into names: good for `tactics` and `Tactic`, and no dictionary.

use js_regex::js_regex;
use std::borrow::Cow;

/// `clubs` is `club`, `categories` is `category` and `matches` is `match`.
// port: src/extractors/plugins/shared/inflection.ts#singularize@a356404c864f
pub fn singularize(word: &str) -> Cow<'_, str> {
    if let Some(stem) = word.strip_suffix("ies") {
        return [stem, "y"].concat().into();
    }
    if let Some(stem) = word.strip_suffix("es").filter(|stem| matches!(stem.as_bytes(), [.., b's', b's'] | [.., b'x' | b'z'] | [.., b'c' | b's', b'h'])) {
        return stem.into();
    }
    word.strip_suffix('s').filter(|stem| !stem.is_empty() && !stem.ends_with('s')).unwrap_or(word).into()
}

/// The name of a class as a path or a column holds it: `League::MatchReport` is `league_match_report`.
// port: src/extractors/plugins/ruby/schema.ts#railsUnderscore@caf7760e39d7
pub fn underscored(name: &str) -> String {
    let parted = js_regex!("([A-Z]+)([A-Z][a-z])", "g").replace(&*name.replace("::", "/"), "$1_$2");
    let parted = js_regex!(r"([a-z\d])([A-Z])", "g").replace(&*parted, "$1_$2");
    parted.replace(['-', '/'], "_").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_of_several_is_the_word_of_one() {
        let of = |words: &[&str]| words.iter().map(|word| singularize(word).into_owned()).collect::<Vec<_>>();
        assert_eq!(of(&["clubs", "categories", "ies", "matches", "boxes", "passes", "crosses"]), ["club", "category", "y", "match", "box", "pass", "cross"]);
        assert_eq!(of(&["leagues", "horses", "press", "s", "ss", "kit", ""]), ["league", "horse", "press", "s", "ss", "kit", ""]);
    }

    #[test]
    fn a_class_is_written_with_underscores() {
        let of = |names: &[&str]| names.iter().map(|name| underscored(name)).collect::<Vec<_>>();
        assert_eq!(
            of(&["MatchReport", "League::MatchReport", "FIFAClub", "Club9Kit", "a-B/c"]),
            ["match_report", "league_match_report", "fifa_club", "club9_kit", "a_b_c"]
        );
    }
}
