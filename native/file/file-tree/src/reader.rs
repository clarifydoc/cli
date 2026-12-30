//! Reads texts with one grammar.

use tree_sitter::{Language, LanguageError, Parser};
use tree_sitter_language::LanguageFn;

use crate::offsets::Offsets;
use crate::tree::Tree;

/// A grammar and what the runtime keeps between two texts.
pub struct Reader {
    language: Language,
    parser: Parser,
}

impl Reader {
    /// An error where the runtime does not know the version the grammar was made in.
    pub fn new(grammar: LanguageFn) -> Result<Self, LanguageError> {
        let language = Language::from(grammar);
        let mut parser = Parser::new();
        parser.set_language(&language)?;
        Ok(Reader { language, parser })
    }

    /// The number of a kind of named node, nothing for a name the grammar has not. A language checks its numbers with it.
    pub fn kind(&self, name: &str) -> Option<u16> {
        let kind = self.language.id_for_node_kind(name, true);
        (kind != 0).then_some(kind)
    }

    /// Every kind a node can have: its number, its name and whether it is a named one.
    pub fn kinds(&self) -> impl Iterator<Item = (u16, &str, bool)> {
        let of = |kind| Some((kind, self.language.node_kind_for_id(kind)?, self.language.node_kind_is_named(kind)));
        (0..self.language.node_kind_count() as u16).filter_map(of)
    }

    pub fn kind_name(&self, kind: u16) -> &str {
        self.language.node_kind_for_id(kind).unwrap_or("")
    }

    /// The number of a field, nothing for a name the grammar has not.
    pub fn field(&self, name: &str) -> Option<u16> {
        self.language.field_id_for_name(name).map(u16::from)
    }

    /// The tree of a text, nothing where the runtime gives none.
    ///
    /// The other side reads UTF-16, and where a text has an error the runtime weighs what it leaves out by its length: in
    /// UTF-8 another length, and so now and then another tree. Such a text is read again as UTF-16. Without an error both
    /// trees are the same.
    pub fn read<'t>(&mut self, text: &'t str) -> Option<Tree<'t>> {
        let tree = self.parser.parse(text, None)?;
        if !tree.root_node().has_error() {
            return Some(Tree::copy(&tree, text, &Offsets::Utf8));
        }
        drop(tree);
        let units: Vec<u16> = text.encode_utf16().collect();
        let tree = self.parser.parse_utf16_le(&units, None)?;
        Some(Tree::copy(&tree, text, &Offsets::utf16(text, units.len())))
    }
}
