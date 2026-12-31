//! The reading of a tree as the crates on `native/reader-core` give it, in JSON: the functions of a file with the calls and
//! the flow of values in each.

use std::borrow::Cow;

use model::{Kind, Read, Reader};

use crate::call::Handed;
use crate::flow::{Cell, Flow};
use crate::recorder::{FoundCall, Nearest, Receiver};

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

/// Decodes a reading. In a text with errors nothing but their number is said.
pub fn decode(json: &str) -> Read<Result<Tree<'_>, u32>> {
    let (mut tree, mut errors) = (Tree::default(), 0);
    Reader::new(json).record("reading", &mut |r, key| {
        match key {
            "e" => errors = whole(r)?,
            "f" => tree.functions = list(r, function)?,
            "t" => tree.outside = list(r, call)?,
            "m" => tree.flow = list(r, flow)?,
            _ => return Ok(false),
        }
        Ok(true)
    })?;
    Ok(if errors == 0 { Ok(tree) } else { Err(errors) })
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
            "keepNoise" => call.keeps_noise = r.boolean()?,
            "receiverType" => receiver(&mut call).of = Some(r.text()?),
            "fallbackReceiverType" => receiver(&mut call).fallback_of = Some(r.text()?),
            "fallbackTrait" => receiver(&mut call).fallback_trait = Some(r.text()?),
            "nearer" => receiver(&mut call).nearest = Some(nearest(r)?),
            _ => return Err(r.problem("no key of a call")),
        }
    }
    Ok(call)
}

fn receiver<'a, 't>(call: &'a mut FoundCall<'t>) -> &'a mut Receiver<'t> {
    call.receiver.get_or_insert_default()
}

fn nearest<'t>(r: &mut Reader<'t>) -> Read<Nearest<'t>> {
    let mut nearest = Nearest::default();
    r.open(Kind::Object)?;
    while r.more(Kind::Object)? {
        let source = &mut nearest.source;
        match &*r.key()? {
            "type" => nearest.of = Some(r.text()?),
            "from" => source.from = Some(r.text()?),
            "handed" => source.handed = Some(handed(r)?),
            "element" => source.is_element = r.boolean()?,
            "iterator" => source.is_dereferenced = r.text()? == "dereferenced",
            "awaited" => source.is_awaited = r.boolean()?,
            "member" => source.is_member = r.boolean()?,
            _ => return Err(r.problem("no key of a binding")),
        }
    }
    Ok(nearest)
}

fn handed(r: &mut Reader) -> Read<Handed> {
    let mut handed = Handed::default();
    r.open(Kind::Object)?;
    while r.more(Kind::Object)? {
        match &*r.key()? {
            "line" => handed.line = whole(r)?,
            "arg" => handed.argument = whole(r)?,
            "param" => handed.param = whole(r)?,
            _ => return Err(r.problem("no key of a parameter")),
        }
    }
    Ok(handed)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_said_of_a_receiver_is_read() {
        let call = r#"{"name":"a.b","leafName":"b","line":1,"column":2,"receiverType":"A","keepNoise":true,"fallbackTrait":"T","fallbackName":"C.b","fallbackReceiverType":"C","nearer":{"type":"D","from":"e()","handed":{"line":1,"arg":2,"param":3},"element":true,"iterator":"dereferenced","awaited":true,"member":true}}"#;
        let json = format!(r#"{{"f":[{{"n":"kick","l":1,"el":2,"c":[{call}]}}]}}"#);
        let tree = decode(&json).unwrap().unwrap();
        let call = &tree.functions[0].calls[0];
        let receiver = call.receiver.as_deref().unwrap();
        let nearest = receiver.nearest.as_ref().unwrap();
        assert_eq!((receiver.of.as_deref(), receiver.fallback_of.as_deref(), receiver.fallback_trait.as_deref()), (Some("A"), Some("C"), Some("T")));
        assert_eq!((nearest.of.as_deref(), nearest.source.from.as_deref()), (Some("D"), Some("e()")));
        assert_eq!(nearest.source.handed, Some(Handed { line: 1, argument: 2, param: 3 }));
        assert!(call.keeps_noise && nearest.source.is_element && nearest.source.is_dereferenced && nearest.source.is_awaited && nearest.source.is_member);
        assert_eq!(decode(r#"{"e":2}"#).unwrap().err(), Some(2));
    }
}
