use link_api::ElementUse;
use link_shared::written::{is_capitalized, is_dotted_name, is_word, type_arguments};
use model::trim;
use std::borrow::Cow;

pub(crate) fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    element_type(written).map(Cow::Borrowed)
}

fn without_mark(written: &str) -> &str {
    let t = trim(written);
    t.strip_suffix(['?', '!']).map_or(t, trim)
}

fn class_named(written: &str) -> Option<&str> {
    Some(trim(written)).filter(|name| is_dotted_name(name) && is_capitalized(name))
}

/// The element of `[Club]`, `Set<Club>` or `Array<Club>?`. A dictionary holds pairs and has none.
// port: src/extractors/plugins/swift/collection-types.ts#elementType@d9a55c019136
pub(crate) fn element_type(written: &str) -> Option<&str> {
    let t = without_mark(written);
    let element = match t.strip_prefix('[') {
        Some(rest) => rest.strip_suffix(']')?,
        None => type_arguments(t).filter(|(name, _)| matches!(*name, "Array" | "Set" | "ContiguousArray" | "ArraySlice"))?.1,
    };
    class_named(element)
}

/// The value of `[String: Club]` and `Dictionary<String, Club>?`.
// port: src/extractors/plugins/swift/collection-types.ts#dictionaryValueType@52679ad81e8d
pub(crate) fn dictionary_value(written: &str) -> Option<&str> {
    let t = without_mark(written);
    let (key, value) = match t.strip_prefix('[') {
        Some(rest) => rest.strip_suffix(']')?.split_once(':')?,
        None => type_arguments(t).filter(|(name, _)| *name == "Dictionary")?.1.split_once(',')?,
    };
    let key = trim(key);
    let is_path = !key.is_empty() && key.chars().all(|c| is_word(c) || c == '.');
    class_named(value).filter(|_| is_path)
}
