//! The words of a schema.

use model::{begins_name, is_space, is_word};

use crate::text::string_end;

/// A name, a value, a string or one sign.
#[derive(Clone, Copy)]
pub struct Token<'t> {
    pub text: &'t str,
    pub at: usize,
    /// From 1.
    pub line: u32,
}

/// The words of a text without comments. A comma means nothing between them.
// port: src/extractors/plugins/shared/graphql-sdl.ts#tokensOf@f307d625b335
// port: src/extractors/plugins/shared/graphql-sdl.ts#TOKEN@8a31b93a688c
pub fn tokens_of(text: &str) -> Vec<Token<'_>> {
    let mut tokens = Vec::new();
    let (mut at, mut line) = (0, 1);
    while let Some(c) = text[at..].chars().next() {
        if c == '\n' {
            line += 1;
        }
        if c == ',' || is_space(c) {
            at += c.len_utf8();
            continue;
        }
        let rest = &text[at..];
        let length = match c {
            '"' => string_end(text, at) - at,
            _ if begins_name(c) => while_all(rest, is_word),
            _ if rest.strip_prefix('-').unwrap_or(rest).starts_with(|c: char| c.is_ascii_digit()) => {
                1 + while_all(&rest[1..], |c| is_word(c) || matches!(c, '.' | '+' | '-'))
            }
            _ => c.len_utf8(),
        };
        let token = &rest[..length];
        tokens.push(Token { text: token, at, line });
        line += token.bytes().filter(|byte| *byte == b'\n').count() as u32;
        at += length;
    }
    tokens
}

/// How many bytes at the beginning of a text are of characters that pass.
fn while_all(text: &str, passes: impl Fn(char) -> bool) -> usize {
    text.find(|c| !passes(c)).unwrap_or(text.len())
}
