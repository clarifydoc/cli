//! How a type is written: names, arguments and the white space of JavaScript's patterns.

use crate::{split_top_level, Split, Tail};
use model::{is_space, trim, LINE_ENDS};
use std::borrow::Cow;

/// `\w`.
pub fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `/^[A-Za-z_]\w*$/`.
pub fn is_name(text: &str) -> bool {
    text.starts_with(|first: char| !first.is_ascii_digit()) && text.chars().all(is_word)
}

/// `/^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/`.
pub fn is_name_path(text: &str) -> bool {
    text.split("::").all(is_name)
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

/// `text.replace(/<.*$/, "")`: a type without its arguments. The point takes no line end and `$` is the end of the text, so
/// what goes begins with a `<` that has none behind it.
pub fn before_angles(text: &str) -> &str {
    let last_line = text.rfind(model::LINE_ENDS).unwrap_or(0);
    text[last_line..].find('<').map_or(text, |at| &text[..last_line + at])
}

/// What stands before the first separator, or all of it.
pub fn first_part(text: &str, separator: char) -> &str {
    text.split(separator).next().unwrap_or(text)
}

/// Whether a text is `part` or ends in it behind a separator: `com.league.Club` in `league.Club`, and not in `eague.Club`.
pub fn ends_with_part(text: &str, part: &str, separator: &str) -> bool {
    text.strip_suffix(part).is_some_and(|before| before.is_empty() || before.ends_with(separator))
}

/// `/^[A-Za-z_][\w.]*$/`: names with dots anywhere behind the first letter.
pub fn is_dotted_name(text: &str) -> bool {
    text.starts_with(|first: char| first != '.' && !first.is_ascii_digit()) && text.chars().all(|c| is_word(c) || c == '.')
}

/// `text[0].toUpperCase() + text.slice(1)`. JavaScript takes half of a letter outside its 16 bits, which has no upper case.
pub fn upper_first(text: &str) -> String {
    let mut rest = text.chars();
    match rest.next() {
        Some(first) if first.len_utf16() == 1 => first.to_uppercase().chain(rest).collect(),
        _ => text.to_owned(),
    }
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

/// The text without its spaces; the text itself where it has none.
pub fn without_spaces(text: &str) -> Cow<'_, str> {
    if text.contains(is_space) {
        Cow::Owned(text.chars().filter(|c| !is_space(*c)).collect())
    } else {
        Cow::Borrowed(text)
    }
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

/// Where the round bracket ends that opens at `open`. No other bracket and no string counts: a text with strings is handed in
/// with these blanked.
// port: src/extractors/plugins/shared/text-scan.ts#matchingParen@a2cacbbea5a6
pub fn matching_paren(text: &str, open: usize) -> Option<usize> {
    closing_bracket(text, open, (b'(', b')'))
}

/// Where the depth of the brackets of one kind is back at none, from `from` on.
pub fn closing_bracket(text: &str, from: usize, (opens, closes): (u8, u8)) -> Option<usize> {
    let mut depth = 0i32;
    text.bytes().enumerate().skip(from).find_map(|(at, c)| {
        if c == opens {
            depth += 1;
        } else if c == closes {
            depth -= 1;
            return (depth == 0).then_some(at);
        }
        None
    })
}

/// `written.split(/\.|::/).pop()`.
pub fn last_step(path: &str) -> &str {
    let (mut start, mut at) = (0, 0);
    while let Some(next) = path[at..].find(['.', ':']) {
        at += next;
        let parts = path[at..].starts_with('.') || path[at..].starts_with("::");
        at += if path[at..].starts_with("::") { 2 } else { 1 };
        if parts {
            start = at;
        }
    }
    &path[start..]
}

/// Where the last separator of a path begins. One of a single byte is looked for from behind without a searcher.
fn last_separator(path: &str, separator: &str) -> Option<usize> {
    match separator.as_bytes() {
        [byte] => path.bytes().rposition(|at| at == *byte),
        _ => path.rfind(separator),
    }
}

/// What stands behind the last separator of a path, or all of a path without one. The separator is looked for from behind:
/// `written.slice(written.lastIndexOf(separator) + separator.length)`. For one of a single character that is
/// `written.split(separator).pop()` too; where TypeScript splits at `::` take [`last_part`], and for a name that `.` and `::`
/// part alike [`last_step`].
// port: src/extractors/plugins/sql/routine-dispatch.ts#bareOf@903afd87d8d7
pub fn after_last<'t>(path: &'t str, separator: &str) -> &'t str {
    last_separator(path, separator).map_or(path, |at| &path[at + separator.len()..])
}

