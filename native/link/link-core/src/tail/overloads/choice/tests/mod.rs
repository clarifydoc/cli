//! What the arguments of a call choose in small projects.

mod answers;
mod arguments;
mod calls;
mod choosing;
mod ranked;
mod references;
mod types;
mod values;

use super::super::groups::tests::{line_of, link_of, link_on, overload, picking, stating};
use super::super::{Choice, Line, LinkId, OverloadId, Picking};
use crate::tests::{call, fields, function, functions, list, params, typed, Given};
use link_api::Text;
use std::rc::Rc;

const CLUB: &str = "src/club.go";

/// The definition of the line with parameters of these types.
fn takes(name: &str, line: u32, of: &[&str]) -> String {
    takes_with(name, line, of, "")
}

/// The same; `more` is the fields it has beside its parameters.
fn takes_with(name: &str, line: u32, of: &[&str], more: &str) -> String {
    let own: Vec<String> = of.iter().enumerate().map(|(at, of)| typed(&format!("p{at}"), of)).collect();
    function(name, [line, line], &fields(&[&params(&own), more]))
}

/// The fields of a call that passes arguments of these kinds.
fn passing(kinds: &[&str]) -> String {
    let kinds: Vec<String> = kinds.iter().map(|kind| format!(r#""{kind}""#)).collect();
    fields(&[&format!(r#""argCount":{}"#, kinds.len()), &list("argKinds", &kinds)])
}

/// The caller `play` on the lines 1 to 99: a call of `name` on each line, with these fields.
fn play(name: &str, calls: &[String], more: &str) -> String {
    let calls: Vec<String> = (1..).zip(calls).map(|(line, of)| call(name, line, of)).collect();
    function("play", [1, 99], &fields(&[&list("calls", &calls), more]))
}

/// The choice as text: `3`, `3|4` for a tie, `class 3` for the class of a constructor. A `?` behind it says that no argument
/// confirms it.
fn shown(choice: &Option<Choice>) -> String {
    let lines = |lines: &[Line]| lines.iter().map(|line| line.spelled().to_string()).collect::<Vec<_>>().join("|");
    let mark = |unconfirmed: bool| if unconfirmed { "?" } else { "" };
    match choice {
        None => "-".to_owned(),
        Some(Choice::None) => "none".to_owned(),
        Some(Choice::ClassOnly { constructor }) => format!("class {}", constructor.spelled()),
        Some(Choice::One { line, unconfirmed }) => format!("{}{}", line.spelled(), mark(*unconfirmed)),
        Some(Choice::Tie { lines: of, unconfirmed, closest }) => {
            let closest = closest.as_ref().map_or(String::new(), |closest| format!(" by {}", lines(closest)));
            format!("{}{}{closest}", lines(of), mark(*unconfirmed))
        }
    }
}

/// The link of the call number `call` of the first function onto the definitions of the name in the first file.
fn onto(picking: &Picking, call: u32, symbol: &str) -> LinkId {
    let link = link_of(picking, 0, call);
    let symbol = picking.cx.name(symbol);
    picking.change(link, |link| link.target_symbol = symbol);
    link
}

fn group_of(picking: &Picking, symbol: &str) -> Rc<[OverloadId]> {
    let cx = picking.cx;
    picking.group(cx.run.files()[0].file_path, cx.name(symbol)).expect("a group of the name")
}

/// What each call of the first function chooses among the definitions of `symbol`.
fn chosen(given: Given, symbol: &str) -> Vec<String> {
    chosen_as(given, symbol, false)
}

fn chosen_as(given: Given, symbol: &str, class_link: bool) -> Vec<String> {
    picking(given, |picking| {
        let model = picking.cx.run.model();
        let calls = picking.cx.run.files()[0].functions.of(model)[0].calls.of(model).len() as u32;
        let list = group_of(picking, symbol);
        (0..calls).map(|call| shown(&picking.choose(&list, onto(picking, call, symbol), class_link).unwrap())).collect()
    })
}

/// The lines of the overloads.
fn told_lines(picking: &Picking, list: &[OverloadId]) -> Vec<String> {
    list.iter().map(|own| line_of(picking, *own)).collect()
}

fn names(picking: &Picking, of: &[&str]) -> Vec<Text> {
    of.iter().map(|name| picking.cx.name(name)).collect()
}

/// What each call of the first function is found to pass to `symbol`, as its arguments are read: `int,?`.
fn kinds_of(given: Given, symbol: &str) -> Vec<String> {
    picking(given, |picking| {
        let model = picking.cx.run.model();
        let calls = picking.cx.run.files()[0].functions.of(model)[0].calls.of(model).len() as u32;
        let first = group_of(picking, symbol)[0];
        let read = |call| {
            let link = onto(picking, call, symbol);
            let site = picking.sites_of_link(link).unwrap()[0].clone();
            let read = picking.arguments_of(&site, link, first).unwrap();
            let kinds: Vec<&str> = read.kinds.iter().map(|kind| picking.cx.run.texts.get(*kind)).collect();
            kinds.join(",")
        };
        (0..calls).map(read).collect()
    })
}
