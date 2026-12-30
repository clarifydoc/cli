//! The grammar of Go that both readers of Go walk (`go-reader`, `file/file-go`): `tree-sitter-go` with a rule of our own
//! (`grammars/tree-sitter-go/`, made by `scripts/build-grammar-copies.mjs`), which the build script compiles.

use tree_sitter_language::LanguageFn;

unsafe extern "C" {
    fn tree_sitter_go() -> *const ();
}

// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const LANGUAGE: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_go) };
