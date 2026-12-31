//! What a language with functions, types and calls gives of itself.

use std::borrow::Cow;
use std::ops::Range;
use std::rc::Rc;

use file_core::docs::DocComments;
use file_core::{Facts, File};
use js_regex::JsRegex;
use model::Writer;

use crate::class::Class;
use crate::entities::Entities;
use crate::forms::{Forms, Lexicon};
use crate::function::{Function, Param};
use crate::import::Import;
use crate::metrics::Blocks;
use crate::recorder::{CallLine, FoundCall};
use crate::route::Route;
use crate::taint::Taint;

/// A language of programs.
pub trait Language {
    /// The name of its grammar, as the analysis says it.
    const GRAMMAR: &'static str;
    const LEXICON: Lexicon;
    const DOCS: &'static DocComments;
    /// Names of functions that the language has itself and that read like the ones of every library (`predeclaredCalls`).
    const PREDECLARED: &'static [&'static str];
    /// A path with points names values only, up to the member at its end (`valuePathsNameNoType`).
    const VALUE_PATHS: bool;
    /// A type of another file has a name only where an import gives it one (`importsBindNames`).
    const IMPORTS_BIND_NAMES: bool;
    /// Types that pass on the calls to what they hold (`transparentTypeWrappers`).
    const WRAPPERS: &'static [&'static str] = &[];
    /// The project says which file an import loads, so a call of an imported name is one of that file (`resolveImport`).
    const FOLLOWS_IMPORTS: bool = false;
    /// A word of the language is one only as it is written, so another way to write it is a name (`keywordsCaseSensitive`).
    const KEYWORDS_AS_WRITTEN: bool = true;
    /// A member can be called on a literal that names its type: `Kit { size: 3 }.wash()` (`memberCalls.literals`).
    const TYPED_LITERALS: bool = false;
    /// It has `a ? b : c`.
    const CONDITIONALS: bool;
    /// What runs outside of the functions of a file is a function of its own (`topLevelCalls`).
    const SETUP: bool = true;
    /// What an attribute says that is alone on a line above a declaration (`RegexLangSpec.attributeLine`). None: the language has none.
    const ATTRIBUTE: Option<fn(&str) -> Option<&str>> = None;
    /// How the statements of a body are read of its lines.
    const BLOCKS: Blocks;
    /// What is read of one of its files.
    type Reading<'t>: Program<'t>;

    /// The text that is read in place of the one that a file has: of as many lines, with each column where it was.
    fn source(text: &str) -> Cow<'_, str> {
        Cow::Borrowed(text)
    }

    /// The functions, calls and flow of a text in the JSON of `native/reader-core`. None: there is no tree.
    fn parse(text: &str) -> Option<String>;

    /// Where the values of requests go in a text, with `\n` at the end of each line, that has a tree and is no test's.
    fn taint(_text: &str) -> Option<Taint<'_>> {
        None
    }

    /// Blanks what reads like a call in a line and is none.
    fn call_code(line: &mut [u8]);

    /// The patterns of a member of what one, two and three calls give. The groups are the names of the chain from its head on:
    /// one more than it has calls. A language writes them of its head, [`CHAIN_STEP`](crate::CHAIN_STEP) and
    /// [`CHAIN_END`](crate::CHAIN_END).
    fn chains() -> [&'static JsRegex; 3];

    /// The head of such a chain by the name that the calls of it have.
    fn chain_head(written: &str) -> Cow<'_, str> {
        Cow::Borrowed(written)
    }

    /// Reads the calls of a line that only this language writes, before all others, and gives each with the part of the line
    /// that it is.
    fn own_calls<'t>(_line: CallLine<'t, '_>, _add: &mut dyn FnMut(Range<usize>, FoundCall<'t>)) {}

    /// Where in a line, from a place on, a function or a type is declared inside of a function (`ownBlocks`): what it holds up to
    /// its own `}` or `;` is no part of the function around it. The line has no comments and no strings.
    fn own_block(_code: &str, _from: usize) -> Option<usize> {
        None
    }

    /// Whether the name before a bracket is read by `own_calls`, also where that finds no call in it.
    fn claims_leaf(_code: &str, _at: usize) -> bool {
        false
    }

    /// The pattern of a parameter that is declared by reference: a value stored in it is one that the caller sees.
    /// `name` is escaped already.
    fn reference(name: &str) -> Rc<JsRegex>;
}

