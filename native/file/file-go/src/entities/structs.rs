//! The structs of a file, each with the statements between its braces.

use file_program::{statements, without_comments};
use js_regex::js_regex;
use model::trim;

use crate::text::Text;

// port: src/extractors/plugins/go/entities.ts#GO_LINE_COMMENT@6c82a5c7105e
pub const COMMENTS: &[&str] = &["//"];

pub struct Struct<'t> {
    pub name: &'t str,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
    /// Its last brace was found.
    pub is_closed: bool,
    /// What it declares.
    pub body: Vec<&'t str>,
}

/// The name of the struct that a line opens, and what stands behind its brace, without the comments of the line.
fn opened<'t>(text: &Text<'t>, row: usize) -> Option<(&'t str, &'t str)> {
    let line = text.raw(row);
    // A comment can stand within the word.
    if !line.contains("struct") && !line.contains("/*") {
        return None;
    }
    let cleaned = without_comments(line, COMMENTS);
    let head = js_regex!(r"^\s*type\s+([A-Za-z_]\w*)\s+struct\s*\{(.*)$");
    if !head.test(&*cleaned) {
        return None;
    }
    let head = head.exec(text.forms.keep(cleaned), 0)?;
    Some((head.get(1)?, head.get(2)?))
}

/// Every `type Club struct { … }`. One that is not closed ends before the next one, or before the next function.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.findStructs@a1e61e4ae46a
pub fn structs<'t>(text: &Text<'t>) -> Vec<Struct<'t>> {
    let count = text.count();
    let mut all = Vec::new();
    let mut next = 0;
    while next < count {
        let row = next;
        next += 1;
        let Some((name, rest)) = opened(text, row) else { continue };
        let line = row as u32 + 1;
        let (inner, mut quote) = open_braces(rest, None);
        let mut depth = 1 + inner;
        if depth <= 0 {
            let inner = js_regex!(r"\}.*$").exec(rest, 0).map_or(rest, |end| &rest[..end.start()]);
            let body = body(text, [inner]);
            all.push(Struct { name, line, end_line: line, is_closed: true, body });
            continue;
        }
        let mut lines = Vec::new();
        let mut is_closed = false;
        let mut at = row + 1;
        while at < count {
            let line = text.raw(at);
            if quote.is_none() && (opened(text, at).is_some() || js_regex!(r"^\s*func\s").test(line)) {
                break;
            }
            let (more, after) = open_braces(line, quote);
            quote = after;
            depth += more;
            if depth <= 0 {
                // What stands before the last brace is a part of it.
                let before = &line[..line.rfind('}').unwrap_or(line.len())];
                lines.extend(Some(before).filter(|before| !trim(before).is_empty()));
                is_closed = true;
                break;
            }
            lines.push(line);
            at += 1;
        }
        let body = body(text, lines);
        // The line that ends it is read again.
        next = next.max(at);
        all.push(Struct { name, line, end_line: (at + usize::from(is_closed)) as u32, is_closed, body });
    }
    all
}

/// The statements of some lines.
fn body<'t>(text: &Text<'t>, lines: impl IntoIterator<Item = &'t str>) -> Vec<&'t str> {
    statements(lines, COMMENTS).into_iter().map(|statement| text.forms.keep(statement.text)).collect()
}

/// How many more braces a line opens than it closes, and the string that is open where it ends. A backslash hides nothing
/// between backticks.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.scanBraces@aac077641df5
pub fn open_braces(line: &str, mut quote: Option<u8>) -> (i64, Option<u8>) {
    let bytes = line.as_bytes();
    let (mut depth, mut at) = (0, 0);
    while let Some(&byte) = bytes.get(at) {
        at += 1;
        match quote {
            Some(open) if byte == open => quote = None,
            Some(open) => at += usize::from(byte == b'\\' && open != b'`'),
            None => match byte {
                b'"' | b'\'' | b'`' => quote = Some(byte),
                b'{' => depth += 1,
                b'}' => depth -= 1,
                _ => {}
            },
        }
    }
    (depth, quote)
}
