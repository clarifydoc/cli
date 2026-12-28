use link_api::TupleElements;
use link_shared::written::{is_name, matching_paren, trim_end, trim_start};
use link_shared::{split_top_level, Split, Tail};
use model::trim;
use std::borrow::Cow;

/// Stands for `->` while a list is cut, so that its `>` closes no bracket.
const ARROW: char = '\u{2192}';

/// The types in `(Club, Player)`, with or without labels. Nothing for one that may be missing, and nothing for one element alone,
/// which is only a type in brackets.
// port: src/extractors/plugins/swift/tuple-elements.ts#swiftTupleElements@1a7487bc7729
pub(crate) fn tuple_elements(written: &str) -> Option<TupleElements<'_>> {
    let text = trim(written);
    // The bracket that opens is the one that closes at the end: `(A, B) -> (C)` is the type of a function.
    matching_paren(text, 0).filter(|close| text.starts_with('(') && *close == text.len() - 1)?;
    let inner = &text[1..text.len() - 1];
    let list = Split { brackets: "()<>[]", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() };
    let elements: Vec<Cow<str>> = if inner.contains("->") || inner.contains(ARROW) {
        let marked = inner.replace("->", ARROW.encode_utf8(&mut [0; 3]));
        split_top_level(&marked, list).into_iter().map(|element| Cow::Owned(without_label(&element.replace(ARROW, "->")).to_owned())).collect()
    } else {
        split_top_level(inner, list).into_iter().map(|element| Cow::Borrowed(without_label(element))).collect()
    };
    (elements.len() >= 2 && !elements.iter().any(|element| element.is_empty())).then_some(TupleElements::InOrder(elements))
}

fn without_label(element: &str) -> &str {
    element.split_once(':').filter(|(label, _)| is_name(trim_end(label))).map_or(element, |(_, rest)| trim_start(rest))
}