/// A function that the lines declare.
pub struct Declared<'t> {
    pub name: &'t str,
    /// Where the name stands in its line.
    pub at: usize,
}

/// What a declaration says of its function.
#[derive(Default)]
pub struct Head<'t> {
    pub params: Vec<Param<'t>>,
    pub return_type: Option<Cow<'t, str>>,
    pub is_async: bool,
}

/// The text of one file and its lines.
#[derive(Clone, Copy)]
pub struct Texts<'t> {
    /// The lines that are read.
    pub forms: &'t Forms<'t>,
    /// The lines that the file has. They are the ones that are read, unless the language changed the text.
    pub written: &'t Forms<'t>,
    /// The text that is read, with its long lines whole.
    pub text: &'t str,
}

impl Texts<'_> {
    /// Whether the language changed the text that the file has.
    pub fn is_changed(&self) -> bool {
        !std::ptr::eq(self.forms, self.written)
    }
}

/// The reading of one file. What a language reads once and asks for several times lies in its own type.
///
/// The functions stand here in the order in which `extractWithRegex` (`src/core/regex-extractor.ts`) asks for them.
pub trait Program<'t>: Sized {
    fn new(texts: Texts<'t>, file: &File<'t>) -> Self;

    /// The function that a line declares, where there is no tree of the file.
    fn declared(&self, row: usize) -> Option<Declared<'t>>;

    /// Where on the line of a declaration its body begins, behind `from`. None: on a line below, or there is none.
    fn body_column(&self, row: usize, from: usize) -> Option<usize>;

    /// Its parameters and what it gives. `at` is the place of its name in the line.
    fn head(&self, row: usize, name: &str, at: Option<usize>) -> Head<'t>;

    /// Whether another file can call the function of a name.
    fn is_exported(&self, row: usize, name: &str) -> bool;

    /// Reads what a handler answers with and what it takes of a request.
    fn handler(&self, _function: &mut Function<'t>) {}

    /// The types of the file. A function that is a method goes from the list into its type. `is_parsed`: a tree gives the
    /// functions, and what it says of one is so of a method that is made of the lines of a type (`adopt_made`).
    fn classes(&self, functions: &mut Vec<Function<'t>>, is_parsed: bool) -> Vec<Class<'t>>;

    fn imports(&self) -> Vec<Import<'t>>;

    /// Reads the routes of a file that is no test, and what else is told of routes. It changes the calls of functions.
    fn routes(&self, _draft: &mut Draft<'t>, _facts: &mut Facts) {}

    /// Reads the places where the file reads and writes data. Gives their lines, from 1.
    fn data_sources(&self, _draft: &Draft<'t>, _facts: &mut Facts) -> Vec<u32> {
        Vec::new()
    }

    /// What is read once all functions and types are there.
    fn finish(&self, _draft: &mut Draft<'t>) {}

    /// All other lists of the file.
    fn lists(&self, _draft: &Draft<'t>, _facts: &mut Facts) {}

    /// The tables that types of the file stand for, and how they belong to each other.
    fn entities(&self, _draft: &mut Draft<'t>) -> Entities<'t> {
        Entities::default()
    }

    /// What is read last, once each call that was held as noise is back or gone.
    fn settle(&self, _draft: &mut Draft<'t>, _imports: &[Import<'t>], _facts: &mut Facts) {}

    /// Writes what only this language says of a file.
    fn flags(&self, _out: &mut Writer) {}
}

/// The functions and types of a file while they are read.
#[derive(Default)]
pub struct Draft<'t> {
    pub functions: Vec<Function<'t>>,
    pub classes: Vec<Class<'t>>,
    /// Those that `settle` still changes, and writes.
    pub routes: Vec<Route<'t>>,
    /// There is a tree of the file: what it says of the calls is all there is of them.
    pub is_parsed: bool,
}

impl<'t> Draft<'t> {
    /// The functions and then the methods of each type.
    pub fn members(&self) -> impl Iterator<Item = &Function<'t>> {
        self.functions.iter().chain(self.classes.iter().flat_map(|class| &class.methods))
    }

    pub fn members_mut(&mut self) -> impl Iterator<Item = &mut Function<'t>> {
        self.functions.iter_mut().chain(self.classes.iter_mut().flat_map(|class| &mut class.methods))
    }
}
