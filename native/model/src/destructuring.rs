//! A destructuring parameter as it is written, which is its name in the facts (`src/extractors/shared/destructuring.ts`).

use crate::{is_word, trim};

/// The properties that an object pattern takes at its top, in order, each with the local that it binds; `None` for one that
/// is taken apart further. Empty for what is no object pattern. A name that comes twice stands where it came first and
/// binds what came last.
// port: src/extractors/shared/destructuring.ts#destructuredProps@26587980f213
pub fn destructured_props(pattern: &str) -> Vec<(&str, Option<&str>)> {
    let mut out: Vec<(&str, Option<&str>)> = Vec::new();
    let Some(body) = trim(pattern).strip_prefix('{') else { return out };
    for part in pattern_parts(body).unwrap_or_default().into_iter().map(trim) {
        if part.is_empty() || part.starts_with("...") {
            continue;
        }
        let (colon, eq) = (top_level_index(part, ':'), top_level_index(part, '='));
        let (key, bound) = match colon {
            Some(colon) if eq.is_none_or(|eq| colon < eq) => {
                let bound = without_default(&part[colon + 1..]);
                (unquoted(trim(&part[..colon])), is_identifier(bound).then_some(bound))
            }
            _ => {
                let key = without_default(part);
                (if is_identifier(key) { key } else { "" }, Some(key))
            }
        };
        if key.is_empty() {
            continue;
        }
        match out.iter_mut().find(|(known, _)| *known == key) {
            Some(known) => known.1 = bound,
            None => out.push((key, bound)),
        }
    }
    out
}

/// The properties that an object pattern takes apart as an array, each with the locals that it binds by their places:
/// `{ pair: [club, , setClub] }`. `None` for a hole, for the rest and for an element that is taken apart further. As in
/// [`destructured_props`] a name that comes twice keeps its first place and its last locals.
// port: src/extractors/shared/destructuring.ts#destructuredArrayProps@bdc77c5a61ee
pub fn destructured_array_props(pattern: &str) -> Vec<(&str, Vec<Option<&str>>)> {
    let mut out: Vec<(&str, Vec<Option<&str>>)> = Vec::new();
    let Some(body) = trim(pattern).strip_prefix('{') else { return out };
    for part in pattern_parts(body).unwrap_or_default().into_iter().map(trim) {
        let Some(colon) = top_level_index(part, ':').filter(|_| !part.starts_with("...")) else { continue };
        let key = unquoted(trim(&part[..colon]));
        let Some(elements) = trim(&part[colon + 1..]).strip_prefix('[').and_then(pattern_parts).filter(|_| !key.is_empty()) else { continue };
        let locals = elements.into_iter().map(without_default).map(|local| is_identifier(local).then_some(local)).collect();
        match out.iter_mut().find(|(known, _)| *known == key) {
            Some(known) => known.1 = locals,
            None => out.push((key, locals)),
        }
    }
    out
}

/// The local that takes what an object pattern does not name: `others` of `{ club, ...others }`.
// port: src/extractors/shared/destructuring.ts#destructuredRest@737fc9aaed36
pub fn destructured_rest(pattern: &str) -> Option<&str> {
    let body = trim(pattern).strip_prefix('{')?;
    pattern_parts(body)?.into_iter().find_map(|part| trim(part).strip_prefix("...").map(trim).filter(|rest| is_identifier(rest)))
}

/// The names that a pattern binds, those of the patterns in it too. None of them is a key that it reads (`{ refresh: again }`
/// binds `again`) or a name of a default (`{ onSave = noop }` binds `onSave`). `None` for what is no pattern of an object or
/// of an array of this shape.
// port: src/extractors/shared/destructuring.ts#patternBindings@d6b082bee54f
pub fn pattern_bindings(pattern: &str) -> Option<Vec<&str>> {
    let mut out = Vec::new();
    // The parts that are still to be read, the next one last, each with whether it stands in an object.
    let mut parts = parts_of(trim(pattern))?;
    while let Some((part, in_object)) = parts.pop() {
        let target = if in_object && !part.starts_with("...") { value_of(part)? } else { part };
        let bound = without_default(target.strip_prefix("...").unwrap_or(target));
        if is_identifier(bound) {
            out.push(bound);
        } else {
            parts.extend(parts_of(bound)?);
        }
    }
    Some(out)
}

