//! The grammar of Rust that every crate that reads Rust walks (`rust-reader`, `file/file-rust`): `tree-sitter-rust` with a
//! rule of our own (`grammars/tree-sitter-rust/`, made by `scripts/build-grammar-copies.mjs`), which the build script
//! compiles.

use tree_sitter_language::LanguageFn;

unsafe extern "C" {
    fn tree_sitter_rust() -> *const ();
}

// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const LANGUAGE: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_rust) };
