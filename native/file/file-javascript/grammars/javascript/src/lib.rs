//! The grammar of JavaScript, JSX in it (npm package `tree-sitter-javascript`), which the build script compiles.

use tree_sitter_language::LanguageFn;

unsafe extern "C" {
    fn tree_sitter_javascript() -> *const ();
}

// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const LANGUAGE: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_javascript) };
