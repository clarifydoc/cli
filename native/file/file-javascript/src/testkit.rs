//! What the tests of this crate share.

use file_core::File;
use file_tree::Node;

use crate::index::Index;
use crate::records::Column;
use crate::{read, Grammar};

/// The tree of a text in TypeScript with JSX, which reads almost all of JavaScript too.
pub fn with_tree<R>(text: &str, ask: impl FnOnce(&Index) -> R) -> R {
    with_grammar(Grammar::Tsx, text, ask)
}

pub fn with_grammar<R>(grammar: Grammar, text: &str, ask: impl FnOnce(&Index) -> R) -> R {
    let tree = read(grammar, text).expect("there is a tree");
    ask(&Index::new(&File { text, ..File::default() }, &tree, "typescript", false))
}

/// The first node of a kind.
pub fn first<'t>(index: &Index<'t>, kind: u16) -> Node<'t> {
    index.tree.nodes().find(|node| node.kind() == kind).expect("there is a node of this kind")
}

/// The first node with this text, the innermost one of those that have it.
pub fn at<'t>(index: &Index<'t>, text: &str) -> Node<'t> {
    let mut node = index.tree.nodes().find(|node| node.text() == text).expect("there is a node with this text");
    while let Some(inner) = node.children().find(|child| child.text() == text) {
        node = inner;
    }
    node
}

/// What a record, or a list of them, is in the analysis of a file.
pub fn json_of(record: &impl Column) -> String {
    model::Writer::text_of(|out| record.write(out))
}
