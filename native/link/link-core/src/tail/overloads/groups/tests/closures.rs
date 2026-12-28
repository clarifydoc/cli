//! What a closure can be passed as, and the class behind a constructor.

use super::*;
use crate::basics::arg_fit::NOT_A_LAMBDA_TARGET;
use crate::tests::{call, calls, class, classes, fields, function, functions, list, method, params, typed};
use link_api::{CallHooks, Text};

const CLUB: &str = "src/club.go";

/// A closure of no parameters is written `()->Void`, and `(T)->Void` takes it too. Nothing is known of `any`.
const CLOSURES: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| match written {
            "()->Void" => "->0".into(),
            "(T)->Void" => "->1".into(),
            _ => written.into(),
        }),
        refuses_argument: Some(|_, written, names| match written {
            "any" => None,
            "(T)->Void" => Some(false),
            _ => Some(!(names.open)(written)),
        }),
        empty_closure_picks: Some(|own, open| own.iter().all(|own| *own == "()->Void") && open.contains(&"(T)->Void")),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

const PICKS: &str = r#""calls":{"has":{"overloadTypeKey":true,"refusesArgument":true,"emptyClosurePicks":true}}"#;

fn asked<T>(loaded: &str, files: &[(&str, &str)], ask: impl FnOnce(&Picking) -> T) -> T {
    picking(Given { hooks: &CLOSURES, loaded, files, ..Given::default() }, ask)
}

