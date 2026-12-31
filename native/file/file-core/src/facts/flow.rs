//! How a value that can be called goes through a function (`ValueFlowFact`), as a reader of the tree says it.

use std::borrow::Cow;

use model::Writer;

use super::keys::{flag, text};
use crate::records::Record;

/// A place that holds a value: a name, or a member of one.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Cell<'t> {
    pub name: Cow<'t, str>,
    pub member: Option<Cow<'t, str>>,
    /// It is a variable of the package, or of the module.
    pub package: bool,
    pub module: bool,
    /// What is stored there is stored where the caller can see it.
    pub into: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Flow<'t> {
    Copy { from: Cell<'t>, to: Cell<'t>, line: u32 },
    Seed { to: Cell<'t>, function: Cow<'t, str>, line: u32 },
    Result { call: Cow<'t, str>, line: u32, to: Cell<'t> },
    Return { from: Cell<'t>, line: u32 },
    Argument { call: Cow<'t, str>, line: u32, index: u32, from: Cell<'t> },
    Invoke { cell: Cell<'t>, call: Cow<'t, str>, line: u32 },
}

impl<'t> Flow<'t> {
    /// The place that a value is stored in.
    pub fn stored_in(&mut self) -> Option<&mut Cell<'t>> {
        match self {
            Flow::Copy { to, .. } | Flow::Seed { to, .. } | Flow::Result { to, .. } => Some(to),
            Flow::Return { .. } | Flow::Argument { .. } | Flow::Invoke { .. } => None,
        }
    }
}

fn cell(out: &mut Writer, key: &str, cell: &Cell) {
    out.key(key).object(|out| {
        out.key("name").text(&cell.name);
        text(out, "member", cell.member.as_deref());
        for (key, holds) in [("package", cell.package), ("module", cell.module), ("into", cell.into)] {
            flag(out, key, holds);
        }
    });
}

impl Record for Flow<'_> {
    fn write(&self, out: &mut Writer) {
        let kind = |out: &mut Writer, kind: &str| {
            out.key("kind").text(kind);
        };
        match self {
            Flow::Copy { from, to, line } => {
                kind(out, "copy");
                cell(out, "from", from);
                cell(out, "to", to);
                out.key("line").whole((*line).into());
            }
            Flow::Seed { to, function, line } => {
                kind(out, "seed");
                cell(out, "to", to);
                out.key("fn").text(function);
                out.key("line").whole((*line).into());
            }
            Flow::Result { call, line, to } => {
                kind(out, "result");
                out.key("call").text(call);
                out.key("line").whole((*line).into());
                cell(out, "to", to);
            }
            Flow::Return { from, line } => {
                kind(out, "return");
                cell(out, "from", from);
                out.key("line").whole((*line).into());
            }
            Flow::Argument { call, line, index, from } => {
                kind(out, "arg");
                out.key("call").text(call);
                out.key("line").whole((*line).into());
                out.key("index").whole((*index).into());
                cell(out, "from", from);
            }
            Flow::Invoke { cell: held, call, line } => {
                kind(out, "invoke");
                cell(out, "cell", held);
                out.key("call").text(call);
                out.key("line").whole((*line).into());
            }
        }
    }
}
