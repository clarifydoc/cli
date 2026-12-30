//! The reading of a tree as the crates on `native/reader-core` give it, in JSON: the functions of a file with the calls and
//! the flow of values in each.

use std::borrow::Cow;

use model::{Kind, Read, Reader};

use crate::flow::{Cell, Flow};
use crate::recorder::FoundCall;

/// What the tree says of a file.
#[derive(Debug, Default)]
pub struct Tree<'t> {
    pub functions: Vec<Span<'t>>,
    /// The calls outside of all functions.
    pub outside: Vec<FoundCall<'t>>,
    pub flow: Vec<Flow<'t>>,
}

/// A function of the tree.
#[derive(Debug, Default)]
pub struct Span<'t> {
    pub name: Cow<'t, str>,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
    pub calls: Vec<FoundCall<'t>>,
    /// The methods that are handed on, in the order written.
    pub passed: Vec<FoundCall<'t>>,
    pub flow: Vec<Flow<'t>>,
}

/// Decodes a reading. None: a part of the text is no code, and nothing else is said of it.
pub fn decode(json: &str) -> Read<Option<Tree<'_>>> {
    let (mut tree, mut is_torn) = (Tree::default(), false);
    Reader::new(json).record("reading", &mut |r, key| {
        match key {
            "e" => is_torn = whole(r)? > 0,
            "f" => tree.functions = list(r, function)?,
            "t" => tree.outside = list(r, call)?,
            "m" => tree.flow = list(r, flow)?,
            _ => return Ok(false),
        }
        Ok(true)
    })?;
    Ok((!is_torn).then_some(tree))
}

fn whole(r: &mut Reader) -> Read<u32> {
    r.whole(0, u32::MAX.into()).map(|value| value as u32)
}

fn list<'t, T>(r: &mut Reader<'t>, mut item: impl FnMut(&mut Reader<'t>) -> Read<T>) -> Read<Vec<T>> {
    r.open(Kind::List)?;
    let mut items = Vec::new();
    while r.more(Kind::List)? {
        items.push(item(r)?);
    }
    Ok(items)
}

fn function<'t>(r: &mut Reader<'t>) -> Read<Span<'t>> {
    let mut span = Span::default();
    r.open(Kind::Object)?;
    while r.more(Kind::Object)? {
        match &*r.key()? {
            "n" => span.name = r.text()?,
            "l" => span.line = whole(r)?,
            "el" => span.end_line = whole(r)?,
            "c" => span.calls = list(r, call)?,
            "p" => span.passed = list(r, call)?,
            "v" => span.flow = list(r, flow)?,
            _ => return Err(r.problem("no key of a function")),
        }
    }
    Ok(span)
}

fn call<'t>(r: &mut Reader<'t>) -> Read<FoundCall<'t>> {
    let mut call = FoundCall::default();
    r.open(Kind::Object)?;
    while r.more(Kind::Object)? {
        match &*r.key()? {
            "name" => call.name = r.text()?,
            "leafName" => call.leaf = r.text()?,
            "line" => call.line = whole(r)?,
            "column" => call.column = whole(r)?,
            "fallbackName" => call.fallback_name = Some(r.text()?),
            "receiverCut" => call.receiver_cut = r.boolean()?,
            _ => return Err(r.problem("no key of a call")),
        }
    }
    Ok(call)
}

fn cell<'t>(r: &mut Reader<'t>) -> Read<Cell<'t>> {
    let mut cell = Cell::default();
    r.open(Kind::Object)?;
    while r.more(Kind::Object)? {
        match &*r.key()? {
            "name" => cell.name = r.text()?,
            "member" => cell.member = Some(r.text()?),
            "package" => cell.package = r.boolean()?,
            "module" => cell.module = r.boolean()?,
            _ => return Err(r.problem("no key of a place")),
        }
    }
    Ok(cell)
}

fn flow<'t>(r: &mut Reader<'t>) -> Read<Flow<'t>> {
    let mut kind = Cow::Borrowed("");
    let (mut from, mut to, mut held) = (None, None, None);
    let (mut line, mut index, mut call, mut function) = (0, 0, None, None);
    r.open(Kind::Object)?;
    while r.more(Kind::Object)? {
        match &*r.key()? {
            "kind" => kind = r.text()?,
            "from" => from = Some(cell(r)?),
            "to" => to = Some(cell(r)?),
            "cell" => held = Some(cell(r)?),
            "line" => line = whole(r)?,
            "index" => index = whole(r)?,
            "call" => call = Some(r.text()?),
            "fn" => function = Some(r.text()?),
            _ => return Err(r.problem("no key of a flow")),
        }
    }
    Ok(match (&*kind, from, to, held, call, function) {
        ("copy", Some(from), Some(to), None, None, None) => Flow::Copy { from, to, line },
        ("seed", None, Some(to), None, None, Some(function)) => Flow::Seed { to, function, line },
        ("result", None, Some(to), None, Some(call), None) => Flow::Result { call, line, to },
        ("return", Some(from), None, None, None, None) => Flow::Return { from, line },
        ("arg", Some(from), None, None, Some(call), None) => Flow::Argument { call, line, index, from },
        ("invoke", None, None, Some(cell), Some(call), None) => Flow::Invoke { cell, call, line },
        _ => return Err(r.problem("no flow")),
    })
}
