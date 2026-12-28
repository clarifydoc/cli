//! Members that the caller's own instance cannot have, although its file holds them.

use crate::tests::{class, classes, fields, function, with_run, Given};
use crate::{Cx, SymbolDef};

const STATED: &str = r#""basesStatedOnClass":true"#;
const BLOCKS: &str = r#""memberBlocks":{"self":"self","selfType":"Self"}"#;
const FILE: &str = "ground.x";

fn asked<T>(stated: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
    with_run(Given { language: "rust", stated, files, ..Given::default() }, ask)
}

/// The definition that the file has under the name.
fn def(cx: Cx, name: &str) -> SymbolDef {
    *cx.symbol_in(cx.file_of(FILE), cx.name(name)).unwrap().unwrap()
}

/// Whether `Club` can have the members, for a call on line 3.
fn strange<const N: usize>(stated: &str, files: &[(&str, &str)], members: [&str; N]) -> [bool; N] {
    asked(stated, files, |cx| members.map(|member| cx.unrelated_member(cx.file_of(FILE), cx.name("Club"), 3, def(cx, member)).unwrap()))
}

#[test]
fn a_member_is_strange_where_no_class_of_the_family_has_it() {
    let method = |name: &str, line: u32| [function(name, [line, line], "")];
    let ground = |more: &str| {
        classes(&[
            class("Club", [1, 9], &method("train", 3), r#""extends":"Team""#),
            class("Kit", [4, 5], &method("fold", 5), ""),
            class("Team", [10, 19], &method("play", 11), more),
            class("Junior", [20, 29], &method("learn", 21), r#""extends":"Club""#),
            class("Garage", [30, 39], &method("park", 31), ""),
        ])
    };
    let members = ["Club.train", "Kit.fold", "Team.play", "Junior.learn", "Garage.park"];
    assert_eq!(strange(STATED, &[(FILE, &ground(""))], members), [false, true, false, false, true]);
    assert_eq!(strange("", &[(FILE, &ground(""))], members), [false; 5], "the bases are not all known");
    assert_eq!(strange(STATED, &[(FILE, &ground(r#""openMembers":true"#))], members), [false; 5], "a base answers more than it says");
    asked(STATED, &[(FILE, &ground(""))], |cx| {
        let park = |class: &str, line: u32| cx.unrelated_member(cx.file_of(FILE), cx.name(class), line, def(cx, "Garage.park")).unwrap();
        assert_eq!([park("Club", 3), park("", 3), park("Tram", 3)], [true, false, false], "the caller is in no class that is known");
        // The call stands in a class of the garage's own family.
        assert_eq!([park("Club", 31), park("Garage", 3)], [false, false]);
    });
}

#[test]
fn a_function_of_no_class_is_no_strange_member() {
    let held = fields(&[&classes(&[class("Club", [1, 9], &[], "")]), &crate::tests::list("functions", &[function("park", [11, 12], "")])]);
    assert_eq!(strange(STATED, &[(FILE, &held)], ["park"]), [false]);
}

/// Whether the member is one of another type than `Club`, for a call on `head` on line 3.
fn others(cx: Cx, head: &str, member: SymbolDef, line: u32) -> bool {
    cx.other_types_member(cx.file_of(FILE), head, cx.name("Club"), line, member).unwrap()
}

#[test]
fn a_member_of_another_type_is_none_of_the_callers() {
    let block = |of: &str, lines: [u32; 2], method: &str, more: &str| {
        class(of, lines, &[function(method, [lines[0] + 1, lines[1]], "")], &format!(r#""extension":true{more}"#))
    };
    let ground = classes(&[
        class("Club", [1, 1], &[], ""),
        class("Garage", [2, 2], &[], ""),
        class("Guest", [40, 40], &[], r#""kind":"interface""#),
        block("Club", [3, 9], "train", ""),
        block("Garage", [10, 19], "park", ""),
        block("Guest", [41, 49], "greet", ""),
    ]);
    asked(BLOCKS, &[(FILE, &ground)], |cx| {
        let ask = |head: &str, name: &str| others(cx, head, def(cx, name), 5);
        assert_eq!([ask("self", "Garage.park"), ask("Self", "Garage.park"), ask("this", "Garage.park")], [true, true, false]);
        assert_eq!([ask("self", "Club.train"), ask("self", "Guest.greet")], [false, false], "its own, and one of an interface");
        assert_eq!([ask("Self", "Garage"), ask("self", "Garage")], [true, false], "the type is no member");
        assert!(!others(cx, "self", def(cx, "Garage.park"), 12), "the call stands in the block of the other type");
        assert!(!cx.other_types_member(cx.file_of(FILE), "self", cx.name(""), 5, def(cx, "Garage.park")).unwrap());
        assert!(!cx.other_types_member(cx.file_of(FILE), "self", cx.name("Tram"), 5, def(cx, "Garage.park")).unwrap());
    });
    asked("", &[(FILE, &ground)], |cx| assert!(!others(cx, "self", def(cx, "Garage.park"), 5)));
}

#[test]
fn a_value_that_forwards_has_the_members_of_others_but_for_those_it_implements_itself() {
    let ground = |own: &str| {
        let park = [function("park", [11, 12], r#""traitImpl":"league::Parks<Car>""#)];
        let wash = [function("wash", [21, 22], "")];
        classes(&[
            class("Club", [1, 1], &[], &format!(r#""openMembers":true{own}"#)),
            class("Garage", [2, 2], &[], ""),
            class("Garage", [10, 19], &park, r#""extension":true"#),
            class("Garage", [20, 29], &wash, r#""extension":true"#),
        ])
    };
    let ask = |own: &str| {
        asked(BLOCKS, &[(FILE, &ground(own))], |cx| ["Garage.park", "Garage.wash"].map(|name| ["self", "Self"].map(|head| others(cx, head, def(cx, name), 5))))
    };
    assert_eq!(ask(""), [[false, true], [false, true]]);
    assert_eq!(ask(r#","implements":["Parks<Tram>"]"#), [[true, true], [false, true]]);
    assert_eq!(ask(r#","implements":["Washes"]"#), [[false, true], [false, true]]);
}

#[test]
fn an_interface_is_known_by_its_last_name() {
    let leaf = super::super::strangers::interface_leaf;
    assert_eq!(["std::convert::From<Club>", "league.Parks", " Parks <Car>", "Parks"].map(leaf), ["From", "Parks", "Parks", "Parks"]);
}
