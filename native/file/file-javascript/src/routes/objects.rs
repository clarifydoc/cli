//! Objects of a table of routes, and the names at the top of a module that hold one.

use file_tree::Node;

use crate::index::Index;
use crate::shared::node_helpers::{declarators, strip_quotes};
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

/// The key of a pair as it is written, a string without its quotes.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#keyOf@3d7754233471
// port: src/extractors/plugins/javascript/routes/trpc.ts#keyOf@3d7754233471
pub fn any_key<'t>(pair: Node<'t>) -> Option<&'t str> {
    let key = pair.child(fields().key)?;
    Some(if key.is(kinds().string) { strip_quotes(key.text()) } else { key.text() })
}

/// The value of the first pair whose key is written so.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#propValue@04150b9cdbc1
pub fn property<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    pairs(object).find(|pair| pair.text_of(fields().key) == Some(key))?.child(fields().value)
}
