//! What a language says of its files. It is a table of patterns and small functions; the readers of this crate run them.

use std::borrow::Cow;

use js_regex::{JsRegex, Match};

use crate::calls::Calls;
use crate::facts::{Function, Import};
use crate::lines::Line;
use crate::params::ParamParser;

/// How a language declares, imports and calls. `//` begins a comment in all of them.
pub struct Spec {
    pub functions: &'static [Pattern],
    pub imports: &'static [ImportPattern],
    pub calls: &'static [CallPattern],
    /// The last line, from 1, of what is declared on a line.
    pub end_line: fn(&[Line], usize) -> usize,
    pub param: ParamParser,
    /// What is read of the functions once they are all there.
    pub after_functions: Option<AfterFunctions>,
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
