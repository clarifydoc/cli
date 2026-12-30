//! What is read of a file, whichever way it is read, and how each stands in its analysis. The texts are parts of the file's
//! own; only what is put together is a new one.

use std::borrow::Cow;

use model::Writer;

use crate::calls::Calls;
use crate::records::{write_record, Record};

/// The name of the function that stands for what a file runs outside of its functions.
pub const SETUP: &str = "<setup>";

#[derive(Default)]
pub struct Import<'t> {
    pub source: Cow<'t, str>,
    pub specifiers: Vec<Cow<'t, str>>,
    /// From 1, as every line of a fact.
    pub line: u32,
    /// Whether the file runs the other one, and takes nothing of it over.
    pub runs: Option<Runs>,
    /// The project calls it by this name; the file has another one.
    pub rewritten: bool,
}

/// Where the mark of an import that runs a file stands in its record, for the TypeScript writes it in two places.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Runs {
    BeforeTheLine,
    BehindTheLine,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Param<'t> {
    pub name: Cow<'t, str>,
    pub default: Option<Cow<'t, str>>,
}

#[derive(Default)]
pub struct Function<'t> {
    pub name: &'t str,
    /// The name it goes by, where that is another one than the text has.
    pub title: Option<String>,
    pub params: Vec<Param<'t>>,
    pub calls: Calls<'t>,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
    /// What it is of a test. It has the name of the function.
    pub test: Option<TestCase>,
    /// The sentence that the comment above it says.
    pub doc: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TestCase {
    Case,
    /// It runs before or after the cases.
    Hook,
}

pub struct Call<'t> {
    pub name: Cow<'t, str>,
    pub line: u32,
    /// From 0, as JavaScript counts characters.
    pub column: u32,
    pub reaches: Reaches,
}

/// What a call reaches.
#[derive(Default)]
pub enum Reaches {
    /// Something of the file, or nothing that is known.
    #[default]
    Internal,
    /// A module that the file imports.
    CrossFile(String),
    Request,
}

impl<'t> Import<'t> {
    pub fn new(source: impl Into<Cow<'t, str>>, line: u32) -> Self {
        Import { source: source.into(), line, ..Import::default() }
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

impl Record for Import<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("source").text(&self.source);
        out.key("specifiers").list(&self.specifiers, |out, name| out.text(name));
        out.key("isDefault").boolean(false);
        out.key("isNamespace").boolean(false);
        out.key("isType").boolean(false);
        if self.runs == Some(Runs::BeforeTheLine) {
            out.key("executes").boolean(true);
        }
        out.key("line").whole(self.line.into());
        if self.runs == Some(Runs::BehindTheLine) {
            out.key("executes").boolean(true);
        }
        if self.rewritten {
            out.key("rewritten").boolean(true);
        }
    }
}

impl Record for Function<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.called());
        out.key("params").list(&self.params, |out, Param { name, default }| {
            out.object(|out| {
                out.key("name").text(name);
                out.key("type").null();
                out.key("defaultValue").text_or_null(default.as_deref());
            });
        });
        out.key("returnType").null();
        out.key("isAsync").boolean(false);
        out.key("isExported").boolean(self.name != SETUP);
        out.key("decorators").empty_list();
        out.key("calls").list(self.calls.iter(), write_record);
        out.key("line").whole(self.line.into());
        out.key("endLine").whole(self.end_line.into());
        if let Some(test) = self.test {
            out.key("testCase").object(|out| {
                out.key("title").text(self.called());
                out.key("path").empty_list();
                out.key("kind").text(if test == TestCase::Case { "case" } else { "hook" });
            });
        }
        if let Some(doc) = &self.doc {
            out.key("doc").text(doc);
        }
    }
}

impl Record for Call<'_> {
    fn write(&self, out: &mut Writer) {
        let (kind, target, confidence) = match &self.reaches {
            Reaches::Internal => ("internal", None, None),
            Reaches::CrossFile(module) => ("cross-file", Some(&**module), Some("AMBIGUOUS")),
            Reaches::Request => ("api-call", None, Some("EXTRACTED")),
        };
        out.key("name").text(&self.name);
        out.key("kind").text(kind);
        out.key("target").text_or_null(target);
        out.key("line").whole(self.line.into());
        out.key("column").whole(self.column.into());
        if let Some(confidence) = confidence {
            out.key("confidence").text(confidence);
        }
    }
}
