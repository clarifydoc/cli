//! From a class to the supertype whose method takes the call.

use super::super::climb::Taken;
use super::*;
use crate::tests::{call, class, classes, fields, function, functions, importing, list, param, params, typed, typed_with, BY_PATH, PATH_HOOKS, TYPE_KEYS};
use link_api::{CallHooks, ValueForm};
use model::SymbolLinkRelation::Reference;
use model::SymbolLinkStrategy::{Inheritance, Injection, ValueFlow};

const NONE: &str = r#""calls":{}"#;

fn play(line: u32, types: &[&str]) -> String {
    function("play", [line, line], &params(&types.iter().map(|of| typed("kit", of)).collect::<Vec<_>>()))
}

/// What the files declare, with a `start` that makes these calls from line 81 on, each with what it says.
fn started(made: &[&str], classes_of: &[String]) -> String {
    let calls: Vec<String> = (81..).zip(made).map(|(line, more)| call("club.play", line, more)).collect();
    fields(&[&functions(&[function("start", [80, 99], &list("calls", &calls))]), &classes(classes_of)])
}

fn onto<'a>(line: u32, symbol: &'a str, target: u32) -> Row<'a> {
    row(("Club.java", "start", line), "club.play", ("Club.java", symbol, target)).by(Injection)
}

fn taking<'a>(counts: &'a [u32]) -> Taken<'a> {
    Taken { counts, ..Taken::default() }
}

