//! Where the values of a request go in the tree of a file: `src/extractors/plugins/shared/handler-taint.ts`, the same walk for
//! each language that has one. Not written yet: nothing is found.

use file_program::Taint;
use tree_sitter::Tree;

/// What a language says of its handlers, of what they read of a request and of the calls that must not have it (`TaintSpec`).
pub struct TaintSpec {}

/// Follows the values of requests through the functions of a tree. `text` is what the tree was made of.
pub fn followed<'t>(_tree: &Tree, _text: &'t str, _spec: &TaintSpec) -> Taint<'t> {
    Taint::default()
}
