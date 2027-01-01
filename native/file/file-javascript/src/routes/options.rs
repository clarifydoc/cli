//! What a call is given in an object: `{ method: "GET", handler: listClubs }`.

use file_tree::Node;

use super::objects::pairs;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// The value of a key, quoted or not. Of two pairs with one key the last counts.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#pairsOf@c58427b9b03e
pub fn option<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    let f = fields();
    pairs(object).filter(|pair| pair.text_of(f.key).map(strip_quotes) == Some(key)).filter_map(|pair| pair.child(f.value)).last()
}

/// What a string holds.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#stringValue@f31d710c6f37
pub fn string_value(node: Node<'_>) -> Option<&str> {
    node.is(kinds().string).then(|| strip_quotes(node.text()))
}

/// The strings of a list, without what else stands in it.
pub fn strings_in<'t>(list: Node<'t>) -> impl Iterator<Item = &'t str> {
    list.named_children().filter(move |_| list.is(kinds().array)).filter_map(string_value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    #[test]
    fn the_last_pair_with_a_key_counts() {
        with_tree("play({ 'club': 1, kit: ['a', b, `c`, 'd'], club: 'two', [cup]: 3, goal() {} });", |index| {
            let object = first(index, kinds().object);
            let text = |key| option(object, key).map(Node::text);
            assert_eq!(["club", "[cup]", "goal", "cup"].map(text), [Some("'two'"), Some("3"), None, None]);
            assert_eq!(option(object, "club").and_then(string_value), Some("two"));
            assert_eq!(strings_in(option(object, "kit").unwrap()).collect::<Vec<_>>(), ["a", "d"]);
            assert_eq!(strings_in(object).count(), 0);
        });
    }
}
