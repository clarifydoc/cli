//! The lines of a file as code: without comments, without what strings hold.

use std::borrow::Cow;
use std::cell::{Cell, OnceCell};
use std::ops::Range;

use file_core::{brace_end, Line};
use js_regex::{js_regex, JsRegex};
use model::{is_word_byte, trim_start};

use crate::code::Code;

/// How a language writes what is no code (`BraceLexicon`).
#[derive(Debug, Clone, Copy)]
pub struct Lexicon {
    /// Begins a comment that ends with its line.
    pub line_comment: &'static str,
    /// Begins and ends a comment that may have several lines.
    pub block_comment: (&'static str, &'static str),
    /// A comment of several lines can hold another one.
    pub nests: bool,
    pub strings: &'static [Quoted],
    /// Where the string ends that begins at a place with a word (`r#"…"#`), and that no backslash ends. It is asked where a
    /// word begins.
    pub raw_string: Option<fn(&str, usize) -> Option<usize>>,
}

/// A string: what stands on both sides of it.
#[derive(Debug, Clone, Copy)]
pub struct Quoted {
    pub quote: u8,
    /// A backslash passes over the character behind it.
    pub escapes: bool,
    /// It may have several lines. Another one ends where its line does.
    pub multiline: bool,
}

/// The text of the lines in its forms. A character that is no code is white space of the same length in bytes and in
/// UTF-16 units, so a place is the same one in each form and has the same column.
pub struct Blankings {
    text: String,
    kept: String,
    code: String,
    calls: OnceCell<String>,
    call_code: fn(&mut [u8]),
}

impl Blankings {
    /// `call_code` blanks what else reads like a call, in the form that calls are read from, line by line.
    pub fn new<'l>(lines: impl IntoIterator<Item = &'l str>, lexicon: &Lexicon, call_code: fn(&mut [u8])) -> Self {
        let mut text = String::new();
        for (n, line) in lines.into_iter().enumerate() {
            if n > 0 {
                text.push('\n');
            }
            text.push_str(line);
        }
        let mut kept = text.as_bytes().to_vec();
        let code = blanked(&text, lexicon, Some(&mut kept));
        Blankings { text, kept: whole(kept), code: whole(code), calls: OnceCell::new(), call_code }
    }

    // port: src/extractors/plugins/shared/brace-code.ts#stringsCovered@7e5bb16bb1ce
    fn calls(&self) -> &str {
        self.calls.get_or_init(|| {
            let mut calls = self.kept.clone().into_bytes();
            // What a string says is no code, and no space either: `"lap".rest()`.
            for (sign, code) in calls.iter_mut().zip(self.code.bytes()) {
                if *sign != code {
                    *sign = if sign.is_ascii() { b';' } else { code };
                }
            }
            calls.split_mut(|byte| *byte == b'\n').for_each(self.call_code);
            whole(calls)
        })
    }

    pub fn forms(&self) -> Forms<'_> {
        Forms {
            blankings: self,
            text: &self.text,
            kept_text: &self.kept,
            code_text: &self.code,
            raw: lines(&self.text),
            code: lines(&self.code),
            places: Code::of(&self.text),
            held: Held::default(),
        }
    }
}

/// The text of characters that are whole or blanked whole.
fn whole(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).expect("whole characters are blanked")
}

fn lines(text: &str) -> Vec<Line<'_>> {
    text.split('\n').map(Line::new).collect()
}

/// The lines of a file in its forms, one line at the same place in each.
pub struct Forms<'t> {
    blankings: &'t Blankings,
    /// All lines, as they are written, with a line feed between two of them.
    pub text: &'t str,
    /// The same without comments and strings of several lines.
    pub kept_text: &'t str,
    /// The same without comments and strings.
    pub code_text: &'t str,
    pub raw: Vec<Line<'t>>,
    pub code: Vec<Line<'t>>,
    /// Where each line begins, in every form.
    places: Code<'t>,
    held: Held,
}

