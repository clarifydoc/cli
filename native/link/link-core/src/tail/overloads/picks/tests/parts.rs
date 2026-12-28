//! The parts of a type in other files, and the initializers that nobody writes.

use super::*;
use crate::tests::{call, class, classes, fields, function, functions, list, param, params, typed};
use crate::Fit;
use model::SymbolLinkRelation::Instantiates;
use model::SymbolLinkStrategy::ValueFlow;

const PART: &str = r#""extension":true"#;

/// A method whose parameters are its labels.
fn labelled(name: &str, line: u32, labels: &[&str]) -> String {
    function(name, [line, line], &params(&labels.iter().map(|label| param(label, "")).collect::<Vec<_>>()))
}

fn shoot(line: u32, labels: &[&str]) -> String {
    labelled("shoot", line, labels)
}

fn club(methods: &[String], more: &str) -> String {
    classes(&[class("Club", [1, 9], methods, more)])
}

/// A file whose `start` makes these calls from line 81 on, by their labels.
fn main_with(name: &str, made: &[&[&str]]) -> String {
    let passed = |labels: &[&str]| format!(r#""argCount":{},"argLabels":{labels:?}"#, labels.len());
    let calls: Vec<String> = (81..).zip(made).map(|(line, labels)| call(name, line, &passed(labels))).collect();
    functions(&[function("start", [80, 99], &list("calls", &calls))])
}

fn onto<'a>(line: u32, symbol: &'a str, target: u32) -> Row<'a> {
    row(("Main.swift", "start", line), "shoot", ("Club.swift", symbol, target))
}

fn by_labels(picking: &Picking, labels: &[&str]) -> Fit {
    let labels = labels.iter().map(|label| picking.cx.name(label)).collect();
    Fit { count: None, labels: Some(labels), positional: Some(0), bound: true, ..Fit::default() }
}

