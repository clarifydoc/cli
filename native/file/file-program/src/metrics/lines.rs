//! The lines of a body as its statements are read from them: without comments and strings, and how deep each stands in
//! its blocks.

use file_core::keep_interpolations;
use model::{is_space, trim_start};

use super::Blocks;
use crate::forms::{blank, Lexicon};

/// The two readings of a text. A string of several lines is one line of both.
pub struct Views {
    /// Without comments and strings.
    code: String,
    /// The same with what a string on one line computes: `${…}`, `#{…}`, `\(…)`. None: no string computes anything.
    counted: Option<String>,
    /// Where its strings and characters begin.
    literals: Vec<usize>,
}

/// One line of a body.
#[derive(Clone, Copy)]
pub struct BodyLine<'v> {
    pub code: &'v str,
    /// The text whose operators count. A place in `code` is a place in it.
    pub counted: &'v str,
    /// How many blocks are open before it, without those that it closes first.
    pub depth: i32,
}

impl Views {
    /// White space in place of comments, and of strings in `code`. A quote that nothing ends on its line is no string,
    /// where one ends with its line.
    ///
    // port: src/core/control-flow-regex.ts#blankViews@61b49f792d0b
    // port: src/core/control-flow-regex.ts#renderBlanked@8d2da7790f4c
    pub fn of(text: &str, lexicon: &Lexicon, blocks: &Blocks) -> Self {
        let bytes = text.as_bytes();
        let mut code = bytes.to_vec();
        let (mut computed, mut literals) = (Vec::new(), Vec::new());
        let (open, close) = lexicon.block_comment;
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
                at = comment;
            } else if blocks.character_literals && byte == b'\'' {
                let end = at + character(&text[at..]).unwrap_or(0);
                literals.extend((end > at).then_some(at));
                blank(&mut code[at..end], &text[at..end]);
                at = end.max(at + 1);
            } else if blocks.quotes.contains(&byte) {
                literals.push(at);
                let (end, is_closed) = string(text, at, blocks.multiline_strings, &mut code);
                if is_closed && byte != b'`' {
                    computed.extend(computed_in(text, at + 1, end - 1));
                }
                at = end;
            } else {
                at += 1;
            }
        }
        let whole = |bytes| String::from_utf8(bytes).expect("whole characters are blanked");
        let counted = (!computed.is_empty()).then(|| {
            let mut counted = code.clone();
            computed.iter().for_each(|&at: &usize| counted[at] = bytes[at]);
            whole(counted)
        });
        Views { code: whole(code), counted, literals }
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn literals(&self) -> &[usize] {
        &self.literals
    }

    /// The lines of the text.
    ///
    // port: src/core/control-flow-regex.ts#scanLines@b453217e888b
    pub fn lines(&self) -> impl Iterator<Item = BodyLine<'_>> {
        let counted = self.counted.as_ref().unwrap_or(&self.code);
        let mut depth = 0;
        self.code.split('\n').zip(counted.split('\n')).map(move |(code, counted)| {
            let count = |bracket: u8| code.bytes().filter(|byte| *byte == bracket).count() as i32;
            let line = BodyLine { code, counted, depth: depth - closed_first(code) };
            depth += count(b'{') - count(b'}');
            line
        })
    }
}

/// Blanks the string that opens at a place, and gives the place behind it. A string that nothing ends goes on to the end of its line.
fn string(text: &str, open: usize, multiline: bool, code: &mut [u8]) -> (usize, bool) {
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
            '\n' if !multiline => return (at, false),
            '\n' => code[at] = b' ',
            _ => blank(&mut code[at..end], &text[at..end]),
        }
        at = end;
        if c == char::from(quote) {
            return (at, true);
        }
    }
    (at, false)
}

/// How long the character is that a text begins with: `'"'`, `'\''`. None: a lone apostrophe, as that of a lifetime.
///
// port: src/core/control-flow-regex.ts#CHARACTER@cab5c73842f0
fn character(text: &str) -> Option<usize> {
    let mut rest = text[1..].chars();
    let first = rest.next().filter(|c| !matches!(c, '\'' | '\n'))?;
    if first == '\\' {
        rest.next().filter(|c| *c != '\n')?;
        rest = rest.as_str().trim_start_matches(|c| !matches!(c, '\'' | '\n')).chars();
    }
    (rest.next() == Some('\'')).then(|| text.len() - rest.as_str().len())
}

