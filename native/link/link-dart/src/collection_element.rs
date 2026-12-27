use link_api::ElementUse;
use link_shared::collection_element_text;
use std::borrow::Cow;

/// The types of this language are written as the shared reader knows them.
pub(crate) fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    collection_element_text(written)
}
