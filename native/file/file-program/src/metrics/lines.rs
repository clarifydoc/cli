//! The lines of a body as its statements are read from them: without comments and strings, and how deep each stands in
//! its blocks.

use js_regex::{offset_of, units};
use model::{is_space, trim_end, trim_start};

use super::Blocks;
use crate::forms::{blank, Lexicon};

/// The two readings of a text.
pub struct Views {
    /// Without comments and strings.
    code: String,
    /// Without comments.
    shown: String,
    /// A string of several lines is one line of `code`, so all lines behind it stand higher there than in the text.
    is_shifted: bool,
}

/// One line of a body.
pub struct BodyLine<'v> {
    /// As it is written.
    pub raw: &'v str,
    pub code: &'v str,
    shown: &'v str,
    is_shifted: bool,
    /// How many blocks are open before it, without those that it closes first.
    pub depth: i32,
}

impl Views {
    /// White space in place of comments, and of strings in `code`. A quote that nothing ends on its line is no string,
    /// where one ends with its line.
    ///
    // port: src/core/control-flow-regex.ts#blankViews@58d9c636634c
    // port: src/core/control-flow-regex.ts#renderBlanked@8d2da7790f4c
    pub fn of(text: &str, lexicon: &Lexicon, blocks: &Blocks) -> Self {
        let bytes = text.as_bytes();
        let (mut code, mut shown) = (bytes.to_vec(), bytes.to_vec());
        let (open, close) = lexicon.block_comment;
        let mut is_shifted = false;
        let mut at = 0;
        while let Some(&byte) = bytes.get(at) {
            let rest = &bytes[at..];
            let comment = if rest.starts_with(open.as_bytes()) {
                let from = at + open.len();
                text[from..].find(close).map_or(text.len(), |end| from + end + close.len())
            } else if rest.starts_with(lexicon.line_comment.as_bytes()) {
                text[at..].find('\n').map_or(text.len(), |end| at + end)
            } else {
                at
            };
            if comment > at {
                blank(&mut code[at..comment], &text[at..comment]);
                blank(&mut shown[at..comment], &text[at..comment]);
                at = comment;
            } else if blocks.quotes.contains(&byte) {
                at = string(text, at, blocks.multiline_strings, &mut code, &mut is_shifted);
            } else {
                at += 1;
            }
        }
        let whole = |bytes| String::from_utf8(bytes).expect("whole characters are blanked");
        Views { code: whole(code), shown: whole(shown), is_shifted }
    }

    /// The lines of a text with these views.
    ///
    // port: src/core/control-flow-regex.ts#scanLines@8529636e8429
    pub fn lines<'v>(&'v self, text: &'v str) -> impl Iterator<Item = BodyLine<'v>> {
        let mut codes = self.code.split('\n');
        let mut depth = 0;
        let texts = text.split('\n').zip(self.shown.split('\n'));
        texts.map(move |(raw, shown)| {
            let code = codes.next().unwrap_or_default();
            let count = |bracket: u8| code.bytes().filter(|byte| *byte == bracket).count() as i32;
            let line = BodyLine { raw, code, shown, is_shifted: self.is_shifted, depth: depth - closed_first(code) };
            depth += count(b'{') - count(b'}');
            line
        })
    }
}

/// Blanks the string that opens at a place, and gives the place behind it.
fn string(text: &str, open: usize, multiline: bool, code: &mut [u8], is_shifted: &mut bool) -> usize {
    let bytes = text.as_bytes();
    let quote = bytes[open];
    code[open] = b' ';
    let mut at = open + 1;
    while let Some(c) = text[at..].chars().next() {
        let end = at + c.len_utf8();
        match c {
            '\\' => {
                code[at] = b' ';
                let behind = text[end..].chars().next().map_or(0, char::len_utf8);
                blank(&mut code[end..end + behind], &text[end..end + behind]);
                at = end + behind;
                continue;
            }
            '\n' if !multiline => return at,
            '\n' => {
                code[at] = b' ';
                *is_shifted = true;
            }
            _ => blank(&mut code[at..end], &text[at..end]),
        }
        at = end;
        if c == char::from(quote) {
            break;
        }
    }
    at
}

