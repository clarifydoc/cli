//! How a value that can be called goes through a function (`ValueFlowFact`).

use file_core::{write_record, Record};
use model::Writer;

use super::column::record;
use super::{Column, Span, Text};

record! {
    /// A place that holds a value: a name, or a member of one (`ValueCell`).
    pub struct Cell<'t> {
        name: Text<'t> = "name" always,
        member: Option<Text<'t>> = "member",
        /// It is a variable of the module.
        module: bool = "module",
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Flow<'t> {
    Copy { from: Cell<'t>, to: Cell<'t>, line: u32 },
    Seed { to: Cell<'t>, function: Text<'t>, line: u32 },
    Argument { call: Text<'t>, line: u32, index: u32, from: Cell<'t> },
    Result { call: Text<'t>, line: u32, to: Cell<'t> },
    Return { from: Cell<'t>, line: u32 },
    Invoke { cell: Cell<'t>, call: Text<'t>, line: u32, by: Invoked },
}

/// What is known of the name that is called.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Invoked {
    /// The module holds it.
    pub held: bool,
    pub unresolved: bool,
    /// A scope between the call and the module binds it.
    pub nearer: bool,
    pub declared: Option<Span>,
}

impl Record for Flow<'_> {
    fn write(&self, out: &mut Writer) {
        let cell = |out: &mut Writer, key: &str, cell: &Cell| write_record(out.key(key), cell);
        let line = |out: &mut Writer, line: u32| line.write(out.key("line"));
        let kind = match self {
            Flow::Copy { .. } => "copy",
            Flow::Seed { .. } => "seed",
            Flow::Argument { .. } => "arg",
            Flow::Result { .. } => "result",
            Flow::Return { .. } => "return",
            Flow::Invoke { .. } => "invoke",
        };
        out.key("kind").text(kind);
        match self {
            Flow::Copy { from, to, line: at } => {
                cell(out, "from", from);
                cell(out, "to", to);
                line(out, *at);
            }
            Flow::Seed { to, function, line: at } => {
                cell(out, "to", to);
                out.key("fn").text(function);
                line(out, *at);
            }
            Flow::Argument { call, line: at, index, from } => {
                out.key("call").text(call);
                line(out, *at);
                index.write(out.key("index"));
                cell(out, "from", from);
            }
            Flow::Result { call, line: at, to } => {
                out.key("call").text(call);
                line(out, *at);
                cell(out, "to", to);
            }
            Flow::Return { from, line: at } => {
                cell(out, "from", from);
                line(out, *at);
            }
            Flow::Invoke { cell: held, call, line: at, by } => {
                cell(out, "cell", held);
                out.key("call").text(call);
                line(out, *at);
                if by.held {
                    out.key("held").text("module");
                }
                for (key, is) in [("unresolved", by.unresolved), ("nearer", by.nearer)] {
                    if is {
                        out.key(key).boolean(true);
                    }
                }
                if let Some(declared) = &by.declared {
                    write_record(out.key("declared"), declared);
                }
            }
        }
    }
}

impl Column for Flow<'_> {
    fn write(&self, out: &mut Writer) {
        write_record(out, self);
    }
}
