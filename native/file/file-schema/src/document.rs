//! The documents that a client keeps beside its code: `query Squad { club(id: 1) { name } }`.

use js_regex::{js_regex, units};
use lookup::LookupSet;
use model::type_text::closing_bracket;
use model::{begins_name, is_space, is_word_byte, trim_start};

use crate::text::{without_descriptions, without_hashes};

const OPERATIONS: [&str; 3] = ["query", "mutation", "subscription"];

/// The selection of an operation begins within so many UTF-16 units of its keyword.
const HEAD: usize = 400;

/// A field that an operation asks a server for, at the place of the operation.
pub struct Request {
    pub field: String,
    /// From 1.
    pub line: usize,
    /// From 0, in UTF-16 units.
    pub column: usize,
}

/// What the operations of a text, already without its descriptions, ask for: one request for each field.
// port: src/extractors/plugins/shared/graphql-operations.ts#extractGqlDocumentCalls@f4f9e41d2659
pub fn requests(text: &str) -> Vec<Request> {
    let text = &*without_hashes(text);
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
                let end = closing_bracket(text, open, (b'{', b'}')).unwrap_or(text.len());
                let column = units(&text[line_start..at]);
                requests.extend(root_fields(&text[open..end]).into_iter().map(|field| Request { field: field.into(), line, column }));
                line += text[at..end].matches('\n').count();
                line_start = text[at..end].rfind('\n').map_or(line_start, |feed| at + feed + 1);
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

/// The fields that the operation of a text asks for: its first one, or a selection without a keyword before it. A fragment asks
/// for nothing.
// port: src/extractors/plugins/shared/graphql-operations.ts#parseGqlOperationRootFields@96a3a5e5e39e
pub fn asked_fields(text: &str) -> Vec<String> {
    let text = without_descriptions(text);
    let text = &*without_hashes(&text);
    // Behind the last brace no keyword has one: it is not looked for from each of them.
    let braced = text.rfind('{').map_or("", |last| &text[..=last]);
    let open = match js_regex!(r"\b(query|mutation|subscription)\b[^{]*\{").exec(braced, 0) {
        Some(operation) => Some(operation.end() - 1),
        None => text.find('{').filter(|_| !js_regex!(r"\bfragment\b").test(text) && js_regex!(r"^\s*\{").test(text)),
    };
    let Some(open) = open else { return Vec::new() };
    let end = closing_bracket(text, open, (b'{', b'}')).unwrap_or(text.len());
    root_fields(&text[open..end]).into_iter().map(str::to_string).collect()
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
            _ if depth == 1 && parens == 0 && begins_name((*byte).into()) => {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_in_code_asks_for_the_fields_of_its_operation() {
        for (text, fields) in [
            ("query Squad($id: ID!) { club(id: $id) { name } all: players(first: $all) club }", "club,players"),
            ("fragment F on Club { name }\nmutation { sign }", "sign"),
            ("\"\"\" { x } \"\"\" # { y }\n { clubs { name } league", "clubs,league"),
            ("fragment F on Club { name }", ""),
            ("query Squad", ""),
            ("queryKey { a }", ""),
            ("{ player } # {\nquery", "player"),
            ("query query mutation { club }", "club"),
            ("clubs { name }", ""),
        ] {
            assert_eq!(asked_fields(text).join(","), fields, "{text}");
        }
    }
}
