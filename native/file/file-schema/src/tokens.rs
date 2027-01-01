//! The words of a schema.

use model::{begins_name, is_space, is_word};

/// A name, a value, a string or one sign.
#[derive(Clone, Copy)]
pub struct Token<'t> {
    pub text: &'t str,
    pub at: usize,
    /// From 1.
    pub line: u32,
}

/// The words of a text, without its comments. A comma means nothing between them.
// port: src/extractors/plugins/shared/graphql-sdl.ts#tokensOf@5ed49e7a6b44
pub fn tokens_of(text: &str) -> Vec<Token<'_>> {
    let mut tokens = Vec::new();
    let mut line = 1;
    for (at, piece) in pieces(text) {
        if !piece.starts_with(|c| matches!(c, '#' | ',') || is_space(c)) {
            tokens.push(Token { text: piece, at, line });
        }
        line += piece.bytes().filter(|byte| *byte == b'\n').count() as u32;
    }
    tokens
}

/// The text with a space in place of each comment.
pub fn without_comments(text: &str) -> String {
    pieces(text).map(|(_, piece)| if piece.starts_with('#') { " " } else { piece }).collect()
}

/// The words and the comments of a text and each sign between them, with where they begin.
// port: src/extractors/plugins/shared/graphql-sdl.ts#TOKEN@b64842d7af7e
fn pieces(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut next = 0;
    std::iter::from_fn(move || {
        let (at, rest) = (next, &text[next..]);
        let c = rest.chars().next()?;
        next += match c {
            '#' => line_end(rest),
            '"' => string_end(rest),
            _ if begins_name(c) => while_all(rest, is_word),
            _ if rest.strip_prefix('-').unwrap_or(rest).starts_with(|c: char| c.is_ascii_digit()) => {
                1 + while_all(&rest[1..], |c| is_word(c) || matches!(c, '.' | '+' | '-'))
            }
            _ => c.len_utf8(),
        };
        Some((at, &text[at..next]))
    })
}

/// Where the first line of a text ends.
fn line_end(text: &str) -> usize {
    text.find('\n').unwrap_or(text.len())
}

/// Behind the string or the description that opens a text. A string that nothing closes ends with its line, such a
/// description with the text.
fn string_end(text: &str) -> usize {
    let bytes = text.as_bytes();
    if text.starts_with("\"\"\"") {
        let mut from = 3;
        while let Some(close) = text[from..].find("\"\"\"").map(|close| from + close) {
            if bytes[close - 1] != b'\\' {
                return close + 3;
            }
            from = close + 1;
        }
        return text.len();
    }
    let mut next = 1;
    while let Some(byte) = bytes.get(next).filter(|byte| **byte != b'\n') {
        match byte {
            b'"' => return next + 1,
            b'\\' if bytes.get(next + 1) != Some(&b'\n') => next += 2,
            _ => next += 1,
        }
    }
    line_end(text)
}

/// How many bytes at the beginning of a text are of characters that pass.
fn while_all(text: &str, passes: impl Fn(char) -> bool) -> usize {
    text.find(|c| !passes(c)).unwrap_or(text.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::each_text;
    use js_regex::js_regex;

    #[test]
    fn a_word_ends_where_the_pattern_ends_it() {
        const PIECES: [&str; 15] = ["club", "\"", "\"", "\"\"\"", "\\", "#", "\n", " ", ",", "-", "9", ".", "é", "{", "\r"];
        let pattern = js_regex!(r##"[A-Za-z_]\w*|-?\d[\w.+-]*|"""(?:[\s\S]*?(?<!\\)"""|[\s\S]*)|"(?:[^"\\\n]|\\[^\n]?)*"?|#[^\n]*|[^\s,]"##, "gu");
        each_text(&PIECES, 9, |text| {
            let line = |at: usize| 1 + text[..at].matches('\n').count() as u32;
            let plain: Vec<_> = pattern.match_all(text).filter(|m| !m.as_str().starts_with('#')).map(|m| (m.as_str(), m.start(), line(m.start()))).collect();
            assert_eq!(tokens_of(text).iter().map(|token| (token.text, token.at, token.line)).collect::<Vec<_>>(), plain, "{text:?}");
        });
    }
}
