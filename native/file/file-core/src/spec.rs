//! What a language says of its files. It is a table of patterns and small functions; the readers of this crate run them.

use std::borrow::Cow;

use js_regex::{JsRegex, Match};

use crate::analysis::File;
use crate::calls::Calls;
use crate::facts::{Function, Import};
use crate::lines::Line;
use crate::params::ParamParser;
use crate::records::Facts;
use crate::security::Search;

/// What a language makes of a file with one of its endings.
#[derive(Debug, PartialEq)]
pub enum Claim {
    /// It is one of its own.
    Read,
    /// It is none, and why, in the words of the TypeScript.
    Refused(String),
    /// The language of this name reads it, with the text as it is.
    ReadAs(String),
}

/// How a language declares, imports and calls. `//` begins a comment in all of them.
pub struct Spec {
    /// Asked before anything of a file is read, and before other files are asked for. Nothing: every file with its ending is
    /// one of its own.
    pub claim: Option<fn(&File) -> Claim>,
    pub functions: &'static [Pattern],
    pub imports: &'static [ImportPattern],
    pub calls: &'static [CallPattern],
    /// The last line, from 1, of what is declared on a line.
    pub end_line: fn(&[Line], usize) -> usize,
    pub param: ParamParser,
    /// What is read of the functions once they are all there.
    pub after_functions: Option<AfterFunctions>,
    /// The paths of the files that are needed next to this one, as far as those that are there (`File::other_files`) say.
    pub other_files: Option<fn(&File) -> Vec<String>>,
    /// Whether what a file runs outside of its functions is read, as a function of its own.
    pub top_level_calls: bool,
    /// Whether the text is searched for what it should not hold.
    pub searched: bool,
    /// Whether a path is that of a test by a rule of the language (`testFilePatterns` in its manifest), besides the names that
    /// say so in every language.
    pub names_test: fn(&str) -> bool,
    /// Whether a path with a folder like `test` has it above the roots of the language's packages and routes (`packageRoots`,
    /// `folderRoleRoots`), below which such a folder is a part of a package.
    pub test_folder_counts: fn(&str) -> bool,
    /// The words that the text is searched for, and the rules: one `LazyLock` of the language, or the shared one.
    pub search: fn() -> &'static Search,
    /// The names of types that are none of the project.
    pub builtin_types: &'static [&'static str],
    /// Reads what the file holds besides functions and imports.
    pub facts: Option<fn(&Reading, &mut Facts)>,
}

/// What of a file the facts are read from.
pub struct Reading<'a> {
    pub path: &'a str,
    pub text: &'a str,
    pub lines: &'a [Line<'a>],
    pub functions: &'a [Function<'a>],
}

impl Spec {
    /// A language that nothing is read of: one names what it has and takes the rest from here.
    pub const NONE: Spec = Spec {
        claim: None,
        functions: &[],
        imports: &[],
        calls: &[],
        end_line: |_, row| row + 1,
        param: |_| None,
        after_functions: None,
        other_files: None,
        top_level_calls: false,
        searched: true,
        names_test: |_| false,
        test_folder_counts: |_| true,
        search: Search::shared,
        builtin_types: &[],
        facts: None,
    };
}

pub type AfterFunctions = for<'t> fn(&[Line<'t>], &mut [Function<'t>]);

/// A pattern for a line: it is run where the text of the line begins with one of `starts`.
pub struct Pattern {
    pub starts: &'static [u8],
    pub pattern: fn() -> &'static JsRegex,
}

impl Pattern {
    pub fn read<'t>(&self, line: &Line<'t>) -> Option<Match<'t>> {
        if self.starts.contains(&line.first()) {
            (self.pattern)().exec(line.text, 0)
        } else {
            None
        }
    }
}

pub struct ImportPattern {
    pub pattern: Pattern,
    /// What the match loads, or nothing.
    pub source: for<'t> fn(&Match<'t>) -> Option<Cow<'t, str>>,
    pub specifiers: for<'t> fn(&Match<'t>) -> Vec<Cow<'t, str>>,
}

/// Reads the calls of a line that one form of a call finds.
pub struct CallPattern {
    /// Whether such a call can stand in the line. It asks no more than what the line says of itself.
    pub may_be_in: fn(&Line) -> bool,
    /// Gives each call to `Calls::add`. The second argument is the line with its strings and comments blanked.
    pub read: for<'t> fn(&Line<'t>, &str, &mut Calls<'t>),
}

/// The imports of the lines: the first pattern that matches one says what it loads.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractImportsWithSpec@70d192b0d77b
pub fn imports<'t>(lines: &[Line<'t>], spec: &Spec) -> Vec<Import<'t>> {
    let mut imports = Vec::new();
    for (row, line) in lines.iter().enumerate() {
        for import in spec.imports {
            let Some(found) = import.pattern.read(line) else { continue };
            if let Some(source) = (import.source)(&found).filter(|source| !source.is_empty()) {
                imports.push(Import { source, specifiers: (import.specifiers)(&found), line: row as u32 + 1 });
            }
            break;
        }
    }
    imports
}
