//! What a language says of the element of a declared collection.

use std::borrow::Cow;

use link_api::ElementUse;
use model::collection_element::collection_element_text;

/// The hook of a language whose types are written as [`collection_element_text`] knows them.
pub fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    collection_element_text(written)
}