#[test]
fn a_closure_is_refused_as_the_language_of_the_overload_says() {
    let open = r#""typeParameterNames":["T"]"#;
    let holds = fields(&[&functions(&[function("pass", [1, 1], open), method("pass", 2)]), r#""tupleTypeAliases":["Pair"]"#]);
    let refuses = |loaded: &str, line, written_out| {
        asked(loaded, &[(CLUB, &holds)], |picking| {
            let of = overload(picking, "pass", line);
            ["T", "Pair", "int", "any"].map(|written| picking.refuses_closure(of, "->1", written, written_out).unwrap())
        })
    };
    assert_eq!(refuses(PICKS, 1, true), [Some(false), Some(false), Some(true), None]);
    assert_eq!(refuses(PICKS, 2, true), [Some(true), Some(false), Some(true), None]);
    // Of a value it is not said that a parameter takes any number of parameters.
    assert_eq!(refuses(PICKS, 1, false), [None, None, Some(true), None]);
    assert_eq!(refuses("", 1, true), [None; 4]);
}

/// The lines of the overloads that stay for the arguments. Each overload is the types of its parameters.
fn staying(loaded: &str, overloads: &[&[&str]], kinds: &[&str], written: &[&str]) -> Vec<String> {
    let one = |(line, of): (u32, &&[&str])| {
        let own: Vec<String> = of.iter().map(|of| typed("to", of)).collect();
        function("pass", [line, line], &params(&own))
    };
    let holds = functions(&(1..).zip(overloads).map(one).collect::<Vec<_>>());
    asked(loaded, &[(CLUB, &holds)], |picking| {
        let family = (1..).zip(overloads).map(|(line, _)| overload(picking, "pass", line)).collect();
        let [kinds, written] = [kinds, written].map(|kinds| kinds.iter().map(|kind| picking.cx.name(kind)).collect::<Vec<Text>>());
        picking.without_void_fills(family, &kinds, &written).unwrap().into_iter().map(|of| line_of(picking, of)).collect()
    })
}

#[test]
fn an_empty_closure_goes_to_the_overload_that_takes_it_as_it_is_written() {
    let both: [&[&str]; 2] = [&["(T)->Void"], &[" ()->Void "]];
    assert_eq!(staying(PICKS, &both, &["->0"], &["->0"]), ["2"]);
    // One value more than the closure, which is taken as the same or as another type.
    assert_eq!(staying(PICKS, &[&["int", "(T)->Void"], &["int", "()->Void"]], &["int", "->0"], &["int", "->0"]), ["2"]);
    assert_eq!(staying(PICKS, &[&["int", "(T)->Void"], &["long", "()->Void"]], &["int", "->0"], &["int", "->0"]), ["1", "2"]);
    assert_eq!(staying(PICKS, &[&["", "(T)->Void"], &["", "()->Void"]], &["int", "->0"], &["int", "->0"]), ["1", "2"]);
    // No overload takes it as it is, or none by a type parameter.
    assert_eq!(staying(PICKS, &[&["(T)->Void"], &["(T)->Void"]], &["->0"], &["->0"]), ["1", "2"]);
    assert_eq!(staying(PICKS, &[&["int"], &["()->Void"]], &["->0"], &["->0"]), ["1", "2"]);
    // A value that holds a closure, a closure with parameters, another count, a language that picks none.
    assert_eq!(staying(PICKS, &both, &["->0"], &["club"]), ["1", "2"]);
    assert_eq!(staying(PICKS, &both, &["->1"], &["->1"]), ["1", "2"]);
    assert_eq!(staying(PICKS, &[&["(T)->Void"], &["()->Void"], &["int", "int"]], &["->0"], &["->0"]), ["2", "3"]);
    assert_eq!(staying("", &both, &["->0"], &["->0"]), ["1", "2"]);
    // Every closure has to be taken as it is written.
    let two: [&[&str]; 2] = [&["(T)->Void", "()->Void"], &["()->Void", "()->Void"]];
    assert_eq!(staying(PICKS, &two, &["->0", "->0"], &["->0", "->0"]), ["2"]);
}

#[test]
fn only_a_function_type_takes_a_closure_where_the_language_says_so() {
    let holds = fields(&[&classes(&[class("Club", [1, 2], &[], ""), class("Pass", [3, 4], &[], "")]), r#""functionTypeAliases":["Pass"]"#]);
    asked("", &[(CLUB, &holds)], |picking| {
        let of = |key: &str| picking.cx.run.texts.get(picking.only_functions(picking.cx.name(key)).unwrap()).to_owned();
        assert_eq!(["Club", "Pass", "Action", "League.Action"].map(of), [NOT_A_LAMBDA_TARGET, "->", "->", "->"]);
        assert_eq!(["int", "string", "object", "Club[]", "->1", ""].map(of), ["int", "string", "object", "Club[]", "->1", ""]);
    });
}

#[test]
fn a_closure_stands_for_an_interface_with_one_method_to_fill() {
    let kind = |kind: &str| format!(r#""kind":"{kind}""#);
    let interface = kind("interface");
    let play = || method("play", 2);
    let type_of = |name: &str, methods: &[String], more: &[&str]| class(name, [1, 9], methods, &fields(more));
    let holds = classes(&[
        type_of("League.Action<T>", &[play(), function("rest", [3, 5], ""), function("stop", [6, 6], &calls("rest", 6, ""))], &[&interface]),
        type_of("Pair", &[play(), method("rest", 3)], &[&interface]),
        type_of("Wide", &[play()], &[&interface, r#""extends":"Action""#]),
        type_of("Many", &[play()], &[&interface, r#""implements":["Action"]"#]),
        type_of("Club", &[play()], &[]),
        type_of("Base", &[play()], &[r#""abstract":true"#]),
        type_of("Kind", &[], &[&kind("enum")]),
        type_of("Lap", &[], &[&kind("type")]),
        // Two of a name that differ settle nothing, two that agree do.
        type_of("Cup", &[], &[]),
        type_of("League.Cup", &[play()], &[&interface]),
        type_of("Goal", &[], &[]),
        type_of("League.Goal", &[], &[]),
    ]);
    asked("", &[(CLUB, &holds)], |picking| {
        let of = |name: &str| picking.lambda_target(name).unwrap();
        assert_eq!(["Action", "Outer::Action<Club>", "Pair", "Wide", "Many"].map(of), [Some(true), Some(true), None, None, None]);
        assert_eq!(["Club", "Base", "Kind", "Lap", "Cup", "Goal", "Player"].map(of), [Some(false), None, Some(false), None, None, Some(false), None]);
    });
}

#[test]
fn a_link_onto_a_constructor_rests_on_the_class() {
    let source = functions(&[function("play", [1, 9], &list("calls", &[call("Club", 5, "")]))]);
    let header = classes(&[
        class("Club", [2, 3], &[], r#""extension":true"#),
        class("Club", [11, 19], &[method("Club", 12), method("Club", 13)], ""),
        class("League::Cup", [21, 29], &[], ""),
    ]);
    asked("", &[(CLUB, &source), ("src/club.h", &header)], |picking| {
        let cx = picking.cx;
        let owner = |symbol: &str| picking.constructor_owner(cx.name(symbol)).unwrap().map(|class| cx.run.texts.get(class));
        let owners = ["Club.Club", "Club.__init__", "Club.play", "League::Cup.Cup", "Club", ".Club"].map(owner);
        assert_eq!(owners, [Some("Club"), Some("Club"), None, Some("League::Cup"), None, None]);
        let rested = |symbol: &str, file: Option<&str>| {
            let (link, target) = (link_on(picking, 5, "Club"), cx.name(symbol));
            picking.change(link, |link| link.target_symbol = target);
            let moved = picking.rest_on_class(link, file.map(|file| cx.file_of(file))).unwrap();
            let of = picking.link(link);
            (moved, cx.run.path(of.target_file), cx.run.texts.get(of.target_symbol), of.target_line)
        };
        let header = Some("src/club.h");
        assert_eq!(rested("Club.Club", header), (true, "src/club.h", "Club", 11));
        assert_eq!(rested("Club.Club", None), (false, CLUB, "Club.Club", 0));
        assert_eq!(rested("Club.play", header), (false, CLUB, "Club.play", 0));
        assert_eq!(rested("Player.Player", header), (false, CLUB, "Player.Player", 0));
    });
}
