//! The text that is read in place of a Rust file: what strings hold that looks like code is blanked.

use std::borrow::Cow;

use js_regex::js_regex;
use model::{cut_text, is_word_byte};

/// Blanks each string that has several lines or declares something on one line, and all code that `quote!` holds. Lines and
/// columns stay. A quote in a comment or a character opens no string.
///
// port: src/extractors/plugins/rust/source.ts#blankRustCodeStrings@525aa2ed0ef6
// port: src/extractors/plugins/rust/source.ts#literal@2701fa4570b3
pub fn without_strings_of_code(text: &str) -> Cow<'_, str> {
    if !text.contains('"') && !text.contains("quote") {
        return Cow::Borrowed(text);
    }
    let bytes = text.as_bytes();
    let mut blanks = Blanks { text, out: String::new(), copied: 0 };
    let mut at = 0;
    while at < bytes.len() {
        let begins_word = at == 0 || !is_word_byte(bytes[at - 1]);
        at = match bytes[at] {
            b'/' if bytes.get(at + 1) == Some(&b'/') => line_end(text, at),
            b'/' if bytes.get(at + 1) == Some(&b'*') => comment_end(text, at),
            b'q' | b'p' if begins_word => match quoted_code(text, at) {
                Some((open, end)) => {
                    blanks.blank(open, end - 1);
                    end
                }
                None => at + 1,
            },
            b'\'' => at + character(&text[at..]).unwrap_or(1),
            b'"' => blanks.string(at, at + 1),
            b'b' if begins_word && bytes.get(at + 1) == Some(&b'"') => blanks.string(at, at + 2),
            b'b' | b'r' if begins_word => match raw_open(text, at) {
                Some((open, hashes)) => blanks.raw_string(at, open, hashes),
                None => at + 1,
            },
            _ => at + 1,
        };
    }
    blanks.finish()
}

/// A text of which some parts are blanked.
struct Blanks<'t> {
    text: &'t str,
    /// What is made of the text up to `copied`.
    out: String,
    copied: usize,
}

impl<'t> Blanks<'t> {
    /// Blanks a part, a space for each UTF-16 unit. The end of each line stays.
    fn blank(&mut self, from: usize, to: usize) {
        let part = &self.text[from..to];
        if part.bytes().all(|byte| matches!(byte, b' ' | b'\r' | b'\n')) {
            return;
        }
        self.out.push_str(&self.text[self.copied..from]);
        for c in part.chars() {
            match c {
                '\r' | '\n' => self.out.push(c),
                _ => (0..c.len_utf16()).for_each(|_| self.out.push(' ')),
            }
        }
        self.copied = to;
    }

    /// The string whose text begins at `open`. Gives where it ends.
    fn string(&mut self, start: usize, open: usize) -> usize {
        let bytes = self.text.as_bytes();
        let end = string_end(bytes, open);
        self.literal(start, open, end.min(bytes.len()));
        (end + 1).min(bytes.len())
    }

    fn raw_string(&mut self, start: usize, open: usize, hashes: usize) -> usize {
        let close = format!("\"{}", "#".repeat(hashes));
        let end = self.text[open..].find(&close).map(|end| open + end);
        self.literal(start, open, end.unwrap_or(self.text.len()));
        end.map_or(self.text.len(), |end| end + close.len())
    }

    /// Blanks what stands between the quotes, if it has several lines or declares something.
    fn literal(&mut self, start: usize, open: usize, end: usize) {
        debug_assert!(start < open);
        let inside = &self.text[open..end];
        if inside.contains(['\r', '\n']) || declares(inside) {
            self.blank(open, end);
        }
    }

    fn finish(mut self) -> Cow<'t, str> {
        if self.copied == 0 {
            return Cow::Borrowed(self.text);
        }
        self.out.push_str(&self.text[self.copied..]);
        Cow::Owned(self.out)
    }
}

/// Whether a text declares something as Rust does: a path, a URL or a query never reads so.
///
// port: src/extractors/plugins/rust/source.ts#RUST_ITEM_TEXT@06b9542dd792
fn declares(text: &str) -> bool {
    js_regex!(r"(?:^|[^\w])(?:fn|struct|enum|trait|impl|union|macro_rules!)\s+[A-Za-z_]").test(text)
}

