//! The names of types in the text of a type: `Map<string, Club[]> | null`.

use js_regex::js_regex;
use model::{is_word_byte, trim};

/// A name in the text of a type.
#[derive(Debug, PartialEq, Eq)]
pub struct TypeName<'t> {
    /// The part of the text that the name stands for, with what is around it: `Club[]`.
    pub raw: &'t str,
    pub name: &'t str,
    /// It is an argument of another type.
    pub argument: bool,
}

/// Where in the text of a type a part of it stands.
#[derive(Clone, Copy, PartialEq)]
enum Place {
    Whole,
    /// It is one of several types, `A | B`. Several in such a one, `(A | B) | C`, are taken for arguments.
    Member,
    Argument,
}

/// The names in the text of a type, each once as a type and once as an argument, without the `builtin` ones. Text that is
/// no type gives what looks like a name in it.
///
/// A list in parentheses with a name for each of its types, and a `::` that belongs to a name, are not read as such: a
/// language says so where it has them, and none that is read so far does.
// port: src/extractors/shared/type-parser.ts#parseTypeRefs@a8f220faea0e
// port: src/extractors/shared/type-parser.ts#dedup@e56272459e68
pub fn type_names<'t>(text: &'t str, builtin: &[&str]) -> Vec<TypeName<'t>> {
    let mut found = Vec::new();
    collect(trim(text), builtin, Place::Whole, &mut found);
    found
}

// port: src/extractors/shared/type-parser.ts#collectRefs@84cd308564a1
fn collect<'t>(raw: &'t str, builtin: &[&str], place: Place, found: &mut Vec<TypeName<'t>>) {
    let argument = place == Place::Argument;
    let add = |name: &'t str, found: &mut Vec<TypeName<'t>>| {
        let known = found.iter().any(|known| known.name == name && known.argument == argument);
        if is_identifier(name) && !builtin.contains(&name) && !known {
            found.push(TypeName { raw, name, argument });
        }
    };
    let text = undecorated(raw);
    let parts = split(text, &['|', '&']);
    if parts.len() > 1 {
        let inside = if place == Place::Whole { Place::Member } else { Place::Argument };
        for part in parts {
            collect(part, builtin, inside, found);
        }
    } else if let Some((name, arguments)) = generic(text) {
        add(name, found);
        for part in split(arguments, &[',']) {
            collect(part, builtin, Place::Argument, found);
        }
    } else {
        add(last_name(text), found);
    }
}

/// The type without what makes it a list, a reference or one that may be missing.
// port: src/extractors/shared/type-parser.ts#stripDecoration@67c01a9c32ec
fn undecorated(text: &str) -> &str {
    let mut text = trim(text);
    while let Some(less) = without_one(text) {
        text = trim(less);
    }
    text
}

/// The text without the first sign of that kind in the order in which they are tried. None where there is none.
fn without_one(text: &str) -> Option<&str> {
    if let Some(value) = text.starts_with("map").then(|| js_regex!(r"^map\s*\[[^\]]*\]\s*(.+)$").first_group(text)).flatten() {
        return Some(value);
    }
    const BEFORE: [&str; 7] = ["[]", "<-chan ", "chan<- ", "chan ", "::", "dyn ", "impl "];
    if let Some(rest) = BEFORE.iter().find_map(|sign| text.strip_prefix(sign)) {
        return Some(rest);
    }
    if let Some(target) = text.starts_with('&').then(|| js_regex!(r"^&(?:'\w+\s+)?(?:mut\s+)?(.+)$").first_group(text)).flatten() {
        return Some(target);
    }
    if let Some(rest) = ["mut ", "*const ", "*mut "].iter().find_map(|sign| text.strip_prefix(sign)) {
        return Some(rest);
    }
    if let Some(rest) = text.strip_prefix('*').filter(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')) {
        return Some(rest);
    }
    if let Some(rest) = text.strip_suffix('?').or_else(|| text.strip_suffix("[]")) {
        return Some(rest);
    }
    if text.ends_with(['*', '&']) {
        return Some(text.trim_end_matches(['*', '&']));
    }
    text.strip_prefix('(').and_then(|rest| rest.strip_suffix(')')).filter(|inner| is_balanced(inner))
}

/// `Name<arguments>` or `Name[arguments]`, with nothing behind it: the name and the arguments.
// port: src/extractors/shared/type-parser.ts#matchGeneric@3753db6bf0b3
// port: src/extractors/shared/type-parser.ts#firstUnescapedOpen@b19a172ec948
// port: src/extractors/shared/type-parser.ts#matchClose@7ef53ba755b4
fn generic(text: &str) -> Option<(&str, &str)> {
    let open = text.find(['<', '['])?;
    let (opener, closer) = if text.as_bytes()[open] == b'<' { (b'<', b'>') } else { (b'[', b']') };
    let mut depth = 0;
    let close = text.bytes().enumerate().skip(open).find_map(|(at, byte)| {
        depth += i32::from(byte == opener) - i32::from(byte == closer);
        (depth == 0).then_some(at)
    })?;
    trim(&text[close + 1..]).is_empty().then(|| (trim(&text[..open]), trim(&text[open + 1..close])))
}

