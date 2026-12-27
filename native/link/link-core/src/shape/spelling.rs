//! The questions about the text of a name, walked by hand: each stands beside the pattern it takes the place of, and a
//! test holds the two against each other. They are asked once for each different name, `binds_name` for each parameter.

use crate::Res;

/// `/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\](?:\.[A-Za-z_$][\w$]*)?)$/`: a member or an element of a map.
pub(super) const MAP_CALL: u16 = 1;
/// `/^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/`: a member further down.
pub(super) const DEEP_MEMBER_CALL: u16 = 1 << 1;
/// `/^[A-Za-z_$][\w$]*\[\](?:\.(.+))?$/`: an element of a record.
pub(super) const RECORD_CALL: u16 = 1 << 2;
/// The name writes a `<`.
pub(super) const HAS_ANGLE: u16 = 1 << 3;
/// The last name of a dotted one is declared nowhere.
pub(super) const NOTHING_DECLARED: u16 = 1 << 4;
/// `dotted_leaf` stops at this name.
pub(super) const LEAF_STOPS: u16 = 1 << 5;
/// `/^new\s/i`.
pub(super) const NEW_WORD: u16 = 1 << 6;
/// `/^[A-Z]\w*$/` of the first part.
pub(super) const CLASS_HEAD: u16 = 1 << 7;
/// The first part writes `::`.
pub(crate) const HAS_COLONS: u16 = 1 << 8;

/// Where the name `[A-Za-z_$][\w$]*` that begins at `from` ends; `from` where none does.
fn name_end(text: &[u8], from: usize) -> usize {
    let starts = |b: u8| b.is_ascii_alphabetic() || b == b'_' || b == b'$';
    match text.get(from) {
        Some(first) if starts(*first) => from + 1 + text[from + 1..].iter().take_while(|b| starts(**b) || b.is_ascii_digit()).count(),
        _ => from,
    }
}

/// What a name has behind its owner and a dot: `rank` of `Table.rank` for `Table`.
pub(crate) fn behind<'t>(name: &'t str, owner: &str) -> Option<&'t str> {
    name.strip_prefix(owner)?.strip_prefix('.')
}

/// Whether the path is `tail` or ends in it behind a separator.
pub(crate) fn ends_at(path: &str, tail: &str, separator: &str) -> bool {
    path.strip_suffix(tail).is_some_and(|before| before.is_empty() || before.ends_with(separator))
}

/// Whether the path is `head` or goes on from it with a separator.
pub(crate) fn begins_at(path: &str, head: &str, separator: &str) -> bool {
    path.strip_prefix(head).is_some_and(|rest| rest.is_empty() || rest.starts_with(separator))
}

/// What stands before the last name of a path that has a separator there.
pub(crate) fn before<'p>(path: &'p str, separator: &str, leaf: &str) -> Option<&'p str> {
    path.strip_suffix(leaf)?.strip_suffix(separator)
}

/// `name.includes("@L")`. Asked of every name that is found, so the usual answer looks for one character.
pub(crate) fn names_twin(name: &str) -> bool {
    name.contains('@') && name.contains("@L")
}

/// `/^[A-Za-z_$][\w$]*$/`.
pub(crate) fn is_plain_name(text: &str) -> bool {
    !text.is_empty() && name_end(text.as_bytes(), 0) == text.len()
}

/// `RECORD_CALL.exec`: the record, and what follows `[].`.
pub(super) fn record_call_parts(text: &str) -> Option<(&str, Option<&str>)> {
    let end = name_end(text.as_bytes(), 0);
    let rest = text[end..].strip_prefix("[]").filter(|_| end > 0)?;
    if rest.is_empty() {
        return Some((&text[..end], None));
    }
    let member = rest.strip_prefix('.').filter(|member| !member.is_empty() && !member.contains(model::LINE_ENDS))?;
    Some((&text[..end], Some(member)))
}

/// Which of `MAP_CALL`, `DEEP_MEMBER_CALL` and `RECORD_CALL` match.
pub(super) fn call_forms(text: &str) -> u16 {
    if let Some((_, member)) = record_call_parts(text) {
        return if member.is_none_or(is_plain_name) { RECORD_CALL | MAP_CALL } else { RECORD_CALL };
    }
    let mut parts = 0;
    for part in text.split('.') {
        if !is_plain_name(part) {
            return 0;
        }
        parts += 1;
    }
    match parts {
        1 => 0,
        2 => MAP_CALL,
        _ => DEEP_MEMBER_CALL,
    }
}

/// `/^new\s/i`.
pub(super) fn spells_new(text: &str) -> bool {
    text.get(..3).is_some_and(|word| word.eq_ignore_ascii_case("new")) && text[3..].starts_with(model::is_space)
}

/// The name after the last dot. Its `null` for a name without one is an answer; the brackets of a chain and a last name
/// that is no plain one are stops.
// port: src/core/symbol-linker.ts#dottedLeaf@1dbf74bcf719
pub(super) fn dotted_leaf(name: &str) -> Res<Option<&str>> {
    let first = name.chars().next().map_or(0, char::len_utf8);
    for (at, c) in name[first..].char_indices().rev() {
        never!(matches!(c, ')' | ']' | '}'), 12776);
        never!(matches!(c, '(' | '[' | '{'), 12777);
        if c == '.' {
            let leaf = &name[first + at + 1..];
            never!(!is_plain_name(leaf), 12780);
            return Ok(Some(leaf));
        }
    }
    Ok(None)
}

