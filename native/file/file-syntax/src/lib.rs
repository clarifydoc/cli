//! What is read of a file through its tree, for a language with a grammar: what the tree-sitter path of
//! `src/core/file-analyzer.ts` adds to what the extractors of a plugin find.
//!
//! A language gives a [`Syntax`]: its grammar, a function that walks the tree once and says what it found ([`Found`]), and
//! tables. It works with the numbers of kinds and fields, which it looks up by their names once (`Reader::kind`). All that
//! follows from what was found is here, and names no language: which calls stay and what they are, the complexity of a
//! function, the types it names, the sentence above it, the errors of the tree, the frameworks, and the JSON.

mod analysis;
mod calls;
mod complexity;
mod found;
mod places;

pub use analysis::{analysis, Prepared, Syntax};
pub use calls::{Call, Calls};
pub use complexity::{Complexity, Decisions};
pub use found::{Found, Function, Import, Runs, TestCase};
pub use places::Places;