#[test]
fn the_parts_of_a_type_are_the_files_that_extend_it() {
    let (own, part) = (club(&[shoot(2, &["at"])], ""), club(&[shoot(2, &["by"])], PART));
    let twin = club(&[shoot(2, &["with"])], "");
    let far = fields(&[&part, r#""projectId":"away""#]);
    let other = classes(&[class("Cup", [1, 9], &[shoot(2, &["at"])], PART)]);
    let files = [("Club.swift", own.as_str()), ("Twin.swift", &twin), ("Part.swift", &part), ("Far.swift", &far), ("Cup.swift", &other), ("Main.swift", "")];
    let to = |file| row(("Main.swift", "start", 81), "shoot", (file, "Club.shoot", 2));
    let free = row(("Main.swift", "start", 81), "shoot", ("Club.swift", "shoot", 2));
    asked(swift(&files), &[to("Club.swift"), to("Part.swift"), to("Far.swift"), free], |picking, links| {
        let of = |at: usize| crate::tests::paths(picking.cx, picking.part_files_of(links[at]));
        assert_eq!(of(0), ["Part.swift"], "two files that declare the type are no parts of each other");
        assert_eq!(of(1), ["Club.swift", "Twin.swift"]);
        assert!(of(2).is_empty() && of(3).is_empty(), "another sub-project, a function of no type");
    });
}

#[test]
fn the_one_part_that_takes_the_labels_of_every_call_has_the_link() {
    let own = club(&[shoot(2, &["at"])], "");
    let part = club(&[shoot(2, &["on"]), shoot(3, &["by"]), shoot(4, &["by"])], PART);
    let files = [("Club.swift", own.as_str()), ("Part.swift", &part), ("Main.swift", "")];
    asked(swift(&files), &[onto(81, "Club.shoot", 2), onto(82, "Club.shoot", 2).with(|link| link.chosen = true)], |picking, links| {
        let labels = |all: &[&[&str]]| all.iter().map(|labels| by_labels(picking, labels)).collect::<Vec<_>>();
        assert!(!picking.part_elsewhere(links[0], &labels(&[&["with"]])).unwrap());
        assert!(!picking.part_elsewhere(links[0], &labels(&[&["by"], &["on"]])).unwrap(), "no overload takes both calls");
        assert_eq!(rest(picking, links[0]), "Club.swift Club.shoot:2");
        assert!(picking.part_elsewhere(links[1], &labels(&[&["by"]])).unwrap());
        assert_eq!(rest(picking, links[1]), "Part.swift Club.shoot:3 chosen", "the first one of the part");
        assert!(!picking.part_elsewhere(links[1], &labels(&[&["by"]])).unwrap(), "a link goes to a part once");
    });
}

/// Where the calls with these labels go: the link is of the first of them.
fn goes(files: &[(&str, &str)], change: fn(&mut Link), strategy: SymbolLinkStrategy) -> Option<String> {
    asked(swift(files), &[onto(81, "Club.shoot", 2).by(strategy).with(change)], |picking, links| {
        let own = group_of(picking, links[0]);
        picking.chosen_elsewhere(links[0], &own, false).unwrap().then(|| rest(picking, links[0]))
    })
}

#[test]
fn the_arguments_choose_among_the_overloads_of_all_parts() {
    let own = club(&[shoot(2, &["at"])], "");
    let main = main_with("shoot", &[&["by"]]);
    let of = |part: &str, more: (&str, &str), strategy| goes(&[("Club.swift", &own), ("Part.swift", part), more, ("Main.swift", &main)], |_| (), strategy);
    let no_more = ("Cup.swift", "");
    let part = |more: &str| club(&[shoot(2, &["on"]), function("shoot", [3, 3], &fields(&[&params(&[param("by", "")]), more]))], PART);
    assert_eq!(of(&part(""), no_more, Direct), Some("Part.swift Club.shoot:3".to_string()));
    assert_eq!(of(&part(""), no_more, ValueFlow), None, "a value brought the link");
    assert_eq!(of(&part(r#""visibility":"private""#), no_more, Direct), None, "the caller does not see it");
    assert_eq!(of(&part(r#""property":true"#), no_more, Direct), None, "a property is no overload of a part");
    assert_eq!(of(&club(&[shoot(2, &["at"]), shoot(3, &["on"])], PART), no_more, Direct), None, "its own file is chosen");
    let twin = club(&[], "");
    assert_eq!(of(&part(""), ("Twin.swift", &twin), Direct), None, "two files declare the type");
}

/// The files of a class `Club` over `Kit`, and links that build it from the calls of `start`.
fn built<T>(members: &[String], more: &str, made: &[&[&str]], ask: impl FnOnce(&Picking, &[LinkId]) -> T) -> T {
    let own = club(members, more);
    let main = main_with("Club", made);
    let build = |line| row(("Main.swift", "start", line), "Club", ("Club.swift", "Club.init", 2)).with(|link| link.relation = Instantiates);
    let mut rows: Vec<Row> = (81..).take(made.len()).map(build).collect();
    rows.push(row(("Main.swift", "start", 81), "Club", ("Club.swift", "Club.init", 2)));
    asked(swift(&[("Club.swift", &own), ("Main.swift", &main)]), &rows, ask)
}

fn init(line: u32, labels: &[&str], more: &str) -> String {
    let params = params(&labels.iter().map(|label| param(label, "")).collect::<Vec<_>>());
    function("init", [line, line], &fields(&[&params, more]))
}

#[test]
fn a_build_with_no_argument_may_run_the_initializer_of_the_library() {
    let of = |members: &[String], more: &str| {
        built(members, more, &[&[], &["name"]], |picking, links| {
            [0, 1, 2].map(|at: usize| picking.inherited_empty_init(links[at], &group_of(picking, links[at])).unwrap())
        })
    };
    let over = r#""extends":"Kit""#;
    assert_eq!(of(&[init(2, &["name"], "")], over), [true, false, false], "with an argument it does not, nor for a link that builds nothing");
    assert_eq!(of(&[init(2, &["name"], ""), init(3, &[], "")], over), [false; 3], "the class has one that takes none");
    assert_eq!(of(&[init(2, &["name"], "")], ""), [false; 3], "nothing is above the class");
    assert_eq!(of(&[init(2, &["name"], r#""convenience":true"#)], over), [false; 3], "it inherits all of them");
    assert_eq!(of(&[init(2, &["name"], "")], &fields(&[over, PART])), [false; 3], "a part of the type alone");
}

#[test]
fn a_type_that_writes_no_initializer_is_built_by_its_properties_or_those_of_its_supertype() {
    let of = |members: &[String], more: &str, labels: &[&str]| {
        built(members, more, &[labels], |picking, links| {
            let labels = [by_labels(picking, labels)];
            assert!(!picking.implicit_initializer(links[1], &labels).unwrap(), "the link builds nothing");
            picking.implicit_initializer(links[0], &labels).unwrap().then(|| rest(picking, links[0]))
        })
    };
    let holds = list("properties", &[typed("name", "String")]);
    let class_line = Some("Club.swift Club:1".to_string());
    assert_eq!(of(&[], &holds, &["name"]), class_line);
    assert_eq!(of(&[], &holds, &["name", "city"]), None, "it has no such property");
    assert_eq!(of(&[], r#""extends":"Base""#, &["city"]), class_line, "that may be one of the supertype");
    assert_eq!(of(&[init(2, &["town"], "")], &fields(&[&holds, r#""extends":"Kit""#]), &["name"]), None, "it writes its own");
    assert_eq!(of(&[init(2, &["town"], r#""convenience":true"#)], r#""extends":"Kit""#, &["name"]), class_line, "its own hand on to those of the library");
    assert_eq!(of(&[], &fields(&[&holds, r#""kind":"interface""#]), &["name"]), None, "nobody builds a contract");
    assert_eq!(of(&[], &fields(&[&holds, PART]), &["name"]), None, "the type is declared elsewhere");
}
