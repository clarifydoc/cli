use crate::tests::{calls, class, classes, fields, function, list, with_run, with_shared, Given};
use crate::{Cx, Place, Point, Res, Segment};
use link_api::{ElementUse, Hooks, Text};
use std::rc::Rc;

mod declared;
mod heads;
mod links;
mod results;
mod steps;

/// `List<Club>` and `chan Club` are collections; only the second one hands an element out to a single variable.
const ELEMENTS: Hooks = Hooks {
    collection_element_of: Some(|written, taken| {
        let list = written.strip_prefix("List<").and_then(|rest| rest.strip_suffix('>')).filter(|_| taken != Some(ElementUse::Received));
        list.or_else(|| written.strip_prefix("chan ").filter(|_| taken != Some(ElementUse::Dereferenced))).map(Into::into)
    }),
    ..Hooks::NONE
};
const COLLECTIONS: &str = r#""has":{"collectionElementOf":true}"#;

/// A field, a parameter or a local with a type.
fn typed(name: &str, of: &str) -> String {
    format!(r#"{{"name":"{name}","type":"{of}"}}"#)
}

/// A local that is given by this text.
fn given(name: &str, from: &str, more: &str) -> String {
    format!(r#"{{"name":"{name}","type":"","from":"{from}"{more}}}"#)
}

fn locals(rows: &[String]) -> String {
    list("localTypes", rows)
}

fn functions(rows: &[String]) -> String {
    list("functions", rows)
}

/// A class with these fields and no method.
fn holds(name: &str, [line, end]: [u32; 2], properties: &[String]) -> String {
    class(name, [line, end], &[], &list("properties", properties))
}

fn steps(cx: Cx, chain: &str) -> Rc<[Segment]> {
    let written = cx.name(&format!("{chain}.x"));
    cx.receiver_chain_of(written, None).unwrap().expect("a chain")
}

fn place(cx: Cx, path: &str, symbol: &str) -> Place {
    let symbol = cx.name(symbol);
    Place { file: cx.file_of(path), symbol, consumer: super::consumer_of(cx.run, symbol) }
}

/// The class of a point with its file, or what else it says.
fn told(cx: Cx, point: Option<Point>) -> String {
    let Some(point) = point else { return "none".into() };
    let side = if point.class_side { " itself" } else { "" };
    let file = point.type_file.map_or(if point.library { "library" } else { "nowhere" }, |file| cx.run.path(file));
    format!("{file} {}{side}", cx.run.texts.get(point.type_name))
}

/// What the receiver is that `symbol` of the first file writes.
fn point_of(given: Given, symbol: &str, chain: &str) -> Res<String> {
    let path = given.files[0].0;
    with_run(given, |cx| Ok(told(cx, cx.chain_point(place(cx, path, symbol), &steps(cx, chain), 0, false, None, None)?)))
}

/// The type that the last step of the chain is declared with, and the file that writes it.
fn declared(given: Given, symbol: &str, chain: &str) -> Res<String> {
    let path = given.files[0].0;
    with_run(given, |cx| {
        let found = cx.chain_declared_type(place(cx, path, symbol), &steps(cx, chain), 0)?;
        Ok(found.map_or("none".into(), |found| format!("{} {}", cx.run.path(found.file), cx.run.texts.get(found.written))))
    })
}

fn ok(text: &str) -> Res<String> {
    Ok(text.into())
}
