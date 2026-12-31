//! Reads a text with a grammar.

use tree_sitter::{Language, Parser};
use tree_sitter_language::LanguageFn;

use crate::family::Numbers;
use crate::offsets::Offsets;
use crate::tree::Tree;

/// The tree of a text, or why there is none: the runtime does not know the version the grammar was made in, or gives none.
///
/// The other side reads UTF-16, and where a text has an error the runtime weighs what it leaves out by its length: in UTF-8
/// another length, and so now and then another tree. Such a text is read again as UTF-16. Without an error both trees are
/// the same.
pub fn read(grammar: LanguageFn, text: &str) -> Result<Tree<'_>, String> {
    read_as(grammar, None, text)
}

/// The same, with the numbers of a family for those of the grammar.
pub(crate) fn read_as<'t>(grammar: LanguageFn, numbers: Option<&Numbers>, text: &'t str) -> Result<Tree<'t>, String> {
    const NO_TREE: &str = "the runtime gives no tree";
    let mut parser = Parser::new();
    parser.set_language(&Language::from(grammar)).map_err(|error| error.to_string())?;
    let tree = parser.parse(text, None).ok_or(NO_TREE)?;
    if !tree.root_node().has_error() {
        return Ok(Tree::copy(&tree, text, &Offsets::Utf8, numbers));
    }
    drop(tree);
    let units: Vec<u16> = text.encode_utf16().collect();
    let tree = parser.parse_utf16_le(&units, None).ok_or(NO_TREE)?;
    Ok(Tree::copy(&tree, text, &Offsets::utf16(text, units.len()), numbers))
}
