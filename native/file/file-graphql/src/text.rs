//! The text of a file without what only a reader of it is told.

use std::borrow::Cow;

use js_regex::js_regex;

/// The text with each `"""description"""` blanked: a space for each UTF-16 unit, so that columns stay, and its line feeds.
pub fn without_descriptions(text: &str) -> Cow<'_, str> {
    if !text.contains("\"\"\"") {
        return text.into();
    }
    let blank =
        |description: &str| -> String { description.chars().flat_map(|c| std::iter::repeat_n(if c == '\n' { c } else { ' ' }, c.len_utf16())).collect() };
    js_regex!(r#""""[\s\S]*?""""#, "g").replace_with(text, |found| blank(found.as_str())).into()
}

/// The text of a schema with its comments blanked, so that every line stays. A `#` in a string (`"Kit #9"`) or a
/// description opens none.
// port: src/extractors/plugins/shared/graphql-sdl.ts#blankSdlComments@a3588bed7f4f
pub fn without_comments(text: &str) -> Cow<'_, str> {
    if !text.contains('#') {
        return text.into();
    }
    let mut out = String::with_capacity(text.len());
    let (mut kept, mut from) = (0, 0);
    while let Some(at) = text[from..].find(['"', '#']).map(|at| from + at) {
        if text.as_bytes()[at] == b'"' {
            from = string_end(text, at);
        } else {
            from = line_end(text, at);
            out.push_str(&text[kept..at]);
            out.extend(std::iter::repeat_n(' ', from - at));
            kept = from;
        }
    }
    out.push_str(&text[kept..]);
    out.into()
}

/// Where the line of `at` ends.
// port: src/extractors/plugins/shared/graphql-sdl.ts#lineEnd@338179790bae
fn line_end(text: &str, at: usize) -> usize {
    text[at..].find('\n').map_or(text.len(), |length| at + length)
}

/// Behind the string or the description that opens at `at`. A string that nothing closes ends with its line, such a
/// description with the text.
// port: src/extractors/plugins/shared/graphql-sdl.ts#stringEnd@43c8d100031f
pub fn string_end(text: &str, at: usize) -> usize {
    let bytes = text.as_bytes();
    if text[at..].starts_with("\"\"\"") {
        let mut from = at + 3;
        while let Some(close) = text[from..].find("\"\"\"").map(|close| from + close) {
            if bytes[close - 1] != b'\\' {
                return close + 3;
            }
            from = close + 1;
        }
        return text.len();
    }
    let mut next = at + 1;
    while let Some(byte) = bytes.get(next).filter(|byte| **byte != b'\n') {
        match byte {
            b'"' => return next + 1,
            b'\\' if bytes.get(next + 1) != Some(&b'\n') => next += 2,
            _ => next += 1,
        }
    }
    line_end(text, at)
}

/// The text without what stands behind a `#` in each line.
// port: src/extractors/plugins/shared/graphql-operations.ts#stripGqlComments@bd1ed2a3ff63
pub fn without_hashes(text: &str) -> Cow<'_, str> {
    if text.contains('#') {
        text.split('\n').map(|line| line.split('#').next().unwrap_or(line)).collect::<Vec<_>>().join("\n").into()
    } else {
        text.into()
    }
}
