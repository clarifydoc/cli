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

/// The text without what stands behind a `#` in each line.
// port: src/extractors/plugins/shared/graphql-operations.ts#stripGqlComments@bd1ed2a3ff63
pub fn without_hashes(text: &str) -> Cow<'_, str> {
    if text.contains('#') {
        text.split('\n').map(|line| line.split('#').next().unwrap_or(line)).collect::<Vec<_>>().join("\n").into()
    } else {
        text.into()
    }
}
