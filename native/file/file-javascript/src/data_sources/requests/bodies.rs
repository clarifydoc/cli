//! What a request sends, as far as the source says it.

use file_tree::Node;
use js_regex::js_regex;

use super::names::local_initializer;
use super::{has_prop, object_prop_value};
use crate::index::Index;
use crate::records::{Further, Keyed, Schema};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// How many objects are read that stand one within the other.
const MOST_NESTED: u32 = 4;

/// How many lists are written that stand one within the other.
const MOST_LISTS: usize = 200;

/// The body that a call states: what `post` is given behind the address, or `body`, `data` and `json` of its options.
///
// port: src/extractors/plugins/javascript/data-sources.ts#bodyOf@a4dd07994f3d
// port: src/extractors/plugins/javascript/data-sources.ts#BODY_VERBS@6a49fc531401
pub fn body_of<'t>(index: &Index<'t>, verb: &str, given: &[Node<'t>], address: Option<Node<'t>>) -> Option<Schema<'t>> {
    let behind = match address {
        Some(address) => given.iter().position(|given| given.start() == address.start()).map_or(0, |at| at + 1),
        None => 1,
    };
    let stated = *given.get(behind)?;
    let has_body = matches!(&*verb.to_lowercase(), "post" | "put" | "patch");
    let body = if has_body && !is_options_object(stated) {
        stated
    } else {
        let options = Some(stated).filter(|stated| stated.is(kinds().object))?;
        ["body", "data", "json"].into_iter().find_map(|key| object_prop_value(options, key))?
    };
    body_schema(index, body, 0)
}

/// Whether an object says how to send a request, and is not what is sent.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isOptionsObject@bfb65412ee51
fn is_options_object(node: Node<'_>) -> bool {
    let has = |key: &str| has_prop(node, key);
    node.is(kinds().object) && ["method", "headers", "body", "credentials", "signal"].into_iter().any(has) && !has("data")
}

/// The shape of an object, also of one that a name holds or that `JSON.stringify` is given.
///
// port: src/extractors/plugins/javascript/data-sources.ts#bodySchema@fd8219cb2bf7
pub fn body_schema<'t>(index: &Index<'t>, node: Node<'t>, depth: u32) -> Option<Schema<'t>> {
    let (k, f) = (kinds(), fields());
    if depth > MOST_NESTED {
        return Some(Schema::default());
    }
    let node = node.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression])?;
    if node.is(k.call_expression) {
        let given = node.child(f.arguments).filter(|_| node.text_of(f.function) == Some("JSON.stringify"));
        return body_schema(index, given?.named_child(0)?, depth + 1);
    }
    if node.is(k.identifier) {
        let object = local_initializer(index, node).filter(|value| value.is(k.object))?;
        return body_schema(index, object, depth + 1);
    }
    if !node.is(k.object) {
        return None;
    }
    let mut properties = Keyed::default();
    properties.stand();
    let mut is_open = false;
    for member in node.named_children() {
        if member.is(k.shorthand_property_identifier) {
            properties.set(member.text(), type_of_value(index, local_initializer(index, member), depth));
        } else if member.is(k.pair) {
            let key = member.child(f.key);
            let quoted = key.filter(|key| key.is(k.string)).map(|key| strip_quotes(key.text()));
            let key = quoted.or_else(|| key.filter(|key| key.is(k.property_identifier)).map(Node::text));
            match key.filter(|key| !key.is_empty()) {
                Some(key) => properties.set(key, type_of_value(index, member.child(f.value), depth)),
                None => is_open = true,
            }
        } else if member.is(k.spread_element) {
            is_open = true;
        }
    }
    let additional_properties = is_open.then_some(Further::Allowed(true));
    Some(Schema { of: Some("object"), properties: Some(properties), additional_properties, ..Schema::default() })
}

/// The type of a value that is written down. Nothing is said of any other.
///
// port: src/extractors/plugins/javascript/data-sources.ts#typeOfValue@3a3705d3f677
fn type_of_value<'t>(index: &Index<'t>, value: Option<Node<'t>>, depth: u32) -> Schema<'t> {
    let k = kinds();
    let of = |of: &'static str| Schema { of: Some(of), ..Schema::default() };
    let (mut value, mut lists) = (value, 0);
    let mut inner = None;
    while let Some(node) = value {
        if node.is(k.array) && lists < MOST_LISTS {
            lists += 1;
            value = node.named_child(0);
            continue;
        }
        inner = Some(if node.is_one_of(&[k.string, k.template_string]) {
            of("string")
        } else if node.is(k.number) {
            of(if js_regex!(r"[.eE]").test(node.text()) { "number" } else { "integer" })
        } else if node.is_one_of(&[k.true_word, k.false_word]) {
            of("boolean")
        } else if node.is(k.null) {
            Schema { nullable: true, ..Schema::default() }
        } else if node.is(k.object) {
            body_schema(index, node, depth + lists as u32 + 1).unwrap_or_default()
        } else {
            Schema::default()
        });
        break;
    }
    let whole = (0..lists).fold(inner, |items, _| Some(Schema { items: items.map(Box::new), ..of("array") }));
    whole.unwrap_or_default()
}
