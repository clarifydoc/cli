//! The whole pass, up to where the links rest in the end.

use super::*;
use crate::tests::{call, class, classes, fields, function, functions, list, params, typed, TYPE_KEYS};
use crate::{ProjectGroups, Ties};
use link_api::CallHooks;
use model::SymbolLinkRelation::Instantiates;
use model::SymbolLinkStrategy::{Constructor, Injection, InterfaceRedirect};

/// An `int` is an `Integer`.
const KEYED: Hooks = Hooks { calls: &CallHooks { value_supertypes: Some(|key| (key == "int").then_some(&["Integer"][..])), ..TYPE_KEYS }, ..Hooks::NONE };
const KEYS: &str = r#""calls":{"has":{"overloadTypeKey":true,"valueSupertypes":true}}"#;
const LIBRARY: &str = r#""extends":"Store""#;

fn play(name: &str, line: u32, types: &[&str], more: &str) -> String {
    let taken: Vec<String> = types.iter().map(|of| typed("kit", of)).collect();
    function(name, [line, line], &fields(&[&params(&taken), more]))
}

/// A `start` that makes these calls from line 81 on, each with the kinds of its arguments.
fn start(made: &[(&str, &[&str])]) -> String {
    let passed = |kinds: &[&str]| format!(r#""argCount":{},"argKinds":{kinds:?}"#, kinds.len());
    let calls: Vec<String> = (81..).zip(made).map(|(line, (name, kinds))| call(name, line, &passed(kinds))).collect();
    functions(&[function("start", [80, 99], &list("calls", &calls))])
}

fn keyed<'a>(language: &'a str, files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language, hooks: &KEYED, loaded: KEYS, files, ..Given::default() }
}