/// What stands before the last separator of a path, or nothing for a path without one.
pub fn before_last<'t>(path: &'t str, separator: &str) -> &'t str {
    last_separator(path, separator).map_or("", |at| &path[..at])
}

/// What stands before and behind the last `::` of a path, as `split("::")` finds it from the front: of `League:::Club` that is
/// `League` and `:Club`, where a look from behind gives `League:` and `Club`.
pub fn cut_path(path: &str) -> Option<(&str, &str)> {
    let last = path.rfind("::")?;
    // The colons right before it pair up from the first one on.
    let before = path[..last].bytes().rev().take_while(|c| *c == b':').count();
    let at = last - before % 2;
    Some((&path[..at], &path[at + 2..]))
}

/// `path.split("::").pop()`.
pub fn last_part(path: &str) -> &str {
    cut_path(path).map_or(path, |(_, last)| last)
}

/// `path.split("::")` without its last parts, joined again: all of `League::Cup::Club`, then `League::Cup`, then `League`.
pub fn fronts(path: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(path), |path| cut_path(path).map(|(front, _)| front))
}

/// Where the bracket at `open` ends, of `()`, `[]` and `{}` together. Text between two of the same of `quotes` is passed over.
// port: src/extractors/plugins/shared/text-scan.ts#matchingBracket@c5eb58ac48ef
pub fn matching_bracket(text: &str, open: usize, quotes: &str) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote = None;
    let mut escaped = false;
    for (at, c) in text.bytes().enumerate().skip(open) {
        if let Some(end) = quote {
            quote = quote.filter(|_| escaped || c != end);
            escaped = !escaped && c == b'\\';
            continue;
        }
        match c {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ if quotes.as_bytes().contains(&c) => quote = Some(c),
            _ => {}
        }
    }
    None
}

/// `Task<Player>` is `Player` where `Task` is one of these types for a result that comes later; another type stays as it is
/// written. A star (`*Result`) names every type that ends so.
// port: src/extractors/shared/awaited-type.ts#awaitedType@c1bbe0dcd7df
pub fn awaited_type<'t, 's>(written: &'t str, mut async_types: impl Iterator<Item = &'s str>) -> &'t str {
    let Some(open) = written.find(['<', '[']).filter(|open| *open > 0) else { return written };
    let close = if written.as_bytes()[open] == b'<' { '>' } else { ']' };
    // The bracket that opens is not the one that closes, so a text that ends in that one is longer.
    let Some(body) = written[open + 1..].strip_suffix(close) else { return written };
    let name = last_step(trim(&written[..open]));
    let is_async = |stated: &str| match stated.strip_prefix('*') {
        Some(ending) => name.ends_with(ending),
        None => stated == name,
    };
    if !async_types.any(is_async) {
        return written;
    }
    let mut depth = 0;
    let first = body.find(|c| {
        match c {
            '<' | '(' | '[' => depth += 1,
            '>' | ')' | ']' => depth -= 1,
            _ => {}
        }
        c == ',' && depth == 0
    });
    trim(first.map_or(body, |end| &body[..end]))
}

