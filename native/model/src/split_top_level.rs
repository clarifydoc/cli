//! A list as written, cut where no bracket is open and no string is being read (`src/extractors/shared/split-top-level.ts`).

use crate::outside::{outside, turn_of, Character, Hidden, BRACKETS};

/// What becomes of the last piece where it is empty.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tail {
    /// It stays, so `""` gives one piece.
    Keep,
    /// It goes where it is white space only.
    Blank,
}

/// How a caller writes its list. Every character named here is ASCII. Of the options of the TypeScript the ones that no
/// ported function sets are not here: `anyOf`, `stopAtCloser`, the tail `empty` and a separator of more than
/// one character.
#[derive(Clone, Copy, Debug)]
pub struct Split<'o> {
    pub separator: char,
    /// Pairs of an opening and a closing bracket: `()[]{}`.
    pub brackets: &'o str,
    /// What opens a string, whose text counts for nothing.
    pub quotes: &'o str,
    /// The quotes inside which a backslash passes over the next character.
    pub escapes: &'o str,
    /// Trims every piece.
    pub trim: bool,
    pub tail: Tail,
    /// Drops every blank piece, not only the last.
    pub drop_blank: bool,
    /// What begins a comment (`//`): the rest of its line counts for nothing. Empty where the list has none.
    pub line_comment: &'o str,
}

/// What the TypeScript takes where a caller says nothing.
impl Default for Split<'_> {
    fn default() -> Self {
        Split { separator: ',', brackets: BRACKETS, quotes: "\"'`", escapes: "", trim: false, tail: Tail::Blank, drop_blank: false, line_comment: "" }
    }
}

/// The pieces of the text between the separators where no bracket is open. A closing bracket that nothing opened counts too:
/// after it nothing is cut until one more is open. A string that nothing closes goes on to the end.
// port: src/extractors/shared/split-top-level.ts#splitTopLevel@3f64ae9d4dc8
// port: src/extractors/shared/split-top-level.ts#bracketSets@291038c0a396
pub fn split_top_level<'t>(text: &'t str, by: Split) -> Vec<&'t str> {
    split(text, by, None, false)
}

/// The same where a closing bracket that nothing opened counts for nothing (`clamp`). `character` says how long the one is that a
/// `'` opens, for a language in which another `'` is code (`charLiterals`).
pub fn split_clamped<'t>(text: &'t str, by: Split, character: Option<Character>) -> Vec<&'t str> {
    split(text, by, character, true)
}

#[inline]
fn split<'t>(text: &'t str, by: Split, character: Option<Character>, clamp: bool) -> Vec<&'t str> {
    let (mut pieces, mut start, mut depth) = (Vec::new(), 0, 0);
    let hidden = Hidden { quotes: by.quotes, escapes: by.escapes, line_comment: by.line_comment, character };
    for (at, byte) in outside(text, 0, hidden) {
        let turn = turn_of(byte, by.brackets);
        depth = if clamp { (depth + turn).max(0) } else { depth + turn };
        if turn == 0 && depth == 0 && char::from(byte) == by.separator {
            pieces.push(&text[start..at]);
            start = at + 1;
        }
    }
    pieces.push(&text[start..]);
    let blank = |piece: &str| crate::trim(piece).is_empty();
    if by.tail == Tail::Blank && pieces.last().is_some_and(|last| blank(last)) {
        pieces.pop();
    }
    pieces.retain(|piece| !(by.drop_blank && blank(piece)));
    if by.trim {
        pieces.iter_mut().for_each(|piece| *piece = crate::trim(piece));
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_is_cut_outside_of_brackets_and_strings() {
        let plain = Split::default();
        let cut = |text| split_top_level(text, plain);
        assert_eq!(cut(r#"a, f(b, c), "d,e", [1, 2]"#), ["a", " f(b, c)", r#" "d,e""#, " [1, 2]"]);
        assert_eq!(cut(r#"a, "b, c"#), ["a", r#" "b, c"#]);
        assert_eq!(cut("a), b, (c, d"), ["a), b, (c", " d"]);
        assert_eq!(split_clamped("a), b, (c, d", plain, None), ["a)", " b", " (c, d"]);
        assert_eq!(cut(""), [""; 0]);
        assert_eq!(cut("a, ,b, "), ["a", " ", "b"]);
    }

    #[test]
    fn a_caller_says_what_counts_and_what_stays() {
        let types = Split { brackets: "<>()[]", quotes: "", tail: Tail::Keep, ..Split::default() };
        assert_eq!(split_top_level("Map<K, V>, 'a, b", types), ["Map<K, V>", " 'a", " b"]);
        assert_eq!(split_top_level("", types), [""]);
        assert_eq!(split_top_level("a, , b, ", Split { trim: true, drop_blank: true, ..types }), ["a", "b"]);
        assert_eq!(split_top_level(" a , ", Split { trim: true, ..types }), ["a", ""]);
        assert_eq!(split_top_level(r"'it\'s, é' | b", Split { separator: '|', escapes: "'", trim: true, ..Split::default() }), [r"'it\'s, é'", "b"]);
        assert_eq!(split_top_level(r"'it\', b", Split::default()), [r"'it\'", " b"]);
        let commented = Split { line_comment: "//", ..Split::default() };
        assert_eq!(split_top_level("a, // b, (\nc, \"//\", d // e", commented), ["a", " // b, (\nc", " \"//\"", " d // e"]);
    }
}
