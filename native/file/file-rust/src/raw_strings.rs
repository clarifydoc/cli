//! The strings of a file as the reader of statements takes them: each on one line, between quotes.

use std::borrow::Cow;

use js_regex::js_regex;
use model::is_word_byte;

/// The text with each raw string (`r#"…"#`) and each string of several lines as one string `"…"` for each of its lines. A quote
/// in a comment or in a character opens nothing.
///
// port: src/extractors/plugins/rust/data-sources.ts#normalizeRawStrings@0201746cca38
pub fn on_their_lines(text: &str) -> Cow<'_, str> {
    let bytes = text.as_bytes();
    let mut out = String::new();
    let (mut at, mut kept) = (0, 0);
    while let Some(next) = bytes[at..].iter().position(|byte| matches!(byte, b'r' | b'b' | b'/' | b'\'' | b'"')) {
        at += next;
        let (end, string) = match bytes[at] {
            b'/' if bytes.get(at + 1) == Some(&b'/') => (text[at..].find('\n').map_or(text.len(), |end| at + end), None),
            b'\'' => (at + character(&text[at..]).unwrap_or(1), None),
            b'"' => string(text, at),
            b'r' | b'b' if at == 0 || !is_word_byte(bytes[at - 1]) => raw_string(text, at).unwrap_or((at + 1, None)),
            _ => (at + 1, None),
        };
        if let Some(string) = string {
            out.push_str(&text[kept..at]);
            out.push_str(&string);
            kept = end;
        }
        at = end;
    }
    if kept == 0 {
        return Cow::Borrowed(text);
    }
    out.push_str(&text[kept..]);
    Cow::Owned(out)
}

/// The length of the character that a text begins with: `'"'`, `'\n'`.
fn character(text: &str) -> Option<usize> {
    let of = text.strip_prefix('\'')?;
    let escaped = of.strip_prefix('\\');
    let mut rest = escaped.unwrap_or(of).chars();
    let is_one = |c: &char| match escaped {
        Some(_) => !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'),
        None => !matches!(c, '\'' | '\n'),
    };
    // One that JavaScript counts as two is none.
    rest.next().filter(is_one).filter(|c| c.len_utf16() == 1)?;
    rest.as_str().strip_prefix('\'').map(|rest| text.len() - rest.len())
}

/// Where the string at a place ends, and how it is written if that changes.
fn string(text: &str, at: usize) -> (usize, Option<String>) {
    let bytes = text.as_bytes();
    let mut close = at + 1;
    while close < bytes.len() && bytes[close] != b'"' {
        close += if bytes[close] == b'\\' { 2 } else { 1 };
    }
    let body = &text[at + 1..close.min(text.len())];
    let end = (close + 1).min(text.len());
    if !body.contains('\n') && close < text.len() {
        return (end, None);
    }
    (end, Some(["\"", &js_regex!(r"\\?\n(\s*)", "g").replace(body, "\"\n$1\""), "\""].concat()))
}

/// The same of a raw string. None: there is none at that place.
fn raw_string(text: &str, at: usize) -> Option<(usize, Option<String>)> {
    let of = text[at..].strip_prefix('b').unwrap_or(&text[at..]).strip_prefix('r')?;
    let hashes = of.bytes().take_while(|byte| *byte == b'#').count();
    let body = of[hashes..].strip_prefix('"')?;
    let from = text.len() - body.len();
    // The TypeScript looks for its beginning in so many characters.
    if from - at > 40 {
        return None;
    }
    let close = ["\"", &of[..hashes]].concat();
    let stop = body.find(&close).unwrap_or(body.len());
    let mut out = String::with_capacity(stop + 2);
    out.push('"');
    for c in body[..stop].chars() {
        match c {
            '\\' | '"' => out.extend(['\\', c]),
            '\n' => out.push_str("\"\n\""),
            _ => out.push(c),
        }
    }
    out.push('"');
    Some(((from + stop + close.len()).min(text.len()), Some(out)))
}

#[cfg(test)]
mod tests {
    use super::on_their_lines;

    #[test]
    fn a_string_of_several_lines_is_one_for_each() {
        assert_eq!(on_their_lines("a(r#\"SELECT \"x\\y\"\n  FROM club\"#, 1)"), "a(\"SELECT \\\"x\\\\y\\\"\"\n\"  FROM club\", 1)");
        assert_eq!(on_their_lines("(\"DELETE \\\n\n  FROM club\\\"\", br\"a\")"), "(\"DELETE \"\n\n  \"FROM club\\\"\", \"a\")");
        assert_eq!(on_their_lines("(\"a\", bar\"b\"c)"), "(\"a\", bar\"b\"c)");
    }

    #[test]
    fn a_quote_in_a_comment_or_a_character_opens_nothing() {
        let text = "// \"a\n'\"' '\\\"' '\\'' b'\"' \"é\" '\u{1f3c6}' 'a / r";
        assert_eq!(on_their_lines(text), text);
        // One that is no single character opens the string after it.
        assert_eq!(on_their_lines("'\u{1f3c6}\"'\n'"), "'\u{1f3c6}\"'\"\n\"'\"");
    }

    #[test]
    fn a_string_without_an_end_gets_one() {
        assert_eq!(on_their_lines("a \"b"), "a \"b\"");
        assert_eq!(on_their_lines("a \"b\\"), "a \"b\\\"");
        assert_eq!(on_their_lines("r##\"b\"#\nc"), "\"b\\\"#\"\n\"c\"");
        assert_eq!(on_their_lines("r"), "r");
        let long = ["r", &"#".repeat(39), "\"a\nb"].concat();
        assert_eq!(on_their_lines(&long), long.replace('\n', "\"\n\"") + "\"");
        let shorter = ["r", &"#".repeat(38), "\"a\nb"].concat();
        assert_eq!(on_their_lines(&shorter), "\"a\"\n\"b\"");
    }
}
