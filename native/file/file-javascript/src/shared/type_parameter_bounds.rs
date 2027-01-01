//! The names that the list of type parameters of a declaration binds.

use std::sync::LazyLock;

use file_tree::Node;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::syntax::{fields, kinds, kinds_where, Steps};

/// The names of `<Player, Squad extends Club>` at a declaration, and nothing where it has no list or none of them is a name.
///
// port: src/extractors/plugins/shared/type-parameter-bounds.ts#typeParameterNamesOf@5054510e4c6e
pub fn type_parameter_names_of<'t>(_: &Index<'t>, declaration: Node<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let list = declaration.child(f.type_parameters).or_else(|| declaration.named_children().find(|child| child.is(k.type_parameters)));
    let entries = list.into_iter().flat_map(Node::named_children).filter(|entry| entry.is(k.type_parameter));
    entries.filter_map(|entry| Some(parameter_name(entry)?.text())).filter(|name| is_name(name)).map(Text::Borrowed).collect()
}

/// The node of the name of a type parameter.
///
// port: src/extractors/plugins/shared/type-parameter-bounds.ts#NAME_NODE@f88d01a0c117
fn parameter_name(entry: Node<'_>) -> Option<Node<'_>> {
    static NAMES: LazyLock<Vec<u16>> = LazyLock::new(|| kinds_where(|name| name == "identifier" || name.ends_with("_identifier")));
    let named = entry.child(fields().name).or_else(|| entry.named_children().find(|child| NAMES.contains(&child.kind())));
    named.or_else(|| entry.named_child(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    #[test]
    fn a_list_binds_its_names() {
        with_tree("function pick<const Player, Squad extends Club = Club>() {}", |index| {
            assert_eq!(type_parameter_names_of(index, first(index, kinds().function_declaration)), ["Player", "Squad"]);
        });
        with_tree("function pick() {}", |index| assert!(type_parameter_names_of(index, first(index, kinds().function_declaration)).is_empty()));
    }
}