/// `quote! { … }`: what a macro writes into another program. Gives where its code begins, and the place behind its end.
fn quoted_code(text: &str, at: usize) -> Option<(usize, usize)> {
    let rest = &text[at..];
    if !rest.starts_with("quote") && !rest.starts_with("parse_quote") {
        return None;
    }
    let head = js_regex!(r"^(?:parse_)?quote(?:_spanned)?!\s*[{(\[]").exec(cut_text(rest, 40), 0)?;
    let open = at + head.end();
    Some((open, group_end(text, open - 1)?))
}

/// `r"`, `br##"`: where the text of the string begins, and how many `#` end it.
pub fn raw_open(text: &str, at: usize) -> Option<(usize, usize)> {
    // The TypeScript looks for its beginning in so many characters.
    const LONGEST: usize = 40;
    let of = text[at..].strip_prefix('b').unwrap_or(&text[at..]).strip_prefix('r')?;
    let hashes = of.bytes().take_while(|byte| *byte == b'#').count();
    let open = text.len() - of[hashes..].strip_prefix('"')?.len();
    (open - at <= LONGEST).then_some((open, hashes))
}

/// Where the quote stands that ends a string whose text begins at `open`; past the end of the text where none does.
pub fn string_end(bytes: &[u8], open: usize) -> usize {
    let mut at = open;
    while at < bytes.len() && bytes[at] != b'"' {
        // No byte of a longer character is a quote or a backslash.
        at += if bytes[at] == b'\\' { 2 } else { 1 };
    }
    at
}

fn line_end(text: &str, at: usize) -> usize {
    text[at..].find('\n').map_or(text.len(), |end| at + end)
}

/// The length of the character in quotes that a text begins with. None: the `'` begins a lifetime, or the character is one that
/// JavaScript counts as two.
fn character(text: &str) -> Option<usize> {
    let found = js_regex!(r"^'(?:\\(?:u\{[0-9A-Fa-f]+\}|x[0-9A-Fa-f]{2}|.)|[^'\\\n])'").exec(cut_text(text, 12), 0)?;
    found.as_str().chars().all(|c| c.len_utf16() == 1).then_some(found.end())
}

/// The place behind the bracket that closes the one at `open`.
///
// port: src/extractors/plugins/rust/source.ts#delimitedEnd@89182b3613ec
fn group_end(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut open_ones = Vec::new();
    let mut at = open;
    while at < bytes.len() {
        at = match bytes[at] {
            b'/' if bytes.get(at + 1) == Some(&b'/') => line_end(text, at),
            b'/' if bytes.get(at + 1) == Some(&b'*') => comment_end(text, at),
            b'"' => string_end(bytes, at + 1) + 1,
            b'\'' => at + character(&text[at..]).unwrap_or(1),
            byte => {
                match byte {
                    b'{' => open_ones.push(b'}'),
                    b'(' => open_ones.push(b')'),
                    b'[' => open_ones.push(b']'),
                    _ if open_ones.last() == Some(&byte) => {
                        open_ones.pop();
                        if open_ones.is_empty() {
                            return Some(at + 1);
                        }
                    }
                    _ => {}
                }
                at + 1
            }
        };
    }
    None
}

/// The place behind the comment that begins at `at`; another one can stand in it.
///
// port: src/extractors/plugins/rust/source.ts#blockCommentEnd@548126a74724
fn comment_end(text: &str, mut at: usize) -> usize {
    let bytes = text.as_bytes();
    let mut depth = 0;
    while at < bytes.len() {
        match &bytes[at..(at + 2).min(bytes.len())] {
            b"/*" => {
                depth += 1;
                at += 2;
            }
            b"*/" => {
                depth -= 1;
                at += 2;
                if depth == 0 {
                    return at;
                }
            }
            _ => at += 1,
        }
    }
    text.len()
}