/// Whether the pattern of a destructured parameter (`{ park: go }`) binds the name. TypeScript makes a pattern from each
/// name: `(?:^|[{[,]|:|\.\.\.)\s*name\s*(?:$|[}\],=])`.
// port: src/core/symbol-linker.ts#bindsName@5f7fd4efa87d
pub(crate) fn binds_name(pattern: &str, name: &str) -> bool {
    let begins = |before: &str| before.is_empty() || before.ends_with(['{', '[', ',', ':']) || before.ends_with("...");
    let ends = |after: &str| after.is_empty() || after.starts_with(['}', ']', ',', '=']);
    // Every place counts, those inside another one too (`aa` twice in `aaa`), which `match_indices` leaves out.
    let mut from = 0;
    while let Some(found) = pattern[from..].find(name) {
        let at = from + found;
        if begins(pattern[..at].trim_end_matches(model::is_space)) && ends(pattern[at + name.len()..].trim_start_matches(model::is_space)) {
            return true;
        }
        let Some(next) = pattern[at..].chars().next() else { return false };
        from = at + next.len_utf8();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Stop;
    use js_regex::{escape, js_regex, JsRegex};

    /// All texts of up to `most` of the pieces.
    fn texts(pieces: &[&str], most: usize) -> Vec<String> {
        let mut all = vec![String::new()];
        let mut from = 0;
        for _ in 0..most {
            let to = all.len();
            for at in from..to {
                let longer: Vec<String> = pieces.iter().map(|piece| [&all[at], *piece].concat()).collect();
                all.extend(longer);
            }
            from = to;
        }
        all
    }

    #[test]
    fn the_walks_over_a_call_find_what_the_patterns_find() {
        let map = js_regex!(r"^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*)|\[\](?:\.([A-Za-z_$][\w$]*))?)$");
        let deep = js_regex!(r"^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)$");
        let record = js_regex!(r"^([A-Za-z_$][\w$]*)\[\](?:\.(.+))?$");
        let plain = js_regex!(r"^[A-Za-z_$][\w$]*$");
        let mut seen = 0;
        for text in texts(&["bay", "$_", "7", ".", "[]", "[", "\n", "\u{2028}", "é", "("], 5) {
            let form = |on: bool, form: u16| if on { form } else { 0 };
            let forms = form(map.test(&*text), MAP_CALL) | form(deep.test(&*text), DEEP_MEMBER_CALL) | form(record.test(&*text), RECORD_CALL);
            assert_eq!(call_forms(&text), forms, "{text:?}");
            seen |= forms;
            let parts = record.exec(&*text, 0).map(|found| (found.get(1).unwrap().to_string(), found.get(2).map(str::to_string)));
            assert_eq!(record_call_parts(&text).map(|(name, member)| (name.to_string(), member.map(str::to_string))), parts, "{text:?}");
            assert_eq!(is_plain_name(&text), plain.test(&*text), "{text:?}");
        }
        assert_eq!(seen, MAP_CALL | DEEP_MEMBER_CALL | RECORD_CALL);
        assert_eq!(call_forms("bays[].park()\n.leave"), 0, "`.` ends at the end of a line");
        assert_eq!(call_forms(".park"), 0);
    }

    #[test]
    fn the_word_new_is_what_the_pattern_finds() {
        let new = js_regex!(r"^new\s", "i");
        for text in texts(&["new", "NeW", "N", "e", "w", " ", "\u{feff}", "\u{85}", "\u{a0}", "é"], 4) {
            assert_eq!(spells_new(&text), new.test(&*text), "{text:?}");
        }
        assert!(spells_new("New Car") && !spells_new("newCar"));
    }

    #[test]
    fn a_pattern_binds_the_names_that_the_regular_expression_finds() {
        for name in ["go", "gogo", "$go", "ö", "a+b", ""] {
            let bound = JsRegex::new(&[r"(?:^|[{\[,]|:|\.\.\.)\s*", &escape(name), r"\s*(?:$|[}\],=])"].concat(), "").unwrap();
            let mut found = 0;
            for pattern in texts(&["go", "$", name, "{", "...", ",", ":", " ", "\u{85}", "}", "="], 4) {
                assert_eq!(binds_name(&pattern, name), bound.test(&*pattern), "{name:?} in {pattern:?}");
                found += u32::from(binds_name(&pattern, name));
            }
            assert!(found > 0, "{name:?}");
        }
        assert!(binds_name("{ park: go, ...rest }", "go") && binds_name("{ park: go, ...rest }", "rest"));
        assert!(!binds_name("{ park: go }", "park"), "the key is no name");
    }

    #[test]
    fn the_last_name_stands_behind_the_last_dot() {
        assert_eq!(dotted_leaf("garage.bay.park"), Ok(Some("park")));
        assert_eq!(dotted_leaf("bays[].park"), Ok(Some("park")), "brackets before the dot are not looked at");
        assert_eq!([dotted_leaf("park"), dotted_leaf(".park"), dotted_leaf("")], [Ok(None); 3], "a dot in the first place counts for none");
        let stop = |line| Err(Stop::Outside(("symbol-linker", line)));
        assert_eq!(dotted_leaf("garage.bay(1)"), stop(12776));
        assert_eq!(dotted_leaf("garage.bay("), stop(12777));
        assert_eq!([dotted_leaf("garage."), dotted_leaf("garage.7"), dotted_leaf("garage.a::b")], [stop(12780); 3]);
    }
}
