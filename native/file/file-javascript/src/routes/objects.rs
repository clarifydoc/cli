//! Objects of a table of routes, and the names at the top of a module that hold one.

use crate::shared::node_helpers::declarators;
use file_tree::Node;

use crate::index::Index;
use crate::syntax::{fields, kinds, Steps};

/// A name that `const` or `let` binds at the top of a module.
pub struct Declared<'t> {
    pub declarator: Node<'t>,
    pub is_const: bool,
    pub is_exported: bool,
}

pub fn declared_at_top<'t>(index: &Index<'t>) -> impl Iterator<Item = Declared<'t>> {
    let k = kinds();
    let declarations = index.tree.root().named_children().filter_map(|statement| {
        let is_exported = statement.is(k.export_statement);
        let declaration = if is_exported { statement.named_children().find(|child| child.is(k.lexical_declaration)) } else { Some(statement) };
        declaration.filter(|declaration| declaration.is(k.lexical_declaration)).map(|declaration| (declaration, is_exported))
    });
    declarations.flat_map(|(declaration, is_exported)| {
        let is_const = declaration.text().starts_with("const");
        let declarators = declarators(declaration);
        declarators.map(move |declarator| Declared { declarator, is_const, is_exported })
    })
}

pub fn pairs(object: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    object.named_children().filter(|child| child.is(kinds().pair))
}

/// The value of the first pair whose key is written so.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#propValue@04150b9cdbc1
pub fn property<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    pairs(object).find(|pair| pair.text_of(fields().key) == Some(key))?.child(fields().value)
}
