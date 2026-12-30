//! The text of a file without what only a reader of it is told.

use std::borrow::Cow;

use js_regex::js_regex;
use model::{trim_end, LINE_ENDS};

/// The text with each `"""description"""` blanked: a space for each UTF-16 unit, so that columns stay, and its line feeds.
pub fn without_descriptions(text: &str) -> Cow<'_, str> {
    if !text.contains("\"\"\"") {
        return text.into();
    }
    let blank =
        |description: &str| -> String { description.chars().flat_map(|c| std::iter::repeat_n(if c == '\n' { c } else { ' ' }, c.len_utf16())).collect() };
    js_regex!(r#""""[\s\S]*?""""#, "g").replace_with(text, |found| blank(found.as_str())).into()
}

/// The text without its comments. One that has a line to itself takes the line along, and the blank lines before it; one
/// behind something else stays.
// port: src/extractors/plugins/shared/graphql-sdl.ts#stripComments@7e506c37f3fe
// port: src/extractors/plugins/shared/graphql-sdl.ts#stripHashLines@fd0a3f28f811
pub fn without_comment_lines(text: &str) -> Cow<'_, str> {
    let mut out = String::new();
    // Behind the last comment that was taken out.
    let mut kept = 0;
    let mut from = 0;
    while let Some(hash) = text[from..].find('#').map(|at| from + at) {
        from = text[hash..].find(LINE_ENDS).map_or(text.len(), |at| hash + at);
        let blank = kept + trim_end(&text[kept..hash]).len();
        let start =
            if blank == 0 { Some(0) } else { text[blank..hash].char_indices().find(|(_, c)| LINE_ENDS.contains(c)).map(|(at, c)| blank + at + c.len_utf8()) };
        if let Some(start) = start {
            out.push_str(&text[kept..start]);
            kept = from;
        }
    }
    if kept == 0 {
        return text.into();
    }
    out.push_str(&text[kept..]);
    out.into()
}

/// The text without what stands behind a `#` in each line.
// port: src/extractors/plugins/shared/graphql-operations.ts#stripGqlComments@bd1ed2a3ff63
pub fn without_comments(text: &str) -> Cow<'_, str> {
    if text.contains('#') {
        text.split('\n').map(|line| line.split('#').next().unwrap_or(line)).collect::<Vec<_>>().join("\n").into()
    } else {
        text.into()
    }
}