/// The blocks that a line closes before it says anything else.
///
// port: src/core/control-flow-regex.ts#countLeading@616e8f5a7ec3
// port: src/core/control-flow-regex.ts#leadingOf@a8a625f9201a
fn closed_first(code: &str) -> i32 {
    code.chars().take_while(|c| *c == '}' || is_space(*c)).filter(|c| *c == '}').count() as i32
}

impl<'v> BodyLine<'v> {
    /// Where its text begins.
    pub fn lead(&self) -> usize {
        self.code.len() - trim_start(self.code).len()
    }

    /// What is written, comments aside, in a part of `code` and the white space around it: strings are white space there.
    ///
    // port: src/core/control-flow-regex.ts#shownSpan@c402bb6daa8e
    pub fn shown(&self, from: usize, to: usize) -> &'v str {
        let from = trim_end(&self.code[..from]).len();
        let to = self.code.len() - trim_start(&self.code[to..]).len();
        if !self.is_shifted {
            return &self.shown[from..to];
        }
        // The two can be different lines, and a place is counted in UTF-16 units.
        let place = |at: usize| offset_of(self.shown, units(&self.code[..at])).unwrap_or(self.shown.len());
        &self.shown[place(from)..place(to)]
    }

    /// Whether nothing but brackets and what separates statements stands in it.
    ///
    // port: src/core/control-flow-regex.ts#isPunctuationOnly@f18378d729d1
    pub fn is_punctuation(&self) -> bool {
        self.code.chars().all(|c| matches!(c, '{' | '}' | ';' | ',' | '(' | ')' | '[' | ']') || is_space(c))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forms::tests::LEXICON;

    const BLOCKS: Blocks = Blocks { statements: &[], quotes: b"\"`", multiline_strings: true };

    #[test]
    fn comments_and_strings_are_no_code() {
        let text = "a /* { */ \"é{\\\"\" b // {\n'\"' c \" d";
        let views = Views::of(text, &LEXICON, &Blocks { multiline_strings: false, ..BLOCKS });
        assert_eq!(views.code, "a          \u{a0}     b     \n'       d");
        assert_eq!(views.shown, "a         \"é{\\\"\" b     \n'\"' c \" d");
        assert!(!views.is_shifted);
        assert_eq!(Views::of("\"a\nb\"", &LEXICON, &Blocks { multiline_strings: false, ..BLOCKS }).code, "  \nb ");
        assert_eq!(Views::of("\"a\\\nb\"c", &LEXICON, &Blocks { multiline_strings: false, ..BLOCKS }).code, "   \n  c");
    }

    #[test]
    fn a_string_of_several_lines_moves_the_code_behind_it_up() {
        let text = "x(`a\n{`)\ny é {\n}";
        let views = Views::of(text, &LEXICON, &BLOCKS);
        let lines: Vec<_> = views.lines(text).collect();
        let read: Vec<_> = lines.iter().map(|line| (line.raw, line.code, line.depth)).collect();
        assert_eq!(read, [("x(`a", "x(     )", 0), ("{`)", "y é {", 0), ("y é {", "}", 0), ("}", "", 0)]);
        assert_eq!((lines[1].shown(0, 1), lines[1].shown(2, 6), lines[2].shown(0, 1)), ("{`", "`)", "y"));
    }

    #[test]
    fn a_line_stands_as_deep_as_what_it_closes_first() {
        let text = "a {\n b {\n } } {\n } x }\n";
        let views = Views::of(text, &LEXICON, &BLOCKS);
        let depths: Vec<i32> = views.lines(text).map(|line| line.depth).collect();
        assert_eq!(depths, [0, 1, 0, 0, -1]);
    }

    #[test]
    fn what_is_shown_of_a_part_holds_the_strings_beside_it() {
        let text = " if a == \"b\" /* c */ {";
        let views = Views::of(text, &LEXICON, &BLOCKS);
        let lines: Vec<_> = views.lines(text).collect();
        assert_eq!((lines[0].lead(), lines[0].shown(4, 8)), (1, " a == \"b\"         "));
    }
}
