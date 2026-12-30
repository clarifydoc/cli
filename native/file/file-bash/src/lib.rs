//! Bash scripts (`src/extractors/plugins/bash/`): their grammar.

use file_module::{Language, Open};
use file_tree::LanguageFn;

unsafe extern "C" {
    fn tree_sitter_bash() -> *const ();
}

/// The grammar of the npm package `tree-sitter-bash`, which the build script compiles.
// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const GRAMMAR: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_bash) };

pub const LANGUAGES: [Language; 0] = [];

/// The reader of the module.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Open::of(LANGUAGES)
}

#[cfg(test)]
mod tests;
