//! The names that a type binds inside itself. Each is a placeholder there, as the name of a type parameter is.

use file_tree::Node;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::shared::type_parameter_bounds::type_parameter_names_of;
use crate::syntax::{fields, kinds, Steps};

/// `infer Player` of a conditional type, and the key of `[Key in keyof Club]`.
///
// port: src/extractors/plugins/javascript/type-binders.ts#typeBinderNames@3147dc79251f
pub fn type_binder_names<'t>(_: &Index<'t>, of: Option<Node<'t>>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let named = of.into_iter().flat_map(Node::and_below).filter_map(|node| match node.kind() {
        kind if kind == k.infer_type => node.named_child(0),
        kind if kind == k.mapped_type_clause => node.child(f.name),
        _ => None,
    });
    named.map(Node::text).filter(|name| is_name(name)).map(Text::Borrowed).collect()
}

/// What a declaration of a function binds for the types that it writes: its own list, and what its parameters and its answer
/// bind inside. Often nothing.
///
// port: src/extractors/plugins/javascript/type-binders.ts#functionTypeNames@671469a54278
pub fn function_type_names<'t>(index: &Index<'t>, declaration: Node<'t>) -> Vec<Text<'t>> {
    bound_names(index, declaration, &[fields().parameters, fields().return_type])
}

/// What an alias of a type binds.
///
// port: src/extractors/plugins/javascript/type-binders.ts#aliasTypeNames@b0ae14322190
pub fn alias_type_names<'t>(index: &Index<'t>, declaration: Node<'t>) -> Vec<Text<'t>> {
    bound_names(index, declaration, &[fields().value])
}

/// The names of the list and those bound in the types of these fields, each once.
fn bound_names<'t>(index: &Index<'t>, declaration: Node<'t>, written: &[u16]) -> Vec<Text<'t>> {
    let mut names: Vec<Text> = Vec::new();
    let inside = written.iter().flat_map(|field| type_binder_names(index, declaration.child(*field)));
    for name in type_parameter_names_of(index, declaration).into_iter().chain(inside) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    #[test]
    fn a_declaration_binds_its_list_and_what_its_types_bind() {
        let text = "function pick<Club>(of: Club extends Squad<infer Player> ? Player : never): { [Key in keyof Club]: Club[Key] } {}
type Named<Club> = { [Key in Club]: Club extends Squad<infer Club> ? Key : never };";
        with_tree(text, |index| {
            assert_eq!(function_type_names(index, first(index, kinds().function_declaration)), ["Club", "Player", "Key"]);
            assert_eq!(alias_type_names(index, first(index, kinds().type_alias_declaration)), ["Club", "Key"]);
        });
        with_tree("type Named = Club;", |index| assert!(alias_type_names(index, first(index, kinds().type_alias_declaration)).is_empty()));
    }
}
