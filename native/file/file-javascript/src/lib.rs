//! The trees of JavaScript and TypeScript (`src/extractors/plugins/javascript/`), component files among them.
//!
//! It gives trees and reads no facts from them: no manifest names this module, so TypeScript still reads these files.
//!
//! Three grammars read them: `javascript` for a text in JavaScript, with JSX in it or without, `tsx` for one in TypeScript in
//! a file with the ending of JSX, and `typescript` for every other. Their kinds and fields have one numbering here
//! ([`file_tree::Family`]), so an extractor names a kind once and walks all three trees:
//!
//! ```text
//! file_tree::kinds! { file_javascript::family(); kinds: class_body, jsx_element; fields: body, name; }
//! ```

use std::sync::LazyLock;

use file_core::{Answer, Spec};
use file_module::{Language, Open};
use file_tree::{Family, Tree};

/// A grammar, as its place in the family.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Grammar {
    /// The first, because it has the most names: only `type_assertion` and a few of JavaScript's are not among them.
    Tsx,
    TypeScript,
    JavaScript,
}

impl Grammar {
    /// The grammar that reads the text of a file. The language is that of the text: a component file whose script says no
    /// language is one in JavaScript. The path is that of the file, for a component file too.
    // port: src/parsers/parser-manager.ts#resolveGrammarKey@489daa3e7f2a
    // port: src/extractors/plugins/javascript/manifest.ts#typescriptManifest.keyForFile@174b62ae0e8c
    pub fn of(language: &str, path: &str) -> Self {
        if language == "javascript" {
            Grammar::JavaScript
        } else if path.ends_with(".tsx") || path.ends_with(".jsx") {
            Grammar::Tsx
        } else {
            Grammar::TypeScript
        }
    }
}

/// The three grammars with one numbering of their kinds and fields.
pub fn family() -> &'static Family {
    static FAMILY: LazyLock<Family> = LazyLock::new(|| Family::of(&[tsx_grammar::LANGUAGE, typescript_grammar::LANGUAGE, javascript_grammar::LANGUAGE]));
    &FAMILY
}

/// The tree of a text, or why there is none. The text is the one that TypeScript hands to its grammar: for a component file
/// what `preprocess` leaves of it.
pub fn read(grammar: Grammar, text: &str) -> Result<Tree<'_>, String> {
    family().read(grammar as usize, text)
}

pub const LANGUAGES: [Language; 2] = [("typescript", &TREE_ONLY), ("javascript", &TREE_ONLY)];

/// A file is parsed, and then left to TypeScript.
const TREE_ONLY: Spec = Spec {
    read: Some(|file, _, _| {
        let tree = read(Grammar::of(file.language, file.path), file.text)?;
        Err(Answer::Failed(format!("{} nodes, and nothing reads them yet", tree.root().end_index())))
    }),
    ..Spec::NONE
};

/// The reader of the module.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Open::of(LANGUAGES)
}

#[cfg(test)]
mod tests;
