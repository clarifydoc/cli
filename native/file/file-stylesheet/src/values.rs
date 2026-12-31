//! What the three languages write alike: a parameter, and the path of an import.

use std::borrow::Cow;

use file_core::Param;
use js_regex::js_regex;

/// `$size`, `$color: red`, `$args...`; with an `@` in Less.
///
// port: src/extractors/plugins/stylesheet/index.ts#parseStyleParam@e7759cb293f4
pub fn param(raw: &str) -> Option<Param<'_>> {
    let found = js_regex!(r"^\s*[$@]([\w-]+)(?:\.\.\.)?\s*(?::\s*(.+?))?\s*$").exec(raw, 0)?;
    Some(Param { name: found.get(1)?.into(), default: found.get(2).map(Cow::Borrowed), ..Param::default() })
}

/// A path as the source of an import: a relative path or a package (`~kit/colors`). None of a module of the language, a
/// URL and plain CSS.
///
// port: src/extractors/plugins/stylesheet/index.ts#styleSource@17e29baabdbf
pub fn source(path: Cow<str>) -> Option<Cow<str>> {
    if ["sass:", "http:", "https:", "//"].iter().any(|start| path.starts_with(start)) || path.ends_with(".css") {
        return None;
    }
    if path.starts_with('~') {
        return Some(match path {
            Cow::Borrowed(path) => path[1..].into(),
            Cow::Owned(path) => path[1..].to_string().into(),
        });
    }
    if path.starts_with("./") || path.starts_with("../") {
        Some(path)
    } else {
        Some(format!("./{path}").into())
    }
}
