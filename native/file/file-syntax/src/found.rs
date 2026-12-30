//! What a language finds in a tree. The texts are parts of the file's own where they can be.

use std::borrow::Cow;

use file_core::{DataSource, SETUP};
use model::{Kind, Writer};

use crate::calls::Calls;

/// What a language finds, each list in the order of the text.
#[derive(Default)]
pub struct Found<'t> {
    pub imports: Vec<Import<'t>>,
    pub functions: Vec<Function<'t>>,
    /// The calls outside of every function.
    pub outside: Calls<'t>,
    pub sources: Vec<DataSource<'t>>,
    /// Why the file cannot be read here. TypeScript reads it then.
    pub failed: Option<&'static str>,
}

pub struct Import<'t> {
    pub source: Cow<'t, str>,
    /// From 1.
    pub line: u32,
    /// Whether the file runs the other one, and takes nothing of it over.
    pub runs: Option<Runs>,
    /// The project calls it by this name; the file has another one.
    pub rewritten: bool,
}

impl<'t> Import<'t> {
    pub fn new(source: impl Into<Cow<'t, str>>, line: u32) -> Self {
        Import { source: source.into(), line, runs: None, rewritten: false }
    }
}

impl<'t> Function<'t> {
    pub fn new(name: &'t str, line: u32, end_line: u32) -> Self {
        Function { name, line, end_line, ..Function::default() }
    }

    /// The name that the analysis has.
    pub fn called(&self) -> &str {
        self.title.as_deref().unwrap_or(self.name)
    }
}

/// Where the mark of an import that runs a file stands in its record, for the TypeScript writes it in two places.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Runs {
    BeforeTheLine,
    BehindTheLine,
}

#[derive(Default)]
pub struct Function<'t> {
    pub name: &'t str,
    /// The name it goes by, where that is another one than the text has.
    pub title: Option<String>,
    pub calls: Calls<'t>,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
    /// What it is of a test. It has the name of the function.
    pub test: Option<TestCase>,
    /// The sentence that the comment above it says; the reading fills it in.
    pub(crate) doc: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TestCase {
    Case,
    /// It runs before or after the cases.
    Hook,
}

pub(crate) fn write_import(out: &mut Writer, import: &Import) {
    out.open(Kind::Object);
    out.key("source").text(&import.source);
    out.key("specifiers").list([(); 0], |_, ()| ());
    out.key("isDefault").boolean(false);
    out.key("isNamespace").boolean(false);
    out.key("isType").boolean(false);
    let mut runs = |at| {
        if import.runs == Some(at) {
            out.key("executes").boolean(true);
        }
        if at == Runs::BeforeTheLine {
            out.key("line").whole(import.line.into());
        }
    };
    runs(Runs::BeforeTheLine);
    runs(Runs::BehindTheLine);
    if import.rewritten {
        out.key("rewritten").boolean(true);
    }
    out.close(Kind::Object);
}

pub(crate) fn write_function(out: &mut Writer, function: &Function) {
    out.open(Kind::Object);
    out.key("name").text(function.called());
    out.key("params").list([(); 0], |_, ()| ());
    out.key("returnType").null();
    out.key("isAsync").boolean(false);
    out.key("isExported").boolean(function.name != SETUP);
    out.key("decorators").list([(); 0], |_, ()| ());
    out.key("calls").list(function.calls.iter(), |out, call| call.write(out));
    out.key("line").whole(function.line.into());
    out.key("endLine").whole(function.end_line.into());
    if let Some(test) = function.test {
        out.key("testCase").open(Kind::Object);
        out.key("title").text(function.called());
        out.key("path").list([(); 0], |_, ()| ());
        out.key("kind").text(if test == TestCase::Case { "case" } else { "hook" });
        out.close(Kind::Object);
    }
    if let Some(doc) = &function.doc {
        out.key("doc").text(doc);
    }
    out.close(Kind::Object);
}
