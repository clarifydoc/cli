use link_api::TupleElements;
use link_shared::written::{after_word, trim_end, trim_start, type_arguments};
use link_shared::{split_top_level, Split, Tail};
use model::trim;
use std::borrow::Cow;

/// The types in a `std::pair` and a `std::tuple`, and the key and the value of a map: an iterator over it has the two at the same
/// places.
// port: src/extractors/plugins/cpp/manifest.ts#cppTupleElements@b4e21c83e022
pub(crate) fn tuple_elements(written: &str) -> Option<TupleElements<'_>> {
    let text = trim(written);
    let text = after_word(text, "const").unwrap_or(text);
    let in_std = text.strip_prefix("std").and_then(|rest| trim_start(rest).strip_prefix("::"));
    let (name, inner) = type_arguments(trim_end(in_std.map_or(text, trim_start).trim_end_matches('&')))?;
    let is_map = name.ends_with("map");
    if !matches!(name, "pair" | "tuple" | "map" | "multimap" | "unordered_map" | "unordered_multimap") {
        return None;
    }
    let mut parts = split_top_level(inner, Split { brackets: "<>()", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() });
    if parts.contains(&"") {
        return None;
    }
    parts.truncate(if is_map { 2 } else { parts.len() });
    Some(TupleElements::InOrder(parts.into_iter().map(Cow::Borrowed).collect()))
}