/// Texts that stay where they are when others are added: each block has twice as many places as the one before it.
#[derive(Default)]
struct Held {
    count: Cell<usize>,
    blocks: [OnceCell<Vec<OnceCell<String>>>; 32],
}

impl Held {
    fn add(&self, text: String) -> &str {
        let place = self.count.get() + 1;
        self.count.set(place);
        let block = place.ilog2();
        let places = self.blocks[block as usize].get_or_init(|| vec![OnceCell::new(); 1 << block]);
        places[place - (1 << block)].get_or_init(|| text)
    }
}

impl<'t> Forms<'t> {
    pub fn count(&self) -> usize {
        self.raw.len()
    }

    /// The place of a line in the text.
    pub fn start_of(&self, row: usize) -> usize {
        self.places.start_of(row)
    }

    /// The line that holds a place of the text, from 0.
    pub fn row_of(&self, at: usize) -> usize {
        self.places.row_of(at)
    }

    /// A line without comments and strings of several lines.
    pub fn kept(&self, row: usize) -> &'t str {
        self.rows(self.kept_text, row, row + 1)
    }

    /// The same of the lines from `row` on.
    pub fn kept_from(&self, row: usize) -> impl Iterator<Item = &'t str> + use<'_, 't> {
        (row..self.count()).map(|row| self.kept(row))
    }

    /// What calls are read from, on a row.
    pub fn call_line(&self, row: usize) -> Line<'t> {
        Line::new(self.rows(self.blankings.calls(), row, row + 1))
    }

    /// A text that was made and lives as long as the forms do.
    pub fn hold(&self, text: String) -> &str {
        self.held.add(text)
    }

    /// A text as long as the forms live, whether it was made or is a part of the file.
    pub fn keep(&'t self, text: Cow<'t, str>) -> &'t str {
        match text {
            Cow::Borrowed(text) => text,
            Cow::Owned(text) => self.hold(text),
        }
    }

    /// A form of all lines: `write` adds what it makes of the one on a row.
    pub fn joined(&'t self, mut write: impl FnMut(usize, &mut String)) -> Code<'t> {
        let mut text = String::with_capacity(self.text.len());
        for row in 0..self.count() {
            if row > 0 {
                text.push('\n');
            }
            write(row, &mut text);
        }
        Code::of(self.hold(text))
    }

    /// The last line, from 1, of the declaration that begins on a line.
    // port: src/extractors/plugins/shared/brace-code.ts#braceCodeHooks@5e52c031ea58
    pub fn block_end(&self, row: usize) -> usize {
        brace_end(&self.code, row)
    }

    /// Whether the text of a line begins in code, and in no comment or string of several lines.
    // port: src/extractors/plugins/shared/brace-code.ts#braceCodeHooks@5e52c031ea58
    pub fn starts_in_code(&self, row: usize) -> bool {
        let Some(line) = self.raw.get(row) else { return true };
        line.is_blank()
            || self.code[row].text.as_bytes()[line.head()] == line.first()
            || !line.first().is_ascii() && !self.code[row].is_blank() && self.code[row].head() == line.head()
    }

    /// The text of some lines, from the one at `from` up to the one at `to`.
    pub fn rows(&self, form: &'t str, from: usize, to: usize) -> &'t str {
        let (from, to) = (from.min(self.count()), to.min(self.count()));
        if from >= to {
            return "";
        }
        let end = if to == self.count() { form.len() } else { self.start_of(to) - 1 };
        &form[self.start_of(from)..end]
    }
}

/// The text without comments and all strings. `kept`, which begins as the text, loses comments and strings of several lines.
///
// port: src/extractors/plugins/shared/brace-code.ts#blankCode@c97204d1436c
fn blanked(text: &str, lexicon: &Lexicon, mut kept: Option<&mut [u8]>) -> Vec<u8> {
    let mut code = text.as_bytes().to_vec();
    let mut lose = |at: Range<usize>| {
        if let Some(kept) = &mut kept {
            blank(&mut kept[at.clone()], &text[at]);
        }
    };
    let bytes = text.as_bytes();
    let open = lexicon.block_comment.0;
    let mut at = 0;
    while at < bytes.len() {
        let byte = bytes[at];
        if let Some(end) =
            lexicon.raw_string.filter(|_| byte.is_ascii_alphabetic() && !(at > 0 && is_word_byte(bytes[at - 1]))).and_then(|end_of| end_of(text, at))
        {
            blank(&mut code[at..end], &text[at..end]);
            lose(at..end);
            at = end;
            continue;
        }
        if byte.is_ascii_alphanumeric() || byte == b' ' {
            at += 1;
            continue;
        }
        let rest = &bytes[at..];
        let (end, keeps) = if rest.starts_with(open.as_bytes()) {
            (comment_end(text, at, lexicon), false)
        } else if rest.starts_with(lexicon.line_comment.as_bytes()) {
            (text[at..].find('\n').map_or(bytes.len(), |end| at + end), false)
        } else if byte == b'\'' {
            (at + character_literal(&text[at..]).unwrap_or(0), true)
        } else if let Some(quoted) = lexicon.strings.iter().find(|quoted| quoted.quote == byte) {
            string_end(bytes, at, quoted)
        } else {
            (at, true)
        };
        if end == at {
            at += 1;
            continue;
        }
        blank(&mut code[at..end], &text[at..end]);
        if !keeps {
            lose(at..end);
        }
        at = end;
    }
    code
}

/// A text without its comments and without all strings, for one that is a part of a line. What goes is white space of the same
/// length.
pub fn code_of(text: &str, lexicon: &Lexicon) -> String {
    whole(blanked(text, lexicon, None))
}

/// Where the comment ends that begins at a place.
fn comment_end(text: &str, at: usize, lexicon: &Lexicon) -> usize {
    let (open, close) = lexicon.block_comment;
    let mut from = at + open.len();
    let mut depth = 1;
    while let Some(end) = text[from..].find(close).map(|end| from + end) {
        // The `/*` of `/*/` begins before the `*/` that it shares a sign with.
        match text[from..end + open.len() - 1].find(open).filter(|_| lexicon.nests) {
            Some(inner) => {
                depth += 1;
                from += inner + open.len();
            }
            None => {
                depth -= 1;
                from = end + close.len();
                if depth == 0 {
                    return from;
                }
            }
        }
    }
    text.len()
}

/// Where the string ends that begins at a place, and whether it does so on its own line.
fn string_end(bytes: &[u8], open: usize, quoted: &Quoted) -> (usize, bool) {
    let mut at = open + 1;
    let mut spans = false;
    while let Some(byte) = bytes.get(at) {
        match *byte {
            b'\\' if quoted.escapes => {
                spans |= bytes.get(at + 1) == Some(&b'\n');
                at += 1;
                // The character behind it is passed over whole.
                while bytes.get(at + 1).is_some_and(|byte| byte & 0xC0 == 0x80) {
                    at += 1;
                }
            }
            byte if byte == quoted.quote => return (at + 1, !spans),
            b'\n' if !quoted.multiline => return (at, false),
            b'\n' => spans = true,
            _ => {}
        }
        at += 1;
    }
    (bytes.len(), false)
}

/// The length of the character in quotes that a text begins with: another `'` is code.
///
// port: src/extractors/shared/split-top-level.ts#CHAR_LITERAL@f955d955e590
// port: src/extractors/shared/split-top-level.ts#charLiteralEnd@68d194f6cc46
pub fn character_literal(text: &str) -> Option<usize> {
    let literal = js_regex!(r"'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|.)|[^\\'\n])'", "y");
    const LONGEST: usize = 16;
    let cut = text.char_indices().nth(LONGEST).map_or(text.len(), |(at, _)| at);
    // JavaScript counts a character past U+FFFF as two, and two stand in no such quotes.
    literal.exec(&text[..cut], 0).map(|found| found.end()).filter(|end| text[..*end].chars().all(|c| c.len_utf16() == 1))
}

/// White space in place of each character but the line feeds.
pub(crate) fn blank(out: &mut [u8], text: &str) {
    for (at, c) in text.char_indices() {
        let space = match c.len_utf8() {
            1 if c == '\n' => continue,
            1 => " ",
            2 => "\u{a0}",
            3 => "\u{2000}",
            _ => "\u{a0}\u{a0}",
        };
        out[at..at + space.len()].copy_from_slice(space.as_bytes());
    }
}

/// A text with white space in place of each character, of the same length in bytes and in UTF-16 units. Its line feeds stay.
pub fn blanked_text(text: &str) -> String {
    let mut out = text.as_bytes().to_vec();
    blank(&mut out, text);
    whole(out)
}

/// Blanks a part of a line.
pub fn blank_range(line: &mut [u8], at: Range<usize>) {
    let blank = blanked_text(std::str::from_utf8(&line[at.clone()]).unwrap_or_default());
    line[at].copy_from_slice(blank.as_bytes());
}

/// Where a group of a pattern stands in a line, for each match (0: all of the match). What is there can be written over.
pub fn spans_of(line: &[u8], pattern: &JsRegex, group: usize) -> Vec<Range<usize>> {
    let text = std::str::from_utf8(line).unwrap_or_default();
    pattern.match_all(text).filter_map(|found| found.span(group)).collect()
}

/// Puts a `;` in place of each sign of what a group of a pattern matches: unlike a space, no call reaches over it to the name
/// before. What it covers is ASCII.
///
// port: src/extractors/plugins/shared/brace-code.ts#covered@18352a189385
pub fn cover(line: &mut [u8], pattern: &JsRegex, group: usize) {
    spans_of(line, pattern, group).into_iter().for_each(|at| line[at].fill(b';'));
}

/// The same for a word, wherever it stands alone.
pub fn cover_word(line: &mut [u8], word: &str) {
    let word = word.as_bytes();
    let mut at = 0;
    while at + word.len() <= line.len() {
        let end = at + word.len();
        let alone = line[at..end] == *word && !(at > 0 && is_word_byte(line[at - 1])) && !line.get(end).is_some_and(|byte| is_word_byte(*byte));
        if alone {
            line[at..end].fill(b';');
        }
        at += 1;
    }
}

/// Blanks the word that a line begins with where a bracket opens behind it: a declaration of several names.
pub fn blank_group_word(line: &mut [u8], words: &[&str]) {
    let Ok(text) = std::str::from_utf8(line) else { return };
    let rest = trim_start(text);
    let indent = text.len() - rest.len();
    let Some(word) = words.iter().find(|word| rest.strip_prefix(**word).is_some_and(|rest| trim_start(rest).starts_with('('))) else { return };
    line[indent..indent + word.len()].fill(b' ');
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Two kinds of strings and both kinds of comments.
    pub(crate) const LEXICON: Lexicon = Lexicon {
        line_comment: "//",
        block_comment: ("/*", "*/"),
        nests: false,
        strings: &[Quoted { quote: b'"', escapes: true, multiline: false }, Quoted { quote: b'`', escapes: false, multiline: true }],
        raw_string: None,
    };

    pub(crate) fn blankings(text: &str) -> Blankings {
        Blankings::new(text.split('\n'), &LEXICON, |line| {
            cover_word(line, "func");
            blank_group_word(line, &["var"]);
        })
    }

    #[test]
    fn a_text_that_is_made_is_held() {
        let all = blankings("a\nb");
        let forms = all.forms();
        let held: Vec<&str> = (0..9).map(|n| forms.hold("x".repeat(n))).collect();
        assert!(held.iter().enumerate().all(|(n, text)| *text == "x".repeat(n)));
        assert_eq!((forms.keep("a".into()), forms.keep(Cow::Owned("b".into()))), ("a", "b"));
        assert_eq!(forms.joined(|row, text| text.push_str(&forms.raw[row].text.repeat(2))).text, "aa\nbb");
    }

    #[test]
    fn a_comment_and_a_string_of_several_lines_are_blanked() {
        let all = blankings("a /* goal\n( */ b // c\n\"d\" + `e` + `f\n{` + '\"' + \"\\\"\" + \"g\nh 'i j'");
        let forms = all.forms();
        assert_eq!(forms.kept_text, "a        \n     b     \n\"d\" + `e` +   \n   + '\"' + \"\\\"\" +   \nh 'i j'");
        assert_eq!(forms.code_text, "a        \n     b     \n    +     +   \n   +     +      +   \nh 'i j'");
        assert_eq!((forms.start_of(1), forms.row_of(10), forms.row_of(9)), (10, 1, 0));
        assert_eq!((forms.rows(forms.text, 0, 1), forms.rows(forms.text, 4, 9), forms.rows(forms.text, 9, 9)), ("a /* goal", "h 'i j'", ""));
    }

    #[test]
    fn a_comment_in_a_comment_is_part_of_it() {
        let nests = Lexicon { nests: true, ..LEXICON };
        let code = |lexicon: &Lexicon, text: &str| Blankings::new(text.split('\n'), lexicon, |_| {}).code;
        assert_eq!(code(&nests, "/* a /* b */ c */ goal"), "                  goal");
        assert_eq!(code(&LEXICON, "/* a /* b */ c */ goal"), "             c */ goal");
        assert_eq!(code(&nests, "/*/* a */ b */ c /* d /*"), "               c        ");
        // One `*` closes nothing where it opens a comment as well.
        assert_eq!(code(&nests, "/* a /*/ b */ c */ goal"), "                   goal");
        // What closes stands before what opens.
        assert_eq!(code(&nests, "/* a */ /* b */ c"), "                c");
    }

    #[test]
    fn a_string_that_a_word_begins_is_blanked_from_the_word_on() {
        fn hash(text: &str, at: usize) -> Option<usize> {
            let rest = text[at..].strip_prefix("r#\"")?;
            Some(rest.find("\"#").map_or(text.len(), |end| at + 3 + end + 2))
        }
        let all = Blankings::new("a r#\"b\"c\\\"# d br#\"e\nr#\"f\ng".split('\n'), &Lexicon { raw_string: Some(hash), ..LEXICON }, |_| {});
        assert_eq!([all.kept, all.code], ["a           d br#  \n    \n "; 2]);
    }

    #[test]
    fn a_place_and_a_column_stay() {
        let all = blankings("/* é語😀 */ goal \"é\\語\" x");
        let forms = all.forms();
        for text in [forms.kept_text, forms.code_text] {
            assert_eq!(text.len(), forms.text.len());
            assert_eq!(js_regex::units(text), js_regex::units(forms.text));
        }
        assert_eq!(model::trim(forms.code_text).chars().next(), Some('g'));
    }

    #[test]
    fn a_character_is_no_code_and_another_quote_is() {
        for (text, code) in [("'{'x", "   x"), (r"'\u{1F}'x", "        x"), (r"'\''x", "    x"), ("'a b'", "'a b'"), ("'😀'", "'😀'"), ("'\\", "'\\")] {
            assert_eq!(blankings(text).forms().code_text, code, "{text}");
        }
    }

    #[test]
    fn what_reads_like_a_call_is_none() {
        let all = blankings("func (\n  var (\nvarious (func)\nfunction(");
        assert_eq!(all.calls(), ";;;; (\n      (\nvarious (;;;;)\nfunction(");
    }

    #[test]
    fn a_line_begins_in_code_or_not() {
        let all = blankings("/*\n a\n*/ b\n\n  c {\n é\n}");
        let forms = all.forms();
        let begins: Vec<bool> = (0..8).map(|row| forms.starts_in_code(row)).collect();
        assert_eq!(begins, [false, false, false, true, true, true, true, true]);
        assert_eq!(forms.block_end(4), 7);
    }
}
