//! Bash scripts (`src/extractors/plugins/bash/`): their grammar.

use file_tree::LanguageFn;

unsafe extern "C" {
    fn tree_sitter_bash() -> *const ();
}

/// The grammar of the npm package `tree-sitter-bash`, which the build script compiles.
// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const GRAMMAR: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_bash) };

#[cfg(test)]
mod tests;
