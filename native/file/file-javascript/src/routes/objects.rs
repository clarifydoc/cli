//! Objects of a table of routes, and the names at the top of a module that hold one.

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
        let declarators = declaration.named_children().filter(|child| child.is(kinds().variable_declarator));
        declarators.map(move |declarator| Declared { declarator, is_const, is_exported })
    })
}

/// What stands under `x as T`, `x satisfies T` and `(x)`.
pub fn untyped(value: Node<'_>) -> Option<Node<'_>> {
    value.under(&[kinds().as_expression, kinds().satisfies_expression, kinds().parenthesized_expression])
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

/// `key.replace(/^['"]|['"]$/g, "")`: a key as it is written, without a quote at each end.
pub fn key_of_text(written: &str) -> &str {
    let written = written.strip_prefix(['\'', '"']).unwrap_or(written);
    written.strip_suffix(['\'', '"']).unwrap_or(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use js_regex::js_regex;

    #[test]
    fn a_key_loses_one_quote_at_each_end() {
        for text in ["'club'", "\"club\"", "club", "'club", "club\"", "''club''", "'", "''", "", "🏆'"] {
            assert_eq!(key_of_text(text), js_regex!(r#"^['"]|['"]$"#, "g").replace(text, ""), "{text}");
        }
    }
}