/// An argument without its bound: `? extends Club`, `out Club`.
fn unbounded(argument: &str) -> &str {
    let bound = argument.strip_prefix('?').map(trim_start).and_then(|rest| after_word(rest, "extends").or_else(|| after_word(rest, "super")));
    let argument = bound.unwrap_or(argument);
    trim(after_word(argument, "out").or_else(|| after_word(argument, "in")).unwrap_or(argument))
}

/// A type as it is written: its name without the path before it, and its arguments without a bound (`? extends Club`, `out
/// Club`: `Club`). An array is a `[]` of what it holds. Nothing where an argument is left open (`?`, `*`) and for what is not
/// one name with arguments.
// port: src/extractors/plugins/shared/element-chain.ts#genericParts@24163d457e45
pub fn generic_parts(text: &str) -> Option<(&str, Vec<&str>)> {
    let t = trim(text);
    let t = t.strip_suffix('?').unwrap_or(t);
    let t = ["final", "out", "in"].iter().find_map(|word| after_word(t, word)).unwrap_or(t);
    let without_path = |name| is_dotted_name(name).then(|| name.rsplit('.').next().unwrap_or(name));
    let Some(open) = t.find('<') else {
        return match t.strip_suffix("[]").filter(|held| !held.is_empty() && !held.contains(LINE_ENDS)) {
            Some(held) => Some(("[]", vec![trim(held)])),
            None => Some((without_path(t)?, Vec::new())),
        };
    };
    let inner = t[open + 1..].strip_suffix('>')?;
    let name = without_path(trim(&t[..open]))?;
    let arguments: Vec<&str> = split_type_args(inner).into_iter().map(unbounded).collect();
    (!arguments.iter().any(|argument| matches!(*argument, "?" | "*"))).then_some((name, arguments))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_letter_becomes_an_upper_one() {
        for (text, upper) in [("search", "Search"), ("", ""), ("Search", "Search"), ("ölstand", "Ölstand"), ("ßa", "SSa"), ("\u{10428}a", "\u{10428}a")] {
            assert_eq!(upper_first(text), upper);
        }
    }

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
    fn a_type_without_its_arguments_is_as_the_pattern_leaves_it() {
        let arguments = js_regex::js_regex!(r"<.*$");
        for written in ["Match", "Match<Club>", "Kit<a>.Bag<b>", "Kit<a\nb>", "Kit<a\n[b]<c>", "Kit\u{2028}<é>", "<\r", "<", "a\u{2029}", "\n<a", ""] {
            assert_eq!(before_angles(written), arguments.replace(written, ""), "{written:?}");
        }
    }

    #[test]
    fn a_text_ends_with_whole_parts() {
        let ends = |text, part| ends_with_part(text, part, "::");
        assert!(ends("league::Club", "Club") && ends("Club", "Club") && ends("a::league::Club", "league::Club"));
        assert!(!ends("league::MyClub", "Club") && !ends("league:Club", "Club") && !ends("Club", "league::Club"));
        assert!(ends_with_part("", "", "/") && ends_with_part("club/", "", "/") && !ends_with_part("club", "", "/"), "no part at all");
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

    #[test]
    fn a_bracket_ends_where_its_own_depth_does() {
        assert_eq!(matching_paren("wash(kit(1), [", 4), None);
        assert_eq!(matching_paren("wash(kit(1), [)", 4), Some(14), "a square bracket does not count");
        assert_eq!(matching_paren("wash(kit(1))", 8), Some(10));
        assert_eq!(matching_paren("a) b (c)", 0), None, "one that closes more than was open is never made good");
        assert_eq!(closing_bracket("kits[at[0]]", 4, (b'[', b']')), Some(10));
    }

    #[test]
    fn the_last_step_of_a_path_is_behind_a_dot_or_two_colons() {
        let last = ["league.Club", "league::kit::Shirt", "Club", "a:b", "a:::b", "a:b.c", "a.", ""].map(last_step);
        assert_eq!(last, ["Club", "Shirt", "Club", "a:b", ":b", "c", "", ""]);
    }

    #[test]
    fn a_path_is_parted_at_two_colons_from_its_front() {
        // What `split("::").pop()` gives, and `parts.slice(0, i).join("::")` from the longest on.
        let paths = [
            ("League::Cup::Club", "Club", &["League::Cup::Club", "League::Cup", "League"][..]),
            ("League:::Club", ":Club", &["League:::Club", "League"]),
            ("League::::Club", "Club", &["League::::Club", "League::", "League"]),
            ("League:::Cup::Club", "Club", &["League:::Cup::Club", "League:::Cup", "League"]),
            ("League:::::Club", ":Club", &["League:::::Club", "League::", "League"]),
            ("::Club", "Club", &["::Club", ""]),
            (":::Club", ":Club", &[":::Club", ""]),
            ("League::", "", &["League::", "League"]),
            ("League:::", ":", &["League:::", "League"]),
            ("League:Club", "League:Club", &["League:Club"]),
            ("", "", &[""]),
        ];
        for (path, last, all) in paths {
            assert_eq!((last_part(path), &fronts(path).collect::<Vec<_>>()[..]), (last, all), "{path}");
        }
        assert_eq!([cut_path("League:::Club"), cut_path("Club")], [Some(("League", ":Club")), None]);
    }

    #[test]
    fn a_path_is_cut_at_its_last_separator() {
        let cut = |path: &'static str, separator| (before_last(path, separator), after_last(path, separator));
        assert_eq!([cut("league.Club.play", "."), cut(".play", "."), cut("Club.", ".")], [("league.Club", "play"), ("", "play"), ("Club", "")]);
        assert_eq!([cut("league::kit::Shirt", "::"), cut("a:::b", "::")], [("league::kit", "Shirt"), ("a:", "b")]);
        assert_eq!([cut("Club", "."), cut("Club", "::"), cut("", ".")], [("", "Club"), ("", "Club"), ("", "")]);
    }

    #[test]
    fn a_text_goes_without_its_spaces() {
        assert_eq!(["Map<Club, \t Boot>\n", "\u{a0}Clüb\u{2028}", " ", ""].map(without_spaces), ["Map<Club,Boot>", "Clüb", "", ""]);
        assert!(matches!(without_spaces("Club"), Cow::Borrowed("Club")));
    }

    #[test]
    fn brackets_and_quotes_are_passed_over() {
        let of = |text: &str, quotes| matching_bracket(text, text.find('(').unwrap(), quotes);
        assert_eq!([of("wash(a[0], {b}).", "\""), of(r#"w(")\"(" )"#, "\""), of("w((a)", "")], [Some(14), Some(9), None]);
        assert_eq!([of("w(\")\")", ""), of("w('\"', ')')", "\"'"), of("w('\\')", "'")], [Some(3), Some(10), None]);
    }

    #[test]
    fn a_later_result_is_its_first_argument() {
        let types = || ["Task", "*Result"].into_iter();
        assert_eq!(awaited_type("league.Task[ Map[A, B] , C]", types()), "Map[A, B]");
        assert_eq!([awaited_type("Task<Player>?", types()), awaited_type("Club<Player>", types())], ["Task<Player>?", "Club<Player>"]);
    }

    #[test]
    fn a_generic_type_has_a_name_and_arguments() {
        assert_eq!(generic_parts(" final league.Map<? extends Kit, out List<Club>>?"), Some(("Map", vec!["Kit", "List<Club>"])));
        assert_eq!(
            [generic_parts("Kit []"), generic_parts("cup.Kit"), generic_parts("Kit<>")],
            [Some(("[]", vec!["Kit"])), Some(("Kit", vec![])), Some(("Kit", vec![]))]
        );
        assert_eq!([generic_parts("List<?>"), generic_parts("Map<Kit, *>"), generic_parts("List<Kit> x"), generic_parts("a b<Kit>")], [None, None, None, None]);
    }
}
