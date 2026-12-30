//! The syntax tree of a file, read with a grammar of tree-sitter and copied once.
//!
//! A language has its grammar and the numbers of its kinds and fields in its own crate; this one names none. A module
//! holds one grammar and one [`Reader`], which reads one file after the other.

mod offsets;
mod reader;
mod tree;

pub use reader::Reader;
pub use tree::{Children, Node, Tree, Walk};
pub use tree_sitter_language::LanguageFn;
