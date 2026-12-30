//! What a file loads or runs, and how it stands in the analysis.

use std::borrow::Cow;

use file_core::Record;
use model::Writer;

use crate::call::{flag, text_list};

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Import<'t> {
    pub source: Cow<'t, str>,
    pub specifiers: Vec<Cow<'t, str>>,
    /// From 1.
    pub line: u32,
    /// All names of what it loads stand in the file as if they were its own.
    pub in_scope: bool,
    /// The file runs the other one, and takes nothing of it over.
    pub runs: bool,
    /// The project calls it by this name; the file has another one.
    pub rewritten: bool,
}

impl Record for Import<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("source").text(&self.source);
        text_list(out.key("specifiers"), &self.specifiers);
        out.key("isDefault").boolean(false);
        out.key("isNamespace").boolean(false);
        out.key("isType").boolean(false);
        out.key("line").whole(self.line.into());
        if self.in_scope {
            out.key("inScope").object(|out| {
                out.key("module").text(&self.source);
            });
        }
        flag(out, "executes", self.runs);
        flag(out, "rewritten", self.rewritten);
    }
}