/// The definition of what is declared on a line of `club.h`.
fn defined(name: &str, line: u32, takes: &str, declared: u32) -> String {
    play(name, line, &[takes], &format!(r#""pairedWith":{{"file":"club.h","line":{declared}}}"#))
}

#[test]
fn a_link_onto_a_declaration_goes_to_its_body() {
    let body = functions(&[defined("Club::play", 12, "Kit", 2), defined("Club::play", 13, "Badge", 3)]);
    let main = start(&[("play", &["Badge"]), ("play", &["Kit"])]);
    let from = |file, line| row((file, "start", line), "play", ("club.h", "Club::play", 2));
    let files = [("club.h", ""), ("club.cpp", body.as_str()), ("main.cpp", &main)];
    assert_eq!(
        rests(keyed("cpp", &files), &[from("main.cpp", 81), from("main.cpp", 82), from("club.h", 7)]),
        ["club.cpp Club::play:13 chosen", "club.cpp Club::play:12 chosen", "club.cpp Club::play:12 joined"],
        "from the file that declares it, the link joins the two"
    );
}

#[test]
fn of_several_bodies_that_of_the_callers_own_file_is_meant() {
    let body = || functions(&[defined("Club::play", 12, "Kit", 2), defined("Club::play", 13, "Badge", 3)]);
    let (mac, main) = (body(), start(&[("play", &["Badge"])]));
    let linux = body();
    let files = [("club.h", ""), ("mac.cpp", mac.as_str()), ("linux.cpp", &linux), ("main.cpp", &main)];
    let from = |file, line| row((file, "start", line), "play", ("club.h", "Club::play", 3));
    let rows = [from("main.cpp", 81), from("linux.cpp", 40), from("mac.cpp", 40)];
    assert_eq!(rests(keyed("cpp", &files), &rows), ["mac.cpp Club::play:13 of 2", "linux.cpp Club::play:13", "mac.cpp Club::play:13"]);
    let tied = with_run(keyed("cpp", &files), |cx| {
        let (mut links, ids) = listed(cx, &rows);
        let mut ties = Ties::default();
        super::super::super::pick_overloads(cx, &mut links, &ProjectGroups::default(), Some(&mut ties)).unwrap();
        ties.0.rows().iter().map(|(link, lines)| (ids.iter().position(|id| id == link), lines.clone())).collect::<Vec<_>>()
    });
    assert_eq!(tied, [(Some(0), vec![13])], "a tie names the bodies in the file of the link");
}

#[test]
fn a_link_onto_one_body_of_a_class_chooses_among_all_that_it_declares() {
    let part =
        |line: u32, declared: u32, takes: &str| classes(&[class("Club", [line, line + 9], &[defined("play", line, takes, declared)], r#""extension":true"#)]);
    let (kits, badges) = (part(12, 2, "Kit"), part(22, 3, "Badge"));
    let main = start(&[("club.play", &["Badge"]), ("club.play", &["Kit"]), ("club.play", &[""])]);
    let files = [("club.h", ""), ("kits.cpp", kits.as_str()), ("badges.cpp", &badges), ("main.cpp", &main)];
    let rows = [81, 82, 83].map(|line| row(("main.cpp", "start", line), "club.play", ("kits.cpp", "Club.play", 12)));
    assert_eq!(rests(keyed("cpp", &files), &rows), ["badges.cpp Club.play:22 chosen", "kits.cpp Club.play:12 chosen", "kits.cpp Club.play:12 of 2"]);
}

/// `Club` with members that have no body here, and `play` for a badge, which has one.
fn declaring(members: &[String]) -> String {
    classes(&[class("Club", [1, 9], &[play("play", 5, &["Badge"], ""), play("Club", 6, &["Badge"], "")], &list("declaredMembers", members))])
}

#[test]
fn an_overload_without_a_body_is_the_class_where_that_is_built_and_else_nothing() {
    let holds = declaring(&[play("play", 2, &["Kit"], ""), play("Club", 3, &["Kit"], ""), play("play", 4, &["Cup"], ""), play("Club", 7, &["Cup"], "")]);
    let main = start(&[("Club", &["Kit"]), ("club.play", &["Kit"]), ("Club", &["Badge"]), ("Club", &[""]), ("club.play", &[""])]);
    let files = [("club.h", holds.as_str()), ("main.cpp", &main)];
    let build =
        |line, target| row(("main.cpp", "start", line), "Club", ("club.h", "Club.Club", target)).by(Constructor).with(|link| link.relation = Instantiates);
    let member = |line| row(("main.cpp", "start", line), "club.play", ("club.h", "Club.play", 5));
    assert_eq!(
        rests(keyed("cpp", &files), &[build(81, 6), member(82), build(83, 3), build(84, 6), member(85)]),
        ["club.h Club:1 Constructor chosen", "club.h Club.Club:6 Constructor chosen", "club.h Club.Club:6 Constructor of 3", "club.h Club.play:5 of 3"]
    );
}

/// Three classes that nothing is above.
fn kinds() -> [String; 3] {
    [(41, "Kit"), (43, "Badge"), (45, "Cup")].map(|(line, name)| class(name, [line, line + 1], &[], ""))
}

/// The interface `Plays` and `Club`, which implements it and has one `play` more.
fn contract(more: &str) -> String {
    let plays = class("Plays", [1, 9], &[play("play", 2, &["Badge"], ""), play("play", 3, &["Kit", "Kit"], "")], r#""kind":"interface""#);
    let own = [play("play", 12, &["Kit"], ""), play("play", 13, &["Badge"], ""), play("play", 14, &["Kit", "Kit"], "")];
    classes(&[plays, class("Club", [11, 19], &own, more)])
}

#[test]
fn a_redirect_rests_on_the_overload_that_the_interface_declares() {
    let holds = contract(LIBRARY);
    let main = start(&[("club.play", &[""]), ("club.play", &[""])]);
    let files = [("Club.java", holds.as_str()), ("Main.java", &main)];
    let onto = |line, symbol, target| row(("Main.java", "start", line), "club.play", ("Club.java", symbol, target));
    let redirect = |line| onto(line, "Club.play", 12).by(InterfaceRedirect);
    assert_eq!(
        rests(keyed("java", &files), &[onto(81, "Plays.play", 3), redirect(81), redirect(82)]),
        ["Club.java Plays.play:2 chosen", "Club.java Club.play:13 InterfaceRedirect of 2", "Club.java Club.play:12 InterfaceRedirect of 2"],
        "without the call's link to the interface the first one is taken"
    );
}

#[test]
fn a_property_takes_what_no_overload_does() {
    let of = |more: &str, line: u32, change: fn(&mut Link)| {
        let own = [play("play", 2, &["Kit"], ""), play("play", 3, &["Badge"], ""), play("play", 4, &["Kit", "Kit"], more)];
        let holds = classes(&[&kinds()[..], &[class("Club", [1, 9], &own, LIBRARY)]].concat());
        let main = start(&[("club.play", &["int"])]);
        rests(
            keyed("java", &[("Club.java", &holds), ("Main.java", &main)]),
            &[row(("Main.java", "start", 81), "club.play", ("Club.java", "Club.play", line)).with(change)],
        )
    };
    const PROPERTY: &str = r#""property":true"#;
    assert_eq!([of("", 2, |_| ()), of(PROPERTY, 2, |_| ()), of(PROPERTY, 4, |_| ())], [vec![], vec!["Club.java Club.play:4"], vec!["Club.java Club.play:4"]]);
}

#[test]
fn a_call_that_no_argument_confirms_may_be_one_of_the_library() {
    let of = |base: &[String], other: &str| {
        let own = [play("play", 2, &["Kit", "object"], ""), play("play", 3, &["Badge", "object"], "")];
        let holds = classes(&[&kinds()[..], &[class("Club", [1, 9], &own, r#""extends":"Base""#), class("Base", [11, 19], base, LIBRARY)]].concat());
        let main = start(&[("club.play", &["?", "Stream"]), ("club.play", &[other, "Stream"])]);
        let onto = |line| row(("Main.java", "start", line), "club.play", ("Club.java", "Club.play", 2)).by(Injection);
        rests(keyed("java", &[("Club.java", &holds), ("Main.java", &main)]), &[onto(81), onto(82)])
    };
    assert_eq!(of(&[], "Kit"), ["Club.java Club.play:2 Injection of 2", "Club.java Club.play:2 Injection chosen"]);
    assert_eq!(of(&[], "int"), [""; 0], "the other call shows that the library has one");
    let above = |more: &str| [play("play", 12, &["Cup", "Stream"], ""), play("play", 13, &["Cup", "Cup"], ""), play("play", 14, &["Badge", more], "")];
    assert_eq!(of(&above("Kit"), "int"), ["Club.java Base.play:12 Inheritance chosen"], "a supertype of the project takes what the argument is");
    assert_eq!(of(&above("Stream"), "int"), ["Club.java Base.play:14 Inheritance of 2"], "the supertype's own overloads tie");
}
