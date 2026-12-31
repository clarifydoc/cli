//! The grammar of TypeScript (npm package `tree-sitter-typescript`), which the build script compiles. Its scanner is the file `common/scanner.h`, which
//! the package has for its two grammars.

use tree_sitter_language::LanguageFn;

unsafe extern "C" {
    fn tree_sitter_typescript() -> *const ();
}

// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const LANGUAGE: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_typescript) };
