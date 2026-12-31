//! The structs of a file, each with the statements between its braces.

use std::borrow::Cow;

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
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.findStructs@eeefbb98beeb
pub fn structs<'t>(text: &Text<'t>) -> Vec<Struct<'t>> {
    let count = text.count();
    let mut all = Vec::new();
    let mut next = 0;
    while next < count {
        let row = next;
        next += 1;
        let Some((name, rest)) = opened(text, row) else { continue };
        let line = row as u32 + 1;
        let mut place = Place { depth: 1, ..Place::default() };
        let code = place.read(rest);
        if place.is_closed {
            let code = text.forms.keep(code);
            let body = crate::syntax::statements(code).into_iter().filter(|field| !trim(field).is_empty()).collect();
            all.push(Struct { name, line, end_line: line, is_closed: true, body });
            continue;
        }
        let mut lines: Vec<&str> = Vec::new();
        // The line where the raw string began that is still open.
        let mut raw_from = None;
        let mut at = row + 1;
        while at < count && !place.is_closed {
            let line = text.raw(at);
            if place.open.is_none() && (opened(text, at).is_some() || js_regex!(r"^\s*func\s").test(line)) {
                break;
            }
            let begun = raw_from.filter(|_| place.open == Some(Open::Raw));
            let code = text.forms.keep(place.read(line));
            if let Some(begun) = begun {
                lines[begun] = text.forms.hold([lines[begun], code].join(" "));
                lines.push("");
            } else {
                raw_from = Some(lines.len());
                lines.push(code);
            }
            at += 1;
        }
        let body = statements(lines, COMMENTS).into_iter().flat_map(|statement| crate::syntax::statements(text.forms.keep(statement.text))).collect();
        // A line that ends it without a brace of its own is read again.
        next = next.max(at);
        all.push(Struct { name, line, end_line: at as u32, is_closed: place.is_closed, body });
    }
    all
}

/// What a line leaves open for the next one. A string of another kind ends with its line.
#[derive(Clone, Copy, PartialEq)]
pub enum Open {
    Raw,
    Comment,
}

/// Where a reading of lines stands: how many braces deep, and in what.
#[derive(Default)]
pub struct Place {
    pub depth: i64,
    pub open: Option<Open>,
    /// The last of the braces was closed.
    pub is_closed: bool,
}

impl Place {
    /// Reads one line on, up to the brace that closes the last one, and gives it without its comments. A brace or a quote in
    /// a comment or a string is no code. A backslash hides nothing between backticks.
    ///
    // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.scanLine@578a86d527ec
    pub fn read<'l>(&mut self, line: &'l str) -> Cow<'l, str> {
        let bytes = line.as_bytes();
        let mut quote = (self.open == Some(Open::Raw)).then_some(b'`');
        let mut in_comment = self.open == Some(Open::Comment);
        self.open = None;
        let mut code = Cow::Borrowed("");
        // Where the code begins that is not taken yet, and where the line ends.
        let (mut from, mut end) = (0, bytes.len());
        let mut at = 0;
        while at < bytes.len() {
            let rest = &bytes[at..];
            at += 1;
            if in_comment {
                if rest.starts_with(b"*/") {
                    in_comment = false;
                    at += 1;
                    from = at;
                }
            } else if let Some(open) = quote {
                if rest[0] == open {
                    quote = None;
                } else {
                    at += usize::from(rest[0] == b'\\' && open != b'`');
                }
            } else if rest.starts_with(b"//") {
                end = at - 1;
                break;
            } else if rest.starts_with(b"/*") {
                in_comment = true;
                code += &line[from..at - 1];
                at += 1;
            } else {
                match rest[0] {
                    byte @ (b'"' | b'\'' | b'`') => quote = Some(byte),
                    b'{' => self.depth += 1,
                    b'}' => {
                        self.depth -= 1;
                        if self.depth == 0 {
                            self.is_closed = true;
                            end = at - 1;
                            break;
                        }
                    }
                    _ => {}
                }
            }
        }
        if in_comment {
            self.open = Some(Open::Comment);
            return code;
        }
        self.open = (quote == Some(b'`')).then_some(Open::Raw);
        code + &line[from..end]
    }
}
