//! The strings of a file as the reader of statements takes them: each on one line, between quotes.

use std::borrow::Cow;

use js_regex::js_regex;
use model::{is_word_byte, trim};

use crate::source::{comment_end, line_end, raw_open, string_end};

/// The text with each raw string (`r#"…"#`) and each string of several lines as one string `"…"` for each of its lines. A quote
/// in a character opens nothing. The text of a comment is dropped: a query written there is not run.
///
// port: src/extractors/plugins/rust/data-sources.ts#normalizeRawStrings@95f201f48d68
pub fn on_their_lines(text: &str) -> Cow<'_, str> {
    let bytes = text.as_bytes();
    let mut out = String::new();
    let (mut at, mut kept) = (0, 0);
    while let Some(next) = bytes[at..].iter().position(|byte| matches!(byte, b'r' | b'b' | b'/' | b'\'' | b'"')) {
        at += next;
        let (end, written) = match bytes[at] {
            b'/' if bytes.get(at + 1) == Some(&b'/') => (line_end(text, at), Some("//".into())),
            b'/' if bytes.get(at + 1) == Some(&b'*') => comment(text, at),
            b'\'' => (at + character(&text[at..]).unwrap_or(1), None),
            b'"' => string(text, at),
            b'r' | b'b' if at == 0 || !is_word_byte(bytes[at - 1]) => raw_string(text, at).unwrap_or((at + 1, None)),
            _ => (at + 1, None),
        };
        if let Some(written) = written {
            out.push_str(&text[kept..at]);
            out.push_str(&written);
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

/// Where the comment between `/*` and `*/` ends, and what stands for it: a line without code stays a comment, which the reader
/// steps over inside a statement.
fn comment(text: &str, at: usize) -> (usize, Option<String>) {
    let end = comment_end(text, at);
    let is_last = trim(&text[end..line_end(text, end)]).is_empty();
    (end, Some("//\n".repeat(text[at..end].matches('\n').count()) + if is_last { "//" } else { " " }))
}

/// The length of the character that a text begins with: `'"'`, `'\n'`.
fn character(text: &str) -> Option<usize> {
    let of = text.strip_prefix('\'')?;
    let escaped = of.strip_prefix('\\');
    let mut rest = escaped.unwrap_or(of).chars();
    let is_one = |c: &char| match escaped {
        // The TypeScript looks at four units, where an escaped one of two has no room.
        Some(_) => !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') && c.len_utf16() == 1,
        None => !matches!(c, '\'' | '\n'),
    };
    rest.next().filter(is_one)?;
    rest.as_str().strip_prefix('\'').map(|rest| text.len() - rest.len())
}

/// Where the string at a place ends, and how it is written if that changes.
fn string(text: &str, at: usize) -> (usize, Option<String>) {
    let close = string_end(text.as_bytes(), at + 1);
    let body = &text[at + 1..close.min(text.len())];
    let end = (close + 1).min(text.len());
    if !body.contains('\n') && close < text.len() {
        return (end, None);
    }
    (end, Some(["\"", &js_regex!(r"\\?\n(\s*)", "g").replace(body, "\"\n$1\""), "\""].concat()))
}

/// The same of a raw string. None: there is none at that place.
fn raw_string(text: &str, at: usize) -> Option<(usize, Option<String>)> {
    let (from, hashes) = raw_open(text, at)?;
    let body = &text[from..];
    let close = format!("\"{}", "#".repeat(hashes));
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
        let text = "//\n'\"' '\\\"' '\\'' b'\"' \"é\" '\u{1f3c6}' 'a / r";
        assert_eq!(on_their_lines(text), text);
        assert_eq!(on_their_lines(&text.replacen("//", "// \"a", 1)), text);
        assert_eq!(on_their_lines("['\u{1f3c6}', '\"']\nb"), "['\u{1f3c6}', '\"']\nb");
        // One that is no single character opens the string after it.
        assert_eq!(on_their_lines("'\u{1f3c6}\"'\n'"), "'\u{1f3c6}\"'\"\n\"'\"");
    }

    #[test]
    fn the_text_of_a_comment_is_dropped() {
        assert_eq!(on_their_lines("a // \"SELECT 1\"\nb"), "a //\nb");
        assert_eq!(on_their_lines("a /* \"b\" /* c */ */ d /* e */\t\nf /* g"), "a   d //\t\nf //");
        assert_eq!(on_their_lines("a /* b\nc\n*/ d\n/*\n*/\ne"), "a //\n//\n  d\n//\n//\ne");
        assert_eq!(on_their_lines("(\"a // b\", r\"/* c */\", '/', \"d\n// e\")"), "(\"a // b\", \"/* c */\", '/', \"d\"\n\"// e\")");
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
