use link_api::ElementUse;
use link_shared::written::{is_dotted_name, type_arguments};
use model::trim;
use std::borrow::Cow;

/// The element of `[Club]`, `Set<Club>` or `Array<Club>?`. A dictionary holds pairs and has none.
// port: src/extractors/plugins/swift/collection-types.ts#elementType@d9a55c019136
pub(crate) fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    let t = trim(written);
    let t = t.strip_suffix(['?', '!']).map_or(t, trim);
    let element = match t.strip_prefix('[') {
        Some(rest) => rest.strip_suffix(']')?,
        None => type_arguments(t).filter(|(name, _)| matches!(*name, "Array" | "Set" | "ContiguousArray" | "ArraySlice"))?.1,
    };
    let named = |element: &&str| is_dotted_name(element) && element.starts_with(|first: char| first.is_ascii_uppercase());
    Some(trim(element)).filter(named).map(Cow::Borrowed)
}
