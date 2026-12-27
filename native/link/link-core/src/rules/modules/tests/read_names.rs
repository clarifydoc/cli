//! A name that is read without being called.

use crate::tests::{calls, class, classes, fields, function, list, param, with_run, Given};
use crate::Link;
use model::SymbolLinkRelation;

const GETTER: &str = r#""getter":true"#;
const READ: &str = r#""read":true"#;
const READ_OF_ACCESSOR: &str = r#""read":"getter""#;

#[test]
fn a_link_lands_on_a_class_or_on_the_constructor_that_is_called_like_it() {
    let holds = fields(&[&list("functions", &[function("Club", [20, 21], "")]), &classes(&[class("Club", [1, 9], &[], "")])]);
    let play = list("functions", &[function("play", [1, 9], &calls("warm", 5, "")), function("warm", [11, 12], "")]);
    with_run(Given { files: &[("a.go", &play), ("b.go", &holds)], ..Given::default() }, |cx| {
        let link = cx.resolve_call_to_definition(cx.site("a.go", "play", 5)).unwrap().unwrap();
        let lands =
            |name: &str, line: u32| cx.lands_on_class(&Link { target_file: cx.file_of("b.go"), target_symbol: cx.name(name), target_line: line, ..link });
        assert_eq!([lands("Club", 1), lands("Club.Club", 3)], [true; 2]);
        assert_eq!([lands("Club", 20), lands("Club.sign", 1), lands("Club.Club.Club", 1), lands("Match", 1)], [false; 4]);
    });
}

/// What the read on line 5 of `play` runs: the relation, the symbol and the line.
fn read(name: &str, flag: &str, functions: &[String], held: &[String]) -> Option<(SymbolLinkRelation, String, u32)> {
    let play = [function("play", [1, 9], &calls(name, 5, flag))];
    let holds = fields(&[&list("functions", &[&play, functions].concat()), &classes(held)]);
    with_run(Given { files: &[("a.go", &holds)], ..Given::default() }, |cx| {
        let link = cx.resolve_read_name(cx.site("a.go", "play", 5)).unwrap()?;
        Some((link.relation, cx.run.texts.get(link.target_symbol).to_owned(), link.target_line))
    })
}

fn with_ball(more: &str) -> String {
    list("params", &[param("ball", more)])
}

#[test]
fn a_read_runs_what_returns_something_and_needs_no_argument() {
    let returns = r#""returnType":"Int""#;
    let of = |more: &str| read("kickOff", READ, &[function("kickOff", [11, 12], more)], &[]).map(|(relation, ..)| relation);
    assert_eq!(of(returns), Some(SymbolLinkRelation::Calls));
    assert_eq!(of(""), Some(SymbolLinkRelation::Passes), "it returns nothing: the name hands it on");
    assert_eq!(of(&fields(&[returns, &with_ball("")])), Some(SymbolLinkRelation::Passes), "it needs an argument");
    for more in [r#""defaultValue":"1""#, r#""optional":true"#, r#""variadic":true"#, r#""isReceiver":true"#] {
        assert_eq!(of(&fields(&[returns, &with_ball(more)])), Some(SymbolLinkRelation::Calls), "{more}");
    }
}

#[test]
fn of_overloads_the_read_runs_the_one_that_needs_no_argument() {
    let returns = r#""returnType":"Int""#;
    let both = [function("kickOff", [11, 12], &fields(&[returns, &with_ball("")])), function("kickOff", [14, 15], returns)];
    assert_eq!(read("kickOff", READ, &both, &[]), Some((SymbolLinkRelation::Calls, "kickOff".to_owned(), 14)));
}

#[test]
fn the_name_of_an_accessor_is_a_read_only_where_a_member_is_one() {
    let accessor = [function("size", [11, 12], GETTER)];
    assert_eq!(read("size", READ_OF_ACCESSOR, &accessor, &[]), Some((SymbolLinkRelation::Calls, "size".to_owned(), 11)));
    assert_eq!(read("size", READ_OF_ACCESSOR, &[function("size", [11, 12], "")], &[]), None, "no accessor of the run has the name");
    let elsewhere = class("Match", [30, 39], &[function("size", [31, 31], GETTER)], "");
    assert_eq!(read("size", READ_OF_ACCESSOR, &[function("size", [11, 12], "")], &[elsewhere]), None, "the function is a value");
}

#[test]
fn a_property_runs_its_accessor_by_another_name_whatever_that_needs() {
    let club = class("Club", [30, 49], &[function("GetRow", [31, 32], &with_ball(""))], "");
    let play = list("functions", &[function("Club.play", [1, 9], &calls("GetRow", 5, READ))]);
    let of = |holds: &str| {
        with_run(Given { files: &[("a.go", holds)], ..Given::default() }, |cx| {
            cx.resolve_read_name(cx.site("a.go", "Club.play", 5)).unwrap().map(|link| link.relation)
        })
    };
    assert_eq!(of(&fields(&[&play, &classes(&[club])])), Some(SymbolLinkRelation::Passes), "a method of that name needs its argument");
}