/// The parts of a pattern that are not blank, the last one first, each with whether it is one of an object.
fn parts_of(pattern: &str) -> Option<Vec<(&str, bool)>> {
    let body = pattern.strip_prefix(['{', '['])?;
    let parts = pattern_parts(body)?;
    Some(parts.into_iter().rev().map(trim).filter(|part| !part.is_empty()).map(|part| (part, pattern.starts_with('{'))).collect())
}

/// What a property of an object pattern binds: the property itself where it has no key (`club = home`).
fn value_of(part: &str) -> Option<&str> {
    let Some(colon) = top_level_index(part, ':').filter(|colon| top_level_index(part, '=').is_none_or(|eq| *colon < eq)) else { return Some(part) };
    is_property_key(trim(&part[..colon])).then(|| trim(&part[colon + 1..]))
}

/// A name, a string, a number or a key in brackets.
// port: src/extractors/shared/destructuring.ts#PROPERTY_KEY@1f288648fc19
fn is_property_key(key: &str) -> bool {
    let within = |open, close| key.strip_prefix(open)?.strip_suffix(close);
    is_identifier(key)
        || within('"', '"').is_some_and(|text: &str| !text.contains('"'))
        || within('\'', '\'').is_some_and(|text: &str| !text.contains('\''))
        || (!key.is_empty() && key.bytes().all(|byte| byte.is_ascii_digit()))
        || within('[', ']').is_some_and(|text: &str| !text.is_empty() && !text.contains(crate::LINE_ENDS))
}

/// `/^[A-Za-z_$][\w$]*$/`: a name of JavaScript.
pub fn is_identifier(text: &str) -> bool {
    text.starts_with(|first: char| !first.is_ascii_digit()) && text.chars().all(|c| is_word(c) || c == '$')
}

/// `key.replace(/^(["'])(.*)\1$/, "$2")`, whose dot is no end of a line.
fn unquoted(key: &str) -> &str {
    let inner = |quote| key.strip_prefix(quote)?.strip_suffix(quote);
    inner('"').or_else(|| inner('\'')).filter(|inner| !inner.contains(['\n', '\r', '\u{2028}', '\u{2029}'])).unwrap_or(key)
}

/// An element of a pattern without its default: `onSave = () => {}` is `onSave`.
// port: src/extractors/shared/destructuring.ts#withoutDefault@fb69d90acc3e
fn without_default(element: &str) -> &str {
    trim(top_level_index(element, '=').map_or(element, |eq| &element[..eq]))
}