/// The bytes of a string from its quote to the one that ends it that are of what it computes. A string of several lines
/// computes nothing.
///
// port: src/core/control-flow-regex.ts#computedInString@fd6a165ea09f
fn computed_in(text: &str, from: usize, to: usize) -> Vec<usize> {
    let mut body = text.as_bytes()[from..to].to_vec();
    if body.contains(&b'\n') {
        return Vec::new();
    }
    keep_interpolations(&mut body, false);
    (from..to).filter(|at| body[at - from] != b' ').collect()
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

    const BLOCKS: Blocks = Blocks { statements: &[], quotes: b"\"`", character_literals: false, multiline_strings: true, expressions: None };

    #[test]
    fn comments_and_strings_are_no_code() {
        let text = "a /* { */ \"é{\\\"\" b // {\n'\"' c \" d";
        let views = Views::of(text, &LEXICON, &Blocks { multiline_strings: false, ..BLOCKS });
        assert_eq!(views.code, "a          \u{a0}     b     \n'       d");
        assert_eq!(Views::of("\"a\nb\"", &LEXICON, &Blocks { multiline_strings: false, ..BLOCKS }).code, "  \nb ");
        assert_eq!(Views::of("\"a\\\nb\"c", &LEXICON, &Blocks { multiline_strings: false, ..BLOCKS }).code, "   \n  c");
    }

    #[test]
    fn a_string_of_several_lines_moves_the_code_behind_it_up() {
        let text = "x(`a\n{`)\ny é {\n}";
        let views = Views::of(text, &LEXICON, &BLOCKS);
        let lines: Vec<_> = views.lines().collect();
        let read: Vec<_> = lines.iter().map(|line| (line.code, line.depth)).collect();
        assert_eq!(read, [("x(     )", 0), ("y é {", 0), ("}", 0)]);
    }

    #[test]
    fn a_line_stands_as_deep_as_what_it_closes_first() {
        let text = "a {\n b {\n } } {\n } x }\n";
        let views = Views::of(text, &LEXICON, &BLOCKS);
        let depths: Vec<i32> = views.lines().map(|line| line.depth).collect();
        assert_eq!(depths, [0, 1, 0, 0, -1]);
    }

    #[test]
    fn what_a_string_computes_counts() {
        let counted = |text: &str| Views::of(text, &LEXICON, &Blocks { quotes: b"\"'`", ..BLOCKS }).counted;
        assert_eq!(counted("a \"é ${b || c}\" d // \"${e}\"").as_deref(), Some("a  \u{a0} ${b || c}  d          "));
        assert_eq!(counted("\"#{a}\" '\\(b(c))'").as_deref(), Some(" #{a}   \\(b(c)) "));
        assert_eq!((counted("\"a\""), counted("\"${a\n}\""), counted("`${a}`"), counted("\"${a}")), (None, None, None, None));
    }

    #[test]
    fn a_character_is_no_code_and_a_lifetime_is_no_character() {
        let blocks = Blocks { character_literals: true, ..BLOCKS };
        let code = |text: &str| Views::of(text, &LEXICON, &blocks).code;
        assert_eq!(code(r#"a == '"' { '{' '\'' '\\' '\u{7b}' b"#), "a ==     {                        b");
        assert_eq!(code("f<'a, 'b>(x: &'a str) { b '\n'"), "f<'a, 'b>(x: &'a str) { b '\n'");
        let pattern = js_regex::js_regex!(r"'(?:[^\\'\n]|\\[^\n][^'\n]*)'", "uy");
        file_core::pieces::each_text(&["'", "\\", "a", "{", "\n", "🏆", "é", "u{7b}"], 5, |text| {
            let text = format!("'{text}");
            assert_eq!(character(&text), pattern.exec(text.as_str(), 0).map(|found| found.end()), "{text:?}");
        });
    }
}
