//! The signs of a text that stand outside of its strings and comments, and the bracket that closes another one.

/// Says how long the character in quotes is that a text begins with, if it begins with one.
pub type Character = fn(&str) -> Option<usize>;

/// What hides signs in a text. Every character named here is ASCII.
#[derive(Clone, Copy, Debug)]
pub struct Hidden<'o> {
    /// What opens a string, and closes it again. One that nothing closes goes on to the end.
    pub quotes: &'o str,
    /// The quotes inside which a backslash passes over the next character.
    pub escapes: &'o str,
    /// What begins a comment (`//`), up to the end of its line. Empty: there is none.
    pub line_comment: &'o str,
    /// How long the character is that a `'` opens, for a language in which another `'` is code.
    pub character: Option<Character>,
}

impl<'o> Hidden<'o> {
    /// Nothing is hidden: the text has no strings, or they do not count.
    pub const NONE: Hidden<'static> = Hidden::strings("", "");

    /// Strings in which a backslash always passes over the next character, whatever the language says of them.
    pub const ESCAPED: Hidden<'static> = Hidden::strings("\"'`", "\"'`");

    /// Strings alone.
    pub const fn strings(quotes: &'o str, escapes: &'o str) -> Self {
        Hidden { quotes, escapes, line_comment: "", character: None }
    }
}

/// The signs from `from` on that nothing hides, each with its place. The quotes themselves are not among them.
pub fn outside<'x>(text: &'x str, from: usize, by: Hidden<'x>) -> Outside<'x> {
    Outside { text, at: from, by }
}

pub struct Outside<'x> {
    text: &'x str,
    at: usize,
    by: Hidden<'x>,
}

impl Iterator for Outside<'_> {
    type Item = (usize, u8);

    #[inline]
    fn next(&mut self) -> Option<(usize, u8)> {
        let bytes = self.text.as_bytes();
        loop {
            let at = self.at;
            let byte = *bytes.get(at)?;
            self.at += 1;
            if self.by.quotes.as_bytes().contains(&byte) {
                self.pass_string(byte);
            } else if !self.by.line_comment.is_empty() && bytes[at..].starts_with(self.by.line_comment.as_bytes()) {
                self.at = bytes[at..].iter().position(|byte| *byte == b'\n').map_or(bytes.len(), |end| at + end);
            } else if let Some(length) = self.by.character.filter(|_| byte == b'\'').and_then(|length_of| length_of(&self.text[at..])) {
                self.at = at + length;
            } else {
                return Some((at, byte));
            }
        }
    }
}

impl Outside<'_> {
    fn pass_string(&mut self, quote: u8) {
        let escapes = self.by.escapes.as_bytes().contains(&quote);
        while let Some(&byte) = self.text.as_bytes().get(self.at) {
            self.at += 1;
            if byte == quote {
                return;
            }
            // An ASCII sign is never a part of another character, so the backslash may pass over one byte of it.
            self.at += usize::from(escapes && byte == b'\\');
        }
    }
}

/// All brackets but those of type arguments.
pub const BRACKETS: &str = "()[]{}";

/// Where the depth is back at none behind the bracket that stands at `open`. Only `brackets` count, pairs of an opening and a
/// closing one, and no difference is made between them.
pub fn closing(text: &str, open: usize, by: Hidden, brackets: &str) -> Option<usize> {
    let mut depth = 0;
    let closes = |&(_, byte): &(usize, u8)| {
        let turn = turn_of(byte, brackets);
        depth += turn;
        turn < 0 && depth == 0
    };
    outside(text, open, by).find(closes).map(|(at, _)| at)
}

/// What a sign does to the depth of [`BRACKETS`].
pub fn depth_of(byte: u8) -> i32 {
    turn_of(byte, BRACKETS)
}

/// 1 for a sign that opens a bracket, -1 for one that closes it, 0 for all others.
#[inline]
pub(crate) fn turn_of(byte: u8, brackets: &str) -> i32 {
    brackets.bytes().position(|bracket| bracket == byte).map_or(0, |at| if at % 2 == 0 { 1 } else { -1 })
}

/// The same for `<` and `>`. The `>` of an arrow, `->`, closes nothing.
///
// port: src/extractors/plugins/rust/qualified-self.ts#angleTurn@53a3bbfaef7d
pub fn turn_of_angle(bytes: &[u8], at: usize) -> i32 {
    match bytes[at] {
        b'<' => 1,
        b'>' if at == 0 || bytes[at - 1] != b'-' => -1,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: Hidden = Hidden::strings("\"'`", "\"'");

    fn seen(text: &str, by: Hidden) -> String {
        outside(text, 0, by).map(|(_, byte)| byte as char).collect()
    }

    #[test]
    fn strings_and_comments_hide_what_they_hold() {
        assert_eq!(seen(r#"a"b\"c"d'\é'e`\`f"#, ALL), "adef");
        assert_eq!(seen(r#"a"b\"c'd"#, Hidden::strings("\"", "")), "ac'd");
        assert_eq!(seen("a\"b\\", ALL), "a");
        assert_eq!(seen("a//b\nc\"//\"/d//", Hidden { line_comment: "//", ..ALL }), "a\nc/d");
        let two = Hidden { character: Some(|text| text.get(2..)?.starts_with('\'').then_some(3)), ..Hidden::strings("\"", "") };
        assert_eq!(seen("'a, b'c'\"'\"d'", two), "'a, bd'");
        assert_eq!(outside("ab", 1, ALL).collect::<Vec<_>>(), [(1, b'b')]);
        assert_eq!(outside("ab", 3, ALL).count(), 0);
    }

    #[test]
    fn a_bracket_has_one_that_closes_it() {
        let text = "(a[1], \")\", (}) x)";
        assert_eq!((closing(text, 0, ALL, BRACKETS), closing(text, 0, Hidden::NONE, BRACKETS)), (Some(14), Some(8)));
        assert_eq!((closing("([)", 0, ALL, "()"), closing("([)", 0, ALL, BRACKETS)), (Some(2), None));
        assert_eq!((closing("(\"a)", 0, ALL, BRACKETS), closing(")()", 0, ALL, BRACKETS)), (None, None));
        assert_eq!("a({ [}".bytes().map(depth_of).sum::<i32>(), 2);
        assert_eq!((0..7).map(|at| turn_of_angle(b"><a->>-", at)).collect::<Vec<_>>(), [-1, 1, 0, 0, 0, -1, 0]);
    }
}
