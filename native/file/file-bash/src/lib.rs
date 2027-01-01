//! Bash scripts and the tests of bats (`src/extractors/plugins/bash/`): what is Bash's own of reading one through its tree.
//!
//! A command is all there is: a call of a function, a file that is loaded or run, a request, a query. So each is looked at
//! once, on one walk. A function has no declared parameters, and a script no classes, exports or types.

mod bats;
mod commands;
mod folders;
mod imports;
mod kinds;
mod path;
mod sources;

use std::sync::LazyLock;

use file_core::docs::HASH_DOCS;
use file_core::{Calls, Function, Spec};
use file_module::{Language, Open};
use file_syntax::{take_call, Complexity, Found, Places, Syntax};
use file_tree::{LanguageFn, Names, Node, Tree};
use js_regex::js_regex;

use crate::commands::{is_call, program, word};
use crate::imports::Imports;
use crate::kinds::{kinds, DECISIONS};
use crate::sources::Sources;

unsafe extern "C" {
    fn tree_sitter_bash() -> *const ();
}

/// The grammar of the npm package `tree-sitter-bash`, which the build script compiles.
// SAFETY: the function is the one a grammar of tree-sitter has for this.
pub const GRAMMAR: LanguageFn = unsafe { LanguageFn::from_raw(tree_sitter_bash) };

pub const LANGUAGES: [Language; 1] = [("bash", &BASH)];

const BASH: Spec = Spec {
    read: Some(|file, spec, hints| file_syntax::analysis(file, spec, hints, &SYNTAX)),
    // port: src/extractors/plugins/bash/manifest.ts#bashManifest@a20a965e8f0a
    names_test: |path| js_regex!(r"(?:^|\/)tests?\/.*\.(?:sh|bash)$").test(path) || js_regex!(r"_test\.(?:sh|bash)$").test(path) || path.ends_with(".bats"),
    ..Spec::NONE
};

static SYNTAX: Syntax = Syntax {
    grammar: GRAMMAR,
    prepare: Some(bats::prepare),
    read,
    complexity: LazyLock::new(|| Complexity::new(&Names::of(GRAMMAR), &DECISIONS)),
    // port: src/extractors/plugins/bash/meta.ts#bashMeta@489bfe186993
    request_roots: &["curl", "wget", "http", "https"],
    docs: Some(&HASH_DOCS),
};

/// A function around the commands that are read.
struct Around {
    /// Where the function ends, and its body, by the places of nodes.
    end: usize,
    body: std::ops::Range<usize>,
    /// Its place in the list of calls. None: it is part of what the grammar could not read, and is no function of the file.
    calls: Option<usize>,
}

// port: src/extractors/plugins/bash/functions.ts#BashFunctionExtractor.collectFunctions@2461b298138a
fn read<'t>(tree: &'t Tree<'t>) -> Found<'t> {
    let kinds = kinds();
    let mut functions: Vec<Function> = Vec::new();
    // Those outside of every function, and those of each.
    let mut calls = vec![Calls::default()];
    let mut imports = Imports::default();
    let mut sources = Sources::default();
    let mut places = Places::default();
    let mut around: Vec<Around> = Vec::new();
    // Functions and imports are looked for along named nodes only: what is below another one lies before this place.
    let mut unnamed_until = 0;
    for node in tree.nodes() {
        let (at, kind) = (node.index(), node.kind());
        while around.last().is_some_and(|function| function.end <= at) {
            around.pop();
        }
        let is_seen = at >= unnamed_until && node.is_named();
        if at >= unnamed_until && !is_seen {
            unnamed_until = node.end_index();
        }
        if is_seen {
            imports.statement(node, kinds);
        }
        if kind == kinds.command {
            let word = word(node, kinds);
            let program = word.and_then(program);
            if is_seen {
                imports.command(node, word, kinds);
            }
            let place = places.of(tree.text(), node);
            sources.command(node, program, place, kinds);
            let of = around.last().map_or(Some(0), |function| function.calls.filter(|_| function.body.contains(&at)));
            if let (Some(of), Some(name)) = (of, program.filter(|program| is_call(program))) {
                take_call(&mut calls[of], name, place);
            }
        } else if kind == kinds.heredoc_body {
            sources.text(node);
        } else if kind == kinds.redirected_statement {
            sources.redirected(node);
        } else if kind == kinds.function_definition {
            let body = node.child(kinds.body).map_or(0..0, |body| body.index()..body.end_index());
            around.push(Around { end: node.end_index(), body, calls: is_seen.then_some(calls.len()) });
            if is_seen {
                let name = node.child(kinds.name).map_or("anonymous", |name| name.text());
                functions.push(Function::new(name, node.row() as u32 + 1, node.end_row() as u32 + 1));
                calls.push(Calls::default());
            }
        }
    }
    let mut calls = calls.into_iter().map(Calls::finish);
    let outside = calls.next().unwrap_or_default();
    functions.iter_mut().zip(calls).for_each(|(function, calls)| function.calls = calls);
    // The last sign of a string is taken for its quote. Where the quote is missing that is another sign, and TypeScript
    // leaves half of one that takes two units: no text here can hold that.
    let is_cut = |node: Node| node.kind() == kinds.string && node.text().ends_with(|sign: char| sign.len_utf16() == 2);
    let failed = (tree.has_error() && tree.nodes().any(is_cut)).then_some("a string without an end is cut within a character");
    Found { imports: imports.found, functions, outside, sources: sources.finish(), failed }
}

/// The reader of the module.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Open::of(LANGUAGES)
}

#[cfg(test)]
mod tests;