/// Where the raw string ends that begins at a place, for the forms of the lines. They take one of C as well (`cr"…"`), and a
/// beginning of any length: `raw_open` does not.
///
// port: src/extractors/plugins/rust/lexicon.ts#RUST_LEXICON@f2db47ae8af2
// port: src/extractors/plugins/rust/lexicon.ts#RAW_STRING@d71a1adade75
pub fn raw_string_end(text: &str, at: usize) -> Option<usize> {
    let rest = &text.as_bytes()[at..];
    let word = rest.iter().take(2).take_while(|byte| matches!(byte, b'b' | b'c')).take(1).count();
    if rest.get(word) != Some(&b'r') {
        return None;
    }
    let hashes = rest[word + 1..].iter().take_while(|byte| **byte == b'#').count();
    let open = at + word + 1 + hashes;
    if text.as_bytes().get(open) != Some(&b'"') {
        return None;
    }
    let close = format!("\"{}", "#".repeat(hashes));
    Some(text[open + 1..].find(&close).map_or(text.len(), |end| open + 1 + end + close.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blanked(text: &str) -> String {
        without_strings_of_code(text).replace(' ', "_")
    }

    #[test]
    fn a_string_of_code_is_blanked() {
        assert_eq!(blanked("a(\"fn kick() {}\", \"/clubs\")"), "a(\"____________\",_\"/clubs\")");
        assert_eq!(blanked("a(\"club\né😀\", b\"x\r\ny\")"), "a(\"____\n___\",_b\"_\r\n_\")");
        assert_eq!(blanked("r#\"impl Club \"a\" \"#; br\"enum Kit\"; r##\"x\n\"#"), "r#\"______________\"#;_br\"________\";_r##\"_\n__");
        assert_eq!(blanked("\"a\\\"\nb\" \"struct Club"), "\"___\n_\"_\"___________");
        assert_eq!(blanked("\"\n\\"), "\"\n_");
        assert!(matches!(without_strings_of_code("a(\"/clubs\") // \"\n"), Cow::Borrowed(_)));
    }

    #[test]
    fn a_quote_that_opens_no_string_is_passed_over() {
        assert_eq!(blanked("'\"' \"a\nb\""), "'\"'_\"_\n_\"");
        assert_eq!(blanked("'\\u{1F600}' '\\x41' '\\'' \"\n\""), "'\\u{1F600}'_'\\x41'_'\\''_\"\n\"");
        assert_eq!(blanked("fn a<'a>(b: &'a str) { /* \" /* \" */ \" */ \"\nx\" }"), "fn_a<'a>(b:_&'a_str)_{_/*_\"_/*_\"_*/_\"_*/_\"\n_\"_}");
        // The character of two units is none, so its last quote begins the next one.
        assert_eq!(blanked("'😀','\"' \"\nx\""), "'😀','\"'_\"\nx\"");
        assert_eq!(blanked("club\"a\nb\" xbr\"\nc\""), "club\"_\n_\"_xbr\"\n_\"");
    }

    #[test]
    fn the_code_that_a_macro_writes_is_blanked() {
        assert_eq!(blanked("quote! { fn kick() { pass(']') } } goal()"), "quote!_{_________________________}_goal()");
        assert_eq!(blanked("parse_quote!(#club /* ) */ \")\" ')' // )\n)"), "parse_quote!(__________________________\n)");
        assert_eq!(blanked("quote_spanned!{a=> ( } b"), "quote_spanned!{a=>_(_}_b");
        assert_eq!(blanked("my_quote!(a) quote!(a) quoted!(a)"), "my_quote!(a)_quote!(_)_quoted!(a)");
    }

    #[test]
    fn a_raw_string_ends_at_its_own_quote() {
        for (text, end) in [
            ("r\"a\" b", Some(4)),
            ("br#\"a\"b\"# c", Some(9)),
            ("cr\"\"", Some(4)),
            ("r#\"a\"", Some(5)),
            ("r#type", None),
            ("bbr\"\"", None),
            ("b\"\"", None),
        ] {
            assert_eq!(raw_string_end(text, 0), end, "{text}");
        }
    }
}