/// The body of a pattern, behind the bracket that opens it, cut at the commas of its top up to the bracket that closes it.
/// `None` where nothing closes it or a string in it has no end: then all of the pattern is unread. `split_top_level` reads
/// on to the end of such a text.
// port: src/extractors/shared/destructuring.ts#splitTopLevel@b14e914cf7ca
fn pattern_parts(body: &str) -> Option<Vec<&str>> {
    let (mut parts, mut depth, mut start) = (Vec::new(), 0, 0);
    let mut at = 0;
    while let Some(c) = body.as_bytes().get(at) {
        match c {
            b'"' | b'\'' | b'`' => at = closing_quote(body, at)?,
            b'{' | b'[' | b'(' => depth += 1,
            b'}' | b']' | b')' if depth == 0 => {
                parts.push(&body[start..at]);
                return Some(parts);
            }
            b'}' | b']' | b')' => depth -= 1,
            b',' if depth == 0 => {
                parts.push(&body[start..at]);
                start = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// Where the ASCII character stands outside of brackets and strings. The `=` of `=>`, `==`, `<=`, `>=` and `!=` is none.
/// `None` too where a string before it has no end.
// port: src/extractors/shared/destructuring.ts#topLevelIndex@07e466d03add
fn top_level_index(text: &str, wanted: char) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0i32, 0);
    while let Some(c) = bytes.get(at) {
        match c {
            b'"' | b'\'' | b'`' => at = closing_quote(text, at)?,
            b'{' | b'[' | b'(' => depth += 1,
            b'}' | b']' | b')' => depth -= 1,
            _ if depth == 0 && char::from(*c) == wanted => {
                let compares = || matches!(bytes.get(at + 1), Some(b'>' | b'=')) || (at > 0 && b"<>!=".contains(&bytes[at - 1]));
                if wanted != '=' || !compares() {
                    return Some(at);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// Where the string ends that the quote at `open` begins. A backslash in it means nothing.
fn closing_quote(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let length = bytes[open + 1..].iter().position(|c| *c == bytes[open])?;
    Some(open + 1 + length)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_object_pattern_takes_its_properties_and_binds_their_locals() {
        let props = destructured_props("{ table, onRemove: remove, onSave = () => {}, 'on-pick': pick, club: { id }, ...rest }");
        assert_eq!(props, [("table", Some("table")), ("onRemove", Some("remove")), ("onSave", Some("onSave")), ("on-pick", Some("pick")), ("club", None)]);
    }

    #[test]
    fn a_default_may_hold_commas_colons_and_comparisons() {
        let props = destructured_props("{ label = 'Home, away', pick: choose = (a, b) => a >= b, size = away ? 1 : 2, $kit }");
        assert_eq!(props, [("label", Some("label")), ("pick", Some("choose")), ("size", Some("size")), ("$kit", Some("$kit"))]);
    }

    #[test]
    fn a_name_that_comes_twice_keeps_its_place() {
        assert_eq!(destructured_props("{club: home, kit, club: away}"), [("club", Some("away")), ("kit", Some("kit"))]);
    }

    #[test]
    fn what_is_no_whole_object_pattern_takes_nothing() {
        for pattern in ["props", "[first, second]", "{ club", "{ club = 'home }", "{}", "{ , 9: a b, ...rest }"] {
            let props = destructured_props(pattern);
            assert_eq!(props, if pattern.contains('9') { vec![("9", None)] } else { vec![] }, "{pattern}");
        }
    }

    #[test]
    fn an_array_in_an_object_pattern_binds_by_place() {
        let props = destructured_array_props("{ pair: [club, , setClub = (a, b) => a], 'on-pick': [{ id }, ...rest] = [], kit: { size }, ...others }");
        assert_eq!(props, [("pair", vec![Some("club"), None, Some("setClub")]), ("on-pick", vec![None, None])]);
        assert_eq!(destructured_array_props("{ a: [b], c: [d], a: [e] }"), [("a", vec![Some("e")]), ("c", vec![Some("d")])]);
        for pattern in ["props", "[club]", "{ pair: [club }", "{ '': [club] }", "{ ...pair: [club] }"] {
            assert_eq!(destructured_array_props(pattern), [], "{pattern}");
        }
    }

    #[test]
    fn the_rest_of_an_object_pattern_has_a_local() {
        let rests = ["{ club, ...others }", " { ... others } ", "{ ...{ kit } }", "{ club }", "[...others]", "{ ...others"].map(destructured_rest);
        assert_eq!(rests, [Some("others"), Some("others"), None, None, None, None]);
    }

    #[test]
    fn a_key_loses_its_quotes_on_one_line_only() {
        assert_eq!(["\"on-pick\"", "'a'", "'a\"", "\"", "'a\nb'", "a"].map(unquoted), ["on-pick", "a", "'a\"", "\"", "'a\nb'", "a"]);
    }

    #[test]
    fn a_comparison_and_an_arrow_are_no_default() {
        let at = ["a => b", "a == b", "a <= b", "a != b", "a = b", "(a = b)", "'a = b", "= a", "a) = b"].map(|text| top_level_index(text, '='));
        assert_eq!(at, [None, None, None, None, Some(2), None, None, Some(0), None]);
    }

    #[test]
    fn a_pattern_binds_names_and_reads_keys() {
        assert_eq!(
            pattern_bindings("{ refresh: again, any: ...more, onSave = noop, club: { id: [first, , ...rest] }, ...others }"),
            Some(vec!["again", "more", "onSave", "first", "rest", "others"])
        );
        assert_eq!(pattern_bindings("[club = home(1, 2), { 'on-pick': pick, 11: eleven, [key(a)]: any }]"), Some(vec!["club", "pick", "eleven", "any"]));
        assert_eq!(pattern_bindings("{}"), Some(vec![]));
        for unread in ["club", "{ club", "{:keys [a b]}", "{ club.id: id }", "[a.b]", "{ 'club: id }"] {
            assert_eq!(pattern_bindings(unread), None, "{unread}");
        }
    }
}
