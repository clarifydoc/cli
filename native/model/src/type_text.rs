//! How a type is written: its brackets, and the names and the arguments between them.

use crate::{is_space, is_word, split_top_level, trim, trim_start, Split};

/// Where the depth of the brackets of one kind is back at none, from `from` on. Other brackets count for nothing.
// port: src/extractors/shared/type-parser.ts#matchClose@7ef53ba755b4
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

/// The text without its `<…>` groups; a `<` that nothing closes goes with everything after it.
// port: src/extractors/plugins/shared/path-utils.ts#stripAngleGroups@d6486ae35a82
pub fn strip_angle_groups(text: &str) -> String {
    let (mut out, mut depth) = (String::with_capacity(text.len()), 0usize);
    for c in text.chars() {
        match c {
            '<' => depth += 1,
            '>' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// A written supertype up to its first `<`, `[` or `(`: `Base` of `Base[T]` and of `Base(metaclass=M)`. Not trimmed.
pub fn before_brackets(written: &str) -> &str {
    written.find(['<', '[', '(']).map_or(written, |at| &written[..at])
}

/// The simple name of a supertype as written: `Base<T>`, `App.Domain.IRepo`, `\\App\\Repo\\IRepo`, `Mod::Name`, `Base(…)`. An empty
/// last part is passed over.
// port: src/core/typed-receivers.ts#bareSupertypeName@2d6bb1760c5f
pub fn bare_supertype_name(written: &str) -> &str {
    let bare = before_brackets(written);
    let parts = trim(bare).split(['\\', '.']).flat_map(|part| part.split("::"));
    parts.filter(|part| !part.is_empty()).last().unwrap_or("")
}

/// `Name<arguments>`, or `Name[arguments]` as Python writes it. The parts are trimmed.
pub struct Generic<'t> {
    pub name: &'t str,
    pub body: &'t str,
    pub brackets: bool,
}

/// The name and the arguments of a type with nothing behind them.
// port: src/extractors/shared/type-parser.ts#matchGeneric@3753db6bf0b3
// port: src/extractors/shared/type-parser.ts#firstUnescapedOpen@b19a172ec948
pub fn match_generic(text: &str) -> Option<Generic<'_>> {
    let open = text.find(['<', '['])?;
    let brackets = text[open..].starts_with('[');
    let close = closing_bracket(text, open, if brackets { (b'[', b']') } else { (b'<', b'>') })?;
    let is_whole = trim(&text[close + 1..]).is_empty();
    is_whole.then(|| Generic { name: trim(&text[..open]), body: trim(&text[open + 1..close]), brackets })
}

/// The pieces between the separators outside of all brackets, trimmed and without the empty ones.
// port: src/extractors/shared/type-parser.ts#splitTopLevel@20ed5aff2df7
pub fn split_on(text: &str, separator: char) -> Vec<&str> {
    split_top_level(text, Split { separator, brackets: "()[]{}<>", quotes: "", trim: true, drop_blank: true, ..Split::default() })
}

/// `/^[A-Za-z_][\w.]*$/`: names with dots anywhere behind the first letter.
pub fn is_dotted_name(text: &str) -> bool {
    text.starts_with(|first: char| first != '.' && !first.is_ascii_digit()) && text.chars().all(|c| is_word(c) || c == '.')
}

/// What stands behind a word and the white space that has to follow it (`readonly Club[]`: `Club[]`).
pub fn after_word<'t>(text: &'t str, word: &str) -> Option<&'t str> {
    text.strip_prefix(word).filter(|rest| rest.starts_with(is_space)).map(trim_start)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_supertype_is_called_by_its_last_name() {
        assert_eq!(["Table<Club>", "Club[]", "Base(staff)<Club>", "<Club>", "Club", ""].map(before_brackets), ["Table", "Club", "Base", "", "Club", ""]);
        for (written, name) in [
            ("Base<T>", "Base"),
            ("App.Domain.IRepo", "IRepo"),
            ("\\App\\Repo\\IRepo", "IRepo"),
            ("League::Cup.", "Cup"),
            ("league:::Cup", ":Cup"),
            ("league:: Table <Club>", " Table"),
            (" Base(metaclass=\nleague.M) ", "Base"),
            ("::", ""),
            ("", ""),
        ] {
            assert_eq!(bare_supertype_name(written), name, "{written:?}");
        }
    }

    #[test]
    fn a_type_with_arguments_ends_behind_them() {
        let parts = |text| match_generic(text).map(|generic| (generic.name, generic.body, generic.brackets));
        assert_eq!(parts("Map < Boot, List<Club> > "), Some(("Map", "Boot, List<Club>", false)));
        assert_eq!(parts("[Club[Boot]]"), Some(("", "Club[Boot]", true)));
        assert_eq!([parts("List<Club>?"), parts("List<Club"), parts("Club")], [None; 3]);
        assert_eq!(split_on("Boot, Map<Club, {a, b}>, , [Kit, Cup]", ','), ["Boot", "Map<Club, {a, b}>", "[Kit, Cup]"]);
    }
}
