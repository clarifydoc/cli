use link_api::TupleElements;
use link_shared::written::{after_word, trim_start};
use model::trim;
use std::borrow::Cow;

/// The types in `[Club, Player]`, also read-only and with names (`[club: Club, player: Player]`). Nothing for an array, and
/// nothing where an element is a rest or may be missing.
// port: src/extractors/plugins/javascript/tuple-elements.ts#tupleElementsText@b28e72bc8bf8
pub(crate) fn tuple_elements(written: &str) -> Option<TupleElements<'_>> {
    let text = trim(written);
    let text = after_word(text, "readonly").unwrap_or(text);
    if !text.starts_with('[') || !text.ends_with(']') {
        return None;
    }
    let (mut elements, mut depth, mut start, mut before) = (Vec::new(), 0i32, 1, '\0');
    for (at, c) in text.char_indices() {
        match c {
            // the arrow of a function type
            '>' if before == '=' => {}
            '[' | '(' | '<' | '{' => depth += 1,
            ']' | ')' | '>' | '}' => {
                depth -= 1;
                // The bracket that opens has closed before the end: `[A, B][]`, an array of tuples.
                if depth == 0 && at < text.len() - 1 {
                    return None;
                }
            }
            ',' if depth == 1 => {
                elements.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
        before = c;
    }
    elements.push(&text[start..text.len() - 1]);
    let types: Option<Vec<Cow<str>>> = elements.into_iter().map(|element| required(trim(element)).map(Cow::Borrowed)).collect();
    types.map(TupleElements::InOrder)
}

/// The type of an element without its name; nothing for one that is empty, a rest or may be missing.
fn required(element: &str) -> Option<&str> {
    let is_name = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '$');
    let behind = element.trim_start_matches(is_name);
    let labelled = !element.starts_with(|c: char| c.is_ascii_digit()) && behind.len() < element.len();
    let written = trim_start(behind).strip_prefix(':').filter(|_| labelled).map_or(element, trim_start);
    let optional = labelled && behind.strip_prefix('?').is_some_and(|rest| trim_start(rest).starts_with(':'));
    let is_open = optional || written.is_empty() || written.starts_with("...") || written.starts_with('?') || written.ends_with('?');
    (!is_open).then_some(written)
}
