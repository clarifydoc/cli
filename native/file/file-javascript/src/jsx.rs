//! The elements of JSX, their tags and what those say.

use file_tree::Node;

use crate::syntax::{fields, Steps};

mod names {
    file_tree::kinds! {
        crate::family();
        kinds: jsx_attribute, jsx_element, jsx_opening_element, jsx_self_closing_element, string_fragment;
        fields: open_tag;
    }
}

pub use names::kinds as jsx_kinds;

/// The tag that says the name and the attributes of an element: one that closes itself, or the one that opens it.
pub fn is_tag(node: Node) -> bool {
    node.is_one_of(&[jsx_kinds().jsx_self_closing_element, jsx_kinds().jsx_opening_element])
}

pub fn is_element(node: Node) -> bool {
    node.is_one_of(&[jsx_kinds().jsx_self_closing_element, jsx_kinds().jsx_element])
}

/// The tag of an element.
pub fn tag_of(element: Node<'_>) -> Option<Node<'_>> {
    if element.is(jsx_kinds().jsx_element) {
        element.child_at(0)
    } else {
        Some(element)
    }
}

/// The name of a tag. One without a name, `<>`, has its last sign.
// port: src/extractors/plugins/javascript/routes/react-router.ts#tagOf@94e4f50bf0c9
pub fn tag_name<'t>(tag: Node<'t>) -> Option<&'t str> {
    tag.child(fields().name).or_else(|| tag.child_at(1)).map(Node::text)
}

/// The attributes of a tag, each with its name.
pub fn attributes<'t>(tag: Node<'t>) -> impl Iterator<Item = (&'t str, Node<'t>)> {
    tag.children().filter_map(|child| Some((attribute_name(child)?, child)))
}

/// The first attribute of this name on a tag.
// port: src/extractors/plugins/javascript/routes/react-router.ts#routeAttrRaw@0588120bb75a
pub fn attribute<'t>(tag: Node<'t>, name: &str) -> Option<Node<'t>> {
    attributes(tag).find(|(found, _)| *found == name).map(|(_, attribute)| attribute)
}

/// The name of a child of a tag that is an attribute.
pub fn attribute_name<'t>(child: Node<'t>) -> Option<&'t str> {
    if !child.is(jsx_kinds().jsx_attribute) {
        return None;
    }
    child.child(fields().name).or_else(|| child.child_at(0)).map(Node::text).filter(|name| !name.is_empty())
}

/// `onSave`: an attribute that takes what happens.
// port: src/extractors/plugins/javascript/interactive-elements.ts#isEventProp@9d74f1a933c9
pub fn is_event_prop(name: &str) -> bool {
    name.strip_prefix("on").is_some_and(|event| event.starts_with(|first: char| first.is_ascii_uppercase()))
}

/// A tag with a capital is one of a component.
pub fn is_component(tag: &str) -> bool {
    tag.starts_with(|first: char| first.is_ascii_uppercase())
}
