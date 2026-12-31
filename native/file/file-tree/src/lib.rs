//! The syntax tree of a file, read with a grammar of tree-sitter and copied once.
//!
//! A language has its grammar in its own crate and says there which kinds and fields it reads ([`kinds!`]); this one names
//! none.

mod family;
mod grammar;
mod offsets;
mod read;
mod tree;

pub use family::Family;
pub use grammar::Names;
pub use read::read;
pub use tree::{Children, Node, Tree, Walk};
pub use tree_sitter_language::LanguageFn;
