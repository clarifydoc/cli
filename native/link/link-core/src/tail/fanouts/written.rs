//! A type of a parameter as two declarations of one method may write it differently.

use crate::basics::names::after_last;
use js_regex::js_regex;
use link_shared::written::is_word;
use model::is_space;
use std::borrow::Cow;

/// The type without blanks, the mark that it may be null, the modifiers of its parameter, annotations and the packages before
/// its names.
// port: src/core/fanout-overloads.ts#spelled@64521ec8c553
pub(super) fn spelled(written: &str) -> Cow<'_, str> {
    if written.chars().all(is_word) {
        return Cow::Borrowed(written);
    }
    let bare = js_regex!(r"@[\w.]+(?:\([^()]*\))?", "g").replace(written, "");
    let bare = js_regex!(r"\b(?:final|const|params|this|ref|in|out|scoped|vararg|inout)\s+", "g").replace(bare.as_str(), "");
    let closed: String = bare.chars().filter(|c| !is_space(*c) && *c != '?').collect();
    Cow::Owned(js_regex!(r"\b(?:[a-z_]\w*\.)+(?=[A-Za-z_])", "g").replace(closed.as_str(), ""))
}

/// The name that the type starts with, without what qualifies it, its type arguments and the marks of an array.
// port: src/core/fanout-overloads.ts#bareType@29c9b0a5f9d8
pub(super) fn bare_type(written: &str) -> Cow<'_, str> {
    match spelled(written) {
        Cow::Borrowed(name) => Cow::Borrowed(name),
        Cow::Owned(name) => Cow::Owned(simple_name(&name).to_owned()),
    }
}

fn simple_name(spelled: &str) -> &str {
    let mut name = spelled.split(['<', '[', '(']).next().unwrap_or(spelled);
    while let Some(shorter) = ["...", "*", "&"].into_iter().find_map(|mark| name.strip_suffix(mark)) {
        name = shorter;
    }
    after_last(name, ".")
}

/// What a type parameter that is written with marks has behind its name: `[]` of `T[]`.
// port: src/core/fanout-overloads.ts#wrapping@54fefce3433b
pub(super) fn wrapping(letter: &str) -> &str {
    letter.trim_start_matches(is_word)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_is_spelled_without_what_does_not_tell_it() {
        let written =
            ["Club", "@Valid(\"a\") final List<Club>", "com.league.Club?", "in Club", "Map< String , com.example.Goal >", "League.Club", "inning Club"];
        assert_eq!(
            written.map(|written| spelled(written).into_owned()),
            ["Club", "List<Club>", "Club", "Club", "Map<String,Goal>", "League.Club", "inningClub"]
        );
    }

    #[test]
    fn a_bare_type_is_the_name_alone() {
        let written = ["Club", "League.Club<T>", "com.league.Club[]", "Club...", "const Club*&", "(Club) -> Void", "[Club]", "..", "League.Club...."];
        assert_eq!(written.map(|written| bare_type(written).into_owned()), ["Club", "Club", "Club", "Club", "Club", "", "", "", ""]);
    }

    #[test]
    fn a_letter_has_its_marks_behind_it() {
        assert_eq!(["T", "T[]", "&T", ""].map(wrapping), ["", "[]", "&T", ""]);
    }
}
