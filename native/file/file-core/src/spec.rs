//! What a language says of its files. It is a table of patterns and small functions; the readers of this crate run them.

use std::borrow::Cow;
use std::cell::OnceCell;

use js_regex::{JsRegex, Match};

use crate::analysis::File;
use crate::calls::LineCalls;
use crate::facts::{Function, Import};
use crate::frameworks::FrameworkHints;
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
    /// Reads the file in another way than by the patterns below, once the other files are there: its analysis as JSON, or why
    /// it cannot be read here. The fields that say what a file or a path is hold there too.
    pub read: Option<ReadFile>,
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
    whole: OnceCell<Cow<'a, str>>,
}

impl<'a> Reading<'a> {
    pub fn new(path: &'a str, text: &'a str, lines: &'a [Line<'a>], functions: &'a [Function<'a>]) -> Self {
        Reading { path, text, lines, functions, whole: OnceCell::new() }
    }

    /// The lines in one text, each with a line feed behind it but the last. It is the text of the file itself where that has
    /// no other line ends and nothing is cut from its lines.
    pub fn whole(&self) -> &str {
        self.whole.get_or_init(|| {
            let len = self.lines.iter().map(|line| line.text.len() + 1).sum::<usize>() - 1;
            if len == self.text.len() && !self.text.contains('\r') {
                return self.text.into();
            }
            self.lines.iter().map(|line| line.text).collect::<Vec<_>>().join("\n").into()
        })
    }
}

impl Spec {
    /// A language that nothing is read of: one names what it has and takes the rest from here.
    pub const NONE: Spec = Spec {
        read: None,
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

pub type ReadFile = fn(&File, &Spec, &FrameworkHints) -> Result<String, String>;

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
    /// Gives each call to `LineCalls::add`. The second argument is the line with its strings and comments blanked.
    pub read: for<'t> fn(&Line<'t>, &str, &mut LineCalls<'t>),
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
                imports.push(Import { specifiers: (import.specifiers)(&found), ..Import::new(source, row as u32 + 1) });
            }
            break;
        }
    }
    imports
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::Source;

    #[test]
    fn the_whole_text_is_that_of_the_lines() {
        let run = |len| " ".repeat(len);
        for (text, whole) in [
            ("club\n\nmatch\n".into(), None),
            (String::new(), None),
            (format!("club{}\n", run(256)), None),
            (format!("club{}match\n", run(300)), Some(format!("club{}match\n", run(256)))),
            (format!("club\n{}\nmatch", "a".repeat(100_001)), Some("club\n\nmatch".into())),
            ("club\r\nmatch".into(), Some("club\nmatch".into())),
            ("club\rmatch".into(), Some("club\nmatch".into())),
        ] {
            let lines = Source::new(&text).lines();
            let lines: Vec<Line> = lines.iter().map(|line| Line::new(line)).collect();
            let reading = Reading::new("kit", &text, &lines, &[]);
            assert_eq!(reading.whole(), whole.as_ref().unwrap_or(&text));
            assert_eq!(reading.whole().as_ptr() == text.as_ptr(), whole.is_none(), "{whole:?}");
        }
    }
}
