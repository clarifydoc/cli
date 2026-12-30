//! The documents that a client keeps beside its code: `query Squad { club(id: 1) { name } }`.

use file_core::Record;
use js_regex::units;
use lookup::LookupSet;
use model::{is_space, is_word_byte, trim_start, Writer};

use crate::text::without_comments;

const OPERATIONS: [&str; 3] = ["query", "mutation", "subscription"];

/// The selection of an operation begins within so many UTF-16 units of its keyword.
const HEAD: usize = 400;

/// A field that an operation asks a server for, at the place of the operation.
pub struct Request {
    field: String,
    line: usize,
    column: usize,
}

impl Record for Request {
    fn write(&self, out: &mut Writer) {
        out.key("kind").text("api-call");
        out.key("name").text("post");
        out.key("target").text(&format!("/graphql/{}", self.field));
        out.key("calls").list([(); 0], |_, ()| ());
        out.key("line").whole(self.line as i64);
        out.key("column").whole(self.column as i64);
    }
}

/// What the operations of a text, already without its descriptions, ask for: one request for each field.
// port: src/extractors/plugins/shared/graphql-operations.ts#extractGqlDocumentCalls@f4f9e41d2659
pub fn requests(text: &str) -> Vec<Request> {
    let text = &*without_comments(text);
    let mut requests = Vec::new();
    let mut depth = 0usize;
    let (mut line, mut line_start) = (1, 0);
    let mut from = 0;
    while let Some(at) = text[from..].find(['{', '}', '\n', 'q', 'm', 's']).map(|at| from + at) {
        from = at + 1;
        match text.as_bytes()[at] {
            b'{' => depth += 1,
            b'}' => depth = depth.saturating_sub(1),
            b'\n' => (line, line_start) = (line + 1, from),
            _ if depth == 0 && text[..at].chars().next_back().is_none_or(|c| is_space(c) || c == '}') => {
                let Some(open) = selection(text, at) else { continue };
                let end = closing(text, open);
                let column = units(&text[line_start..at]);
                requests.extend(root_fields(&text[open..end]).into_iter().map(|field| Request { field: field.into(), line, column }));
                line += text[at..end].matches('\n').count();
                line_start = text[..end].rfind('\n').map_or(0, |feed| feed + 1);
                // Its closing brace is read with it.
                from = (end + 1).min(text.len());
            }
            _ => {}
        }
    }
    requests
}

/// The brace that opens the selection of the operation whose keyword stands at `at`.
fn selection(text: &str, at: usize) -> Option<usize> {
    let rest = &text[at..];
    let keyword = OPERATIONS.iter().find(|keyword| rest.starts_with(**keyword))?;
    if rest.as_bytes().get(keyword.len()).is_some_and(|byte| is_word_byte(*byte)) {
        return None;
    }
    // A unit is three bytes at most.
    let open = rest.bytes().take(3 * HEAD).position(|byte| byte == b'{')?;
    (units(&rest[..open]) < HEAD).then_some(at + open)
}

/// The brace that closes the one at `open`, or the end of the text.
fn closing(text: &str, open: usize) -> usize {
    let mut depth = 0;
    let brace = text.bytes().enumerate().skip(open).find(|(_, byte)| {
        depth += i32::from(*byte == b'{') - i32::from(*byte == b'}');
        depth == 0
    });
    brace.map_or(text.len(), |(at, _)| at)
}

/// The fields that a selection, given from its brace on, asks for itself, each once. An alias is not the name of one.
// port: src/extractors/plugins/shared/graphql-operations.ts#parseGqlOperationRootFields@96a3a5e5e39e
fn root_fields(selection: &str) -> Vec<&str> {
    let bytes = selection.as_bytes();
    let mut fields = Vec::new();
    let mut known = LookupSet::new();
    let (mut depth, mut parens) = (0usize, 0usize);
    let mut at = 0;
    while let Some(byte) = bytes.get(at) {
        at += 1;
        match byte {
            b'{' => depth += 1,
            b'}' => depth -= 1,
            b'(' => parens += 1,
            b')' => parens = parens.saturating_sub(1),
            _ if depth == 1 && parens == 0 && (byte.is_ascii_alphabetic() || *byte == b'_') => {
                let start = at - 1;
                at += bytes[at..].iter().take_while(|byte| is_word_byte(**byte)).count();
                let name = &selection[start..at];
                if !trim_start(&selection[at..]).starts_with(':') && known.insert(name) {
                    fields.push(name);
                }
            }
            _ => {}
        }
    }
    fields
}
