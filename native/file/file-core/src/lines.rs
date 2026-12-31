//! The lines of a file as its patterns read them, each with what one look at its bytes says of it.

use std::borrow::Cow;

use js_regex::units;
use model::trim_start;

use crate::source::Source;

/// What stands somewhere in a line, a string or a comment included. A pattern that needs one of them is not run on a
/// line without it.
pub mod has {
    pub const PAREN: u8 = 1;
    /// `{` or `}`.
    pub const BRACE: u8 = 1 << 1;
    /// `"` or `'`.
    pub const QUOTE: u8 = 1 << 2;
    pub const SLASH: u8 = 1 << 3;
    pub const AT: u8 = 1 << 4;
    pub const SEMICOLON: u8 = 1 << 5;
    pub const BACKTICK: u8 = 1 << 6;
    /// A character past ASCII: a column is no byte offset.
    pub const WIDE: u8 = 1 << 7;
}

const CLASSES: [u8; 256] = {
    let mut classes = [0; 256];
    classes[b'(' as usize] = has::PAREN;
    classes[b'{' as usize] = has::BRACE;
    classes[b'}' as usize] = has::BRACE;
    classes[b'"' as usize] = has::QUOTE;
    classes[b'\'' as usize] = has::QUOTE;
    classes[b'/' as usize] = has::SLASH;
    classes[b'@' as usize] = has::AT;
    classes[b';' as usize] = has::SEMICOLON;
    classes[b'`' as usize] = has::BACKTICK;
    let mut byte = 0x80;
    while byte < 256 {
        classes[byte] = has::WIDE;
        byte += 1;
    }
    classes
};

/// A line, or what a declaration line holds from some column on.
#[derive(Clone, Copy, Debug)]
pub struct Line<'t> {
    pub text: &'t str,
    marks: u8,
    head: u32,
}

impl<'t> Line<'t> {
    pub fn new(text: &'t str) -> Self {
        let marks = text.bytes().fold(0, |marks, byte| marks | CLASSES[usize::from(byte)]);
        let indent = text.bytes().take_while(|byte| matches!(byte, b' ' | b'\t')).count();
        let head = match text.as_bytes().get(indent) {
            // White space of another kind is rare.
            Some(byte) if !byte.is_ascii_graphic() => text.len() - trim_start(text).len(),
            _ => indent,
        };
        Line { text, marks, head: head as u32 }
    }

    /// Whether one of `marks` stands in the line.
    pub fn has(&self, marks: u8) -> bool {
        self.marks & marks != 0
    }

    /// Where its text begins: the length of the white space before it, in bytes.
    pub fn head(&self) -> usize {
        self.head as usize
    }

    /// The first byte that is no white space, or 0 of a blank line.
    pub fn first(&self) -> u8 {
        self.text.as_bytes().get(self.head()).copied().unwrap_or(0)
    }

    pub fn is_blank(&self) -> bool {
        self.head() == self.text.len()
    }

    /// The text without the white space before it.
    pub fn trimmed_start(&self) -> &'t str {
        &self.text[self.head()..]
    }

    /// How far the text is indented, in characters.
    pub fn indent(&self) -> usize {
        self.column(self.head())
    }

    /// The column of a byte of the line, from 0.
    pub fn column(&self, at: usize) -> usize {
        if self.has(has::WIDE) {
            units(&self.text[..at])
        } else {
            at
        }
    }

    /// `//` or `/*` at its start.
    ///
    // port: src/extractors/plugins/shared/regex-base.ts#isCommentLine@9e09491a91ff
    pub fn is_comment(&self) -> bool {
        self.first() == b'/' && matches!(self.text.as_bytes().get(self.head() + 1), Some(b'/' | b'*'))
    }
}

/// The lines of a file as a reader of lines gets them.
pub struct Texts<'t>(Vec<Cow<'t, str>>);

impl<'t> Texts<'t> {
    pub fn of(source: &Source<'t>) -> Self {
        Texts(source.lines())
    }

    /// As a document is read: see `Source::document_lines`.
    pub fn of_document(source: &Source<'t>) -> Self {
        Texts(source.document_lines())
    }

    pub fn lines(&self) -> Vec<Line<'_>> {
        self.0.iter().map(|text| Line::new(text)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_says_what_stands_in_it() {
        let line = Line::new("\t @include kit(1); // é");
        assert_eq!((line.head(), line.first(), line.indent()), (2, b'@', 2));
        assert!(line.has(has::PAREN) && line.has(has::AT) && line.has(has::SEMICOLON) && line.has(has::SLASH) && line.has(has::WIDE));
        assert!(!line.has(has::QUOTE | has::BRACE | has::BACKTICK));
    }

    #[test]
    fn white_space_is_what_a_pattern_takes_for_it() {
        let line = Line::new("\u{a0}\u{feff}\u{b}x");
        assert_eq!((line.head(), line.indent()), (6, 3));
        assert!(Line::new(" \u{2003}").is_blank() && Line::new("").is_blank());
        assert_eq!(Line::new("\u{85}x").head(), 0);
    }

    #[test]
    fn a_comment_begins_the_line() {
        assert!(Line::new("  // away").is_comment() && Line::new("/* away").is_comment());
        assert!(!Line::new("/ away").is_comment() && !Line::new("a // away").is_comment() && !Line::new("").is_comment());
    }
}