/// `Club` over `Base` over `Root`, and the contract `Plays` of `Club`.
fn line_of_classes() -> [String; 4] {
    [
        class("Club", [1, 9], &[play(2, &["Kit"])], r#""extends":"Base","implements":["Plays"]"#),
        class("Base", [11, 19], &[play(12, &["Kit", "Kit"])], r#""extends":"Root""#),
        class("Root", [21, 29], &[play(22, &["Kit", "Kit", "Kit"])], ""),
        class("Plays", [31, 39], &[play(32, &["Kit", "Kit", "Kit", "Kit"])], r#""kind":"interface""#),
    ]
}

#[test]
fn the_nearest_supertype_that_takes_every_count_is_meant() {
    let holds = started(&[], &line_of_classes());
    let own = |name| row(("Club.java", "start", 81), name, ("Club.java", "Club.play", 2));
    let made =
        [onto(81, "Club.play", 2), onto(81, "Root.play", 22), own("this.play"), own("club.play"), own("play"), own("play").by(ValueFlow), own("Mine.play")];
    let files = [("Club.java", holds.as_str())];
    let given = Given { stated: r#""selfReceivers":["Mine"]"#, ..java(NONE, &files) };
    asked(given, &made, |picking, links| {
        let of = |at: usize, counts: &[u32]| picking.supertype_taking(links[at], taking(counts)).unwrap().map(|hit| hit.line);
        assert_eq!([&[2][..], &[3], &[4], &[2, 3], &[5], &[1]].map(|counts| of(0, counts)), [Some(12), Some(22), Some(32), None, None, None]);
        assert_eq!(of(1, &[2]), None, "nothing is stated above it");
        assert_eq!(
            (of(2, &[2]), of(3, &[2]), of(4, &[2]), of(6, &[2])),
            (Some(12), None, Some(12), Some(12)),
            "of the direct calls those on the current object"
        );
        assert_eq!(of(5, &[2]), None, "the rule of the link says nothing of a receiver");
        let past = Taken { counts: &[1], past_own: true, ..Taken::default() };
        assert!(picking.supertype_taking(links[0], past).unwrap().is_none(), "past the own method none takes one");
    });
}

#[test]
fn an_overload_whose_kinds_misfit_is_passed_over() {
    let mut above = line_of_classes();
    above[1] = class("Base", [11, 19], &[play(12, &["Kit", "Kit"]), play(13, &["Kit", "Badge"])], r#""extends":"Root""#);
    let holds = started(&[], &above);
    asked(java(NONE, &[("Club.java", &holds)]), &[onto(81, "Club.play", 2)], |picking, links| {
        let ask = |lines: &[u32]| {
            let fits = |overload: OverloadId| Ok(lines.contains(&picking.overload(overload).line.line));
            picking.supertype_taking(links[0], Taken { counts: &[2], fits_kinds: Some(&fits), ..Taken::default() }).unwrap().map(|hit| hit.symbol)
        };
        let base = picking.cx.name("Base.play");
        assert_eq!((ask(&[13]), ask(&[])), (Some(base), None));
        let stops = |_| crate::tests::stop(4205);
        let stopped = picking.supertype_taking(links[0], Taken { counts: &[2], fits_kinds: Some(&stops), ..Taken::default() });
        assert!(stopped.is_err(), "what the question did not answer is no answer of the walk");
    });
}

#[test]
fn a_climb_keeps_the_rule_where_another_part_of_the_class_has_the_method() {
    let own = classes(&[class("Club", [1, 9], &[play(2, &["Kit"])], r#""extends":"Base""#), class("Base", [11, 19], &[play(12, &["Kit", "Kit"])], "")]);
    asked(
        java(NONE, &[("Club.java", &own)]),
        &[row(("Club.java", "start", 40), "club.play", ("Club.java", "Club.play", 2)).by(Injection).with(|link| link.chosen = true)],
        |picking, links| {
            assert!(!picking.climb_to_supertype(links[0], taking(&[5])).unwrap());
            assert_eq!(rest(picking, links[0]), "Club.java Club.play:2 Injection chosen");
            assert!(picking.climb_to_supertype(links[0], taking(&[2])).unwrap());
            assert_eq!(rest(picking, links[0]), "Club.java Base.play:12 Inheritance");
            assert_eq!((picking.link(links[0]).strategy, picking.supertype_taking(links[0], taking(&[2])).unwrap().is_none()), (Inheritance, true));
        },
    );
}

#[test]
fn an_implementation_is_told_by_the_parameters_of_what_it_implements() {
    let methods = [play(12, &["Kit", "Badge"]), play(13, &["Kit", "Kit"]), play(14, &["Badge", "Kit"])];
    let shelf = class(
        "Shelf",
        [1, 9],
        &[play(2, &["Kit", "Kit"]), function("play", [3, 3], &params(&[typed("kit", "Badge"), typed_with("of", "Kit", r#""optional":true"#)]))],
        "",
    );
    let holds = classes(&[shelf, class("Rack", [11, 19], &methods, "")]);
    let made = [row(("Club.java", "start", 40), "shelf.play", ("Club.java", "Rack.play", 12))];
    asked(java(NONE, &[("Club.java", &holds)]), &made, |picking, links| {
        let list = group_of(picking, links[0]);
        let declared = Some((picking.cx.file_of("Club.java"), picking.cx.name("Shelf.play")));
        let of = |declared, counts: &[u32]| picking.implementation_of(&list, declared, counts).unwrap().map(|overload| picking.overload(overload).line.line);
        assert_eq!((of(declared, &[1]), of(declared, &[2]), of(declared, &[3]), of(None, &[1])), (Some(14), None, None, None), "of two none is told");
    });
}

#[test]
fn a_library_key_names_the_method_the_count_and_the_types_of_the_library() {
    let club = class("Club", [1, 9], &[play(2, &["Kit"]), play(3, &["Badge"])], r#""extends":"Base""#);
    let holds = started(
        &[r#""argCount":1"#, "", r#""argCount":1,"argCountApproximate":true"#],
        &[club, class("Base", [11, 19], &[], r#""extends":"Store","implements":["Counts"]"#)],
    );
    let nowhere = row(("Club.java", "start", 81), "club.play", ("Club.java", "Gone.play", 2));
    let made = [onto(81, "Club.play", 2), onto(82, "Club.play", 2), onto(83, "Club.play", 2), nowhere, onto(81, "start", 80)];
    asked(java(NONE, &[("Club.java", &holds)]), &made, |picking, links| {
        let texts = &picking.cx.run.texts;
        let keys = picking.library_keys(links[0]).unwrap().unwrap();
        let shown: Vec<_> =
            keys.iter().map(|key| (texts.get(key.method), key.count, key.foreign.iter().map(|name| texts.get(*name)).collect::<Vec<_>>())).collect();
        assert_eq!(shown, [("play", 1, vec!["Counts", "Store"])]);
        for (at, link) in links.iter().enumerate().skip(1) {
            assert!(picking.library_keys(*link).unwrap().is_none(), "link {at}: no count is known, or no class of the project");
        }
    });
}

/// An `Integer` boxes an `int`.
const BOXING: Hooks = Hooks {
    calls: &CallHooks {
        value_form: Some(|written| match written {
            "int" => Some(ValueForm::Primitive),
            "Integer" => Some(ValueForm::Boxed),
            _ => None,
        }),
        ..TYPE_KEYS
    },
    ..Hooks::NONE
};
const BOXES: &str = r#""calls":{"has":{"overloadTypeKey":true,"valueForm":true}}"#;

#[test]
fn a_supertype_adds_an_overload_where_its_parameters_are_written_otherwise() {
    let of = |own: &[&[&str]], above: &[&[&str]]| {
        let methods = |from: u32, all: &[&[&str]]| (from..).zip(all).map(|(line, types)| play(line, types)).collect::<Vec<_>>();
        let holds = started(&[], &[class("Club", [1, 9], &methods(2, own), r#""extends":"Base""#), class("Base", [11, 19], &methods(12, above), "")]);
        asked(Given { hooks: &BOXING, ..java(BOXES, &[("Club.java", &holds)]) }, &[onto(81, "Club.play", 2)], |picking, links| {
            picking.inherits_overload(links[0], (picking.cx.name("Club"), picking.cx.name("play")), &group_of(picking, links[0])).unwrap()
        })
    };
    let two: &[&[&str]] = &[&["int"], &["Kit"]];
    assert!(!of(two, &[&["Kit"], &["int"]]), "both are written in the class");
    assert!(of(two, &[&["Kit"], &["Badge"]]));
    assert!(of(two, &[&["Kit"], &["Integer"]]));
}

#[test]
fn most_groups_need_no_walk() {
    let methods = |line| [play(line, &["Kit"]), play(line + 1, &["Badge"])];
    let holds = started(
        &[],
        &[
            class("Club", [1, 9], &methods(2), ""),
            class("Base", [11, 19], &methods(12), ""),
            class("Cup", [21, 29], &[function("win", [22, 22], ""), function("win", [23, 23], "")], ""),
        ],
    );
    asked(java(NONE, &[("Club.java", &holds)]), &[onto(81, "Club.play", 2)], |picking, links| {
        assert_eq!(["win", "play", "start"].map(|name| picking.is_only_group(picking.cx.name(name))), [true, false, true]);
        assert!(
            !picking.inherits_overload(links[0], (picking.cx.name("Club"), picking.cx.name("play")), &group_of(picking, links[0])).unwrap(),
            "the class states no supertype"
        );
    });
}

#[test]
fn a_better_overload_is_asked_for_only_where_the_language_boxes_last() {
    let holds = started(&[r#""argCount":1"#, r#""argCount":1,"argKinds":["int"],"argCountApproximate":true"#], &line_of_classes());
    let strict = BOXES.replace(r#""has""#, r#""strictArity":true,"has""#);
    let reference = |link: &mut Link| link.relation = Reference;
    let made = [onto(81, "Club.play", 2), onto(82, "Club.play", 2), onto(81, "Club.play", 2).with(reference), onto(81, "Root.play", 22)];
    let no = |calls: &str| {
        asked(Given { hooks: &BOXING, ..java(calls, &[("Club.java", &holds)]) }, &made, |picking, links| {
            let group = || group_of(picking, links[0]);
            links.iter().all(|link| !picking.climb_to_better_overload(*link, &group()).unwrap())
        })
    };
    assert!(no(&strict), "the kinds or the count of a call are not known, the link is a reference, or nothing stands above");
    assert!(no(r#""calls":{"strictArity":true}"#));
}

#[test]
fn a_receiver_declared_as_another_class_calls_a_method_of_that_one() {
    let mut above = line_of_classes().to_vec();
    above.push(class("Stadium", [41, 49], &[play(42, &["Kit", "Kit"])], ""));
    let of = |declared: &str| {
        let calls = list("calls", &[call("self.play", 81, r#""argCount":2"#)]);
        let start = function("start", [80, 99], &fields(&[&params(&[param("self", &format!(r#""type":"{declared}""#))]), &calls]));
        let holds = fields(&[&functions(&[start]), &classes(&above)]);
        let made = [row(("Club.java", "start", 81), "self.play", ("Club.java", "Club.play", 2))];
        asked(java(NONE, &[("Club.java", &holds)]), &made, |picking, links| picking.supertype_taking(links[0], taking(&[2])).unwrap().map(|hit| hit.line))
    };
    assert_eq!(["Club", "Base", "Stadium", "Elsewhere"].map(of), [Some(12), Some(12), None, Some(12)], "a type that is found nowhere says nothing");
}

#[test]
fn a_function_that_was_read_for_a_member_takes_no_call() {
    // `void league::vehicle::start(int)`: the class was read as a namespace, so its member is a function without a class.
    let header = classes(&[class("vehicle", [1, 9], &[], r#""namespace":"league""#)]);
    let including = |holds: &str| fields(&[&importing(&["vehicle.h"]), holds]);
    let begin = function("start", [3, 5], &fields(&[r#""namespace":"league::vehicle","isExported":true"#, &params(&[typed("gear", "int")])]));
    let car = including(&classes(&[class("Car", [1, 9], &[function("start", [2, 2], "")], r#""extends":"vehicle""#)]));
    let climbs = |more: &[String]| {
        let source = including(&fields(&[&functions(std::slice::from_ref(&begin)), &classes(more)]));
        let files = [("vehicle.h", header.as_str()), ("vehicle.cc", source.as_str()), ("car.cc", car.as_str())];
        let stated = fields(&[BY_PATH, r#""typesSpanFiles":true,"importsShareScope":true"#]);
        let given = Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, loaded: NONE, files: &files, ..Given::default() };
        asked(given, &[row(("car.cc", "Car.go", 7), "self.start", ("car.cc", "Car.start", 2))], |picking, links| {
            (picking.climb_to_supertype(links[0], taking(&[1])).unwrap(), rest(picking, links[0]))
        })
    };
    assert_eq!(climbs(&[]), (false, "car.cc Car.start:2".to_string()));
    let star = class("star", [11, 19], &[function("start", [12, 12], &params(&[typed("gear", "int")]))], "");
    assert_eq!(climbs(&[star]), (true, "vehicle.cc start:3 Inheritance".to_string()), "a symbol without a point is cut before its last character");
}