/// The parts between the separators that stand in no bracket, without the blank ones.
// port: src/extractors/shared/type-parser.ts#splitTopLevel@20ed5aff2df7
fn split<'t>(text: &'t str, separators: &[char]) -> Vec<&'t str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut depth = 0;
    for (at, sign) in text.char_indices() {
        match sign {
            '(' | '[' | '{' | '<' => depth += 1,
            ')' | ']' | '}' | '>' => depth -= 1,
            _ if depth == 0 && separators.contains(&sign) => {
                parts.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts.into_iter().map(trim).filter(|part| !part.is_empty()).collect()
}

// port: src/extractors/shared/type-parser.ts#bracketsBalanced@02af504f1b4c
fn is_balanced(text: &str) -> bool {
    let mut depth = 0;
    for byte in text.bytes() {
        depth += i32::from(matches!(byte, b'(' | b'<' | b'[' | b'{')) - i32::from(matches!(byte, b')' | b'>' | b']' | b'}'));
        if depth < 0 {
            return false;
        }
    }
    depth == 0
}

// port: src/extractors/shared/type-parser.ts#isIdentifier@aab1b91b0c65
// port: src/extractors/shared/type-parser.ts#IDENT_RE@738d39a44a40
fn is_identifier(text: &str) -> bool {
    js_regex!(r"^[\p{ID_Start}_$][\p{ID_Continue}$]*$", "u").test(text)
}

/// `Club` of `com.example.Club`, up to what is no part of a name.
// port: src/extractors/shared/type-parser.ts#lastIdent@329fc6203a9a
fn last_name(text: &str) -> &str {
    let last = text.rsplit('.').next().unwrap_or(text);
    if last.bytes().all(is_word_byte) {
        return last;
    }
    let end = js_regex!(r"[^\p{ID_Continue}$].*$", "u").exec(last, 0).map_or(last.len(), |found| found.start());
    trim(&last[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names of a type, an argument with a `<` before it.
    fn names(text: &str) -> Vec<String> {
        type_names(text, &["string", "null"]).iter().map(|found| format!("{}{}", if found.argument { "<" } else { "" }, found.name)).collect()
    }

    #[test]
    fn a_type_is_named_without_its_decoration() {
        for text in [
            "Club",
            " Club ",
            "Club?",
            "Club[]",
            "Club[][]?",
            "[]Club",
            "[][]Club",
            "*Club",
            "Club*",
            "Club **",
            "Club&",
            "&Club",
            "&mut Club",
            "&'a mut Club",
            "&'a Club",
            "mut Club",
            "*const Club",
            "*mut Club",
            "dyn Club",
            "impl Club",
            "chan Club",
            "<-chan Club",
            "chan<- Club",
            "map[string]Club",
            "map [ string ] []*Club",
            "::Club",
            "(Club)",
            "((Club)?)",
            "com.example.Club",
            "league.Club!",
        ] {
            assert_eq!(names(text), ["Club"], "{text}");
        }
        assert_eq!(names("::league::Club"), ["league"]);
    }

    #[test]
    fn a_type_of_several_names_each() {
        assert_eq!(names("Club | Player | null"), ["Club", "Player"]);
        assert_eq!(names("Club & Named & Club"), ["Club", "Named"]);
        assert_eq!(names("Map<string, Club | Player[]>"), ["Map", "<Club", "<Player"]);
        assert_eq!(names("Dict[Club, List[Club]]"), ["Dict", "<Club", "<List"]);
        assert_eq!(names("List<Club> | Club"), ["List", "<Club", "Club"]);
        assert_eq!(names("(Club | Player) | Coach"), ["<Club", "<Player", "Coach"]);
        assert_eq!(names("Club | (Player & Coach)[]"), ["Club", "<Player", "<Coach"]);
        assert_eq!(names("(Club | Player)[]"), ["Club", "Player"]);
        assert_eq!(names("Club | List<Player>"), ["Club", "List", "<Player"]);
        assert_eq!(names("(Club, Player)"), ["Club"]);
        assert_eq!(names("league.Map<Club>"), ["<Club"]);
    }

    #[test]
    fn what_is_no_type_gives_what_looks_like_a_name() {
        for text in ["", "  ", "string", "9", "()", "[Club!", "[Club]!", "*", "{ goal: 1 }", "<>", "Club!\nPlayer"] {
            assert_eq!(names(text), [""; 0], "{text}");
        }
        assert_eq!(names("[Club!]"), ["<Club"]);
        assert_eq!(names("Club goal"), ["Club"]);
        assert_eq!(names("Clubé"), ["Clubé"]);
        assert_eq!(names("map[string]"), ["map"]);
        assert_eq!(names("Club\u{2028}a b"), ["Club"]);
        assert_eq!(names("$Club"), ["$Club"]);
    }

    #[test]
    fn a_name_goes_with_the_part_it_stands_for() {
        let found = type_names("Player? | [Club!]", &[]);
        assert_eq!(found, [TypeName { raw: "Player?", name: "Player", argument: false }, TypeName { raw: "Club!", name: "Club", argument: true }]);
        assert_eq!(type_names(" Club? ", &[])[0].raw, "Club?");
    }
}
