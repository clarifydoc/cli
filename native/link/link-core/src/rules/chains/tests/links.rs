//! The function that a call reaches, asked for what it gives.

use super::*;
use crate::calls::PackageCall;
use crate::tests::stop;
use crate::tests::{call, import, imports, BY_PATH, PATH_HOOKS};
use crate::TypeRef;

/// `play` of `a.ts` writes the calls of a function that `b.ts` has.
fn linked(rows: &[String], ask: impl FnOnce(Cx) -> Res<Option<crate::Link>>) -> Res<String> {
    let brings = imports(&[import("b.ts", r#""specifiers":["makeKit"]"#)]);
    let own = fields(&[&brings, &functions(&[function("play", [20, 29], &list("calls", rows)), function("rest", [30, 31], "")])]);
    let other = functions(&[function("makeKit", [1, 2], r#""returnType":"Kit""#)]);
    with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &own), ("b.ts", &other)]), |cx| {
        Ok(ask(cx)?.map_or("none".into(), |link| format!("{} {}", cx.run.path(link.target_file), cx.run.texts.get(link.target_symbol))))
    })
}

/// A call of what `b.ts` brings.
const ACROSS: &str = r#""kind":"cross-file","target":"b.ts""#;

#[test]
fn an_imported_function_is_the_one_that_its_call_reaches() {
    let of = |rows: &[String], symbol: &str, name: &str| linked(rows, |cx| cx.imported_function_link(cx.file_of("a.ts"), cx.name(symbol), cx.name(name)));
    let rows = [call("makeKit", 21, ACROSS)];
    assert_eq!([of(&rows, "play", "makeKit"), of(&rows, "rest", "makeKit"), of(&rows, "play", "makeFan")], [ok("b.ts makeKit"), ok("none"), ok("none")]);
}

#[test]
fn a_call_is_not_asked_inside_its_own_answer() {
    let rows = [call("makeKit", 21, ACROSS)];
    let of = |in_chain: bool| {
        linked(&rows, |cx| {
            let (file, symbol, name) = (cx.file_of("a.ts"), cx.name("play"), cx.name("makeKit"));
            let asked = PackageCall { file, symbol, name, in_chain };
            let _open = crate::calls::guards::open(&cx.caches.calls.resolving_package_calls, asked).unwrap();
            cx.imported_function_link(file, symbol, name)
        })
    };
    assert_eq!([of(false), of(true)], [ok("none"), ok("b.ts makeKit")]);
}

#[test]
fn an_imported_function_types_the_receiver() {
    let brings = imports(&[import("b.ts", r#""specifiers":["makeKit"]"#)]);
    let own = fields(&[&brings, &functions(&[function("play", [20, 29], &calls("makeKit", 21, ACROSS))])]);
    let other = |more: &str| fields(&[&functions(&[function("makeKit", [1, 2], more)]), &classes(&[holds("Kit", [5, 8], &[])])]);
    let of = |more: &str| point_of(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &own), ("b.ts", &other(more))]), "play", "makeKit()");
    assert_eq!([of(r#""returnType":"Kit""#), of(r#""returnedFrom":["new Kit()"]"#), of("")], [ok("b.ts Kit"), ok("b.ts Kit"), ok("none")]);
}

#[test]
fn of_two_functions_of_one_name_the_call_says_which() {
    let of = |rows: &[String]| -> Res<Option<u32>> {
        let twins = [function("makeKit", [1, 2], ""), function("makeKit", [5, 6], ""), function("play", [20, 29], &list("calls", rows))];
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &functions(&twins))]), |cx| {
            let (file, name) = (cx.file_of("a.ts"), cx.name("makeKit"));
            assert_eq!(cx.function_name_count(file, name), Ok(2));
            Ok(cx.linked_head_def(file, cx.name("play"), name)?.map(|def| def.line))
        })
    };
    assert_eq!(of(&[]), Ok(None), "no call of the caller says it");
    assert!(of(&[call("makeKit", 21, "")]).unwrap().is_some());
}

#[test]
fn a_function_that_stands_alone_is_the_one_in_the_index() {
    let file = functions(&[function("makeKit", [1, 2], ""), function("play", [20, 29], &calls("makeKit", 21, ""))]);
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
        let (file, play, name) = (cx.file_of("a.ts"), cx.name("play"), cx.name("makeKit"));
        assert_eq!(cx.linked_head_def(file, play, name), Ok(None));
        let called = cx.called_function(file, play, name).unwrap().unwrap();
        assert_eq!((called.file, called.def.line), (file, 1));
    });
}

#[test]
fn a_function_of_the_file_waits_behind_what_the_caller_has() {
    let of = |caller: &str, symbol: &str| {
        let squad = class("Squad", [1, 9], &[function("makeKit", [2, 3], ""), function("play", [4, 5], "")], "");
        let make = function("makeKit", [30, 31], r#""returnType":"Kit""#);
        let file = fields(&[&classes(&[squad, holds("Kit", [10, 12], &[])]), &functions(&[make, function("play", [20, 29], caller)])]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
            let head = Segment { call: true, ..Segment::named(cx.name("makeKit")) };
            Ok(told(cx, cx.same_file_function_result(place(cx, "a.ts", symbol), head, false)?))
        })
    };
    assert_eq!([of("", "play"), of("", "Squad.play")], [ok("a.ts Kit"), ok("none")]);
    assert_eq!([of(&list("params", &[typed("makeKit", "")]), "play"), of(&locals(&[typed("makeKit", "")]), "play")], [ok("none"), ok("none")]);
}

#[test]
fn a_class_lacks_what_no_base_has_either() {
    let squad = class("Squad", [1, 9], &[function("play", [2, 3], "")], "");
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &classes(&[squad]))]), |cx| {
        let lacks = |class: &str, name: &str| cx.own_class_lacks(cx.file_of("a.ts"), cx.name(class), cx.name(name)).unwrap();
        assert_eq!([lacks("Squad", "rest"), lacks("Squad", "play"), lacks("Fans", "rest"), lacks("", "rest")], [true, false, false, false]);
    });
}

#[test]
fn arguments_are_compared_where_the_language_ranks_overloads() {
    let asked = |loaded: &str, more: &str, name: &str| {
        let make = function("makeKit", [30, 31], "");
        let file = functions(&[make, function("play", [20, 29], &calls(name, 21, more))]);
        with_run(Given { language: "typescript", loaded, files: &[("a.ts", &file)], ..Given::default() }, |cx| {
            cx.arguments_misfit(place(cx, "a.ts", "play"), Segment::named(cx.name(name)))
        })
    };
    let ranks = r#""calls":{"has":{"overloadTypeKey":true}}"#;
    let said = r#""argKinds":["number"]"#;
    assert_eq!(asked("", said, "makeKit"), Ok(false));
    assert_eq!(asked(r#""calls":{"has":{}}"#, said, "makeKit"), Ok(false));
    assert_eq!([asked(ranks, "", "makeKit"), asked(ranks, said, "makeFan")], [Ok(false), Ok(false)], "no argument, no function");
    assert_eq!(asked(ranks, said, "makeKit"), stop(19667));
}

#[test]
fn a_function_is_called_through_a_path_of_modules() {
    let scope = r#""pathCallTypesNeedScope":{"separator":"::","selfTypes":[]}"#;
    let of = |stated: &str, from: &str| {
        let file = fields(&[&classes(&[holds("Kit", [10, 12], &[])]), &functions(&[function("play", [20, 29], "")])]);
        with_run(Given::of(&Hooks::NONE, stated, &[("a.ts", &file)]), |cx| {
            Ok(told(cx, cx.path_function_result(place(cx, "a.ts", "play"), cx.name(from), false)?))
        })
    };
    assert_eq!([of("", "cup::draw()"), of(scope, "draw()"), of(scope, "cup::draw")], [ok("none"), ok("none"), ok("none")]);
    assert_eq!([of(scope, "cup::draw().first()"), of(scope, "home.cup::draw()"), of(scope, "cup::draw()")], [ok("none"), ok("none"), ok("none")]);
}

#[test]
fn a_path_that_the_class_is_written_with_is_in_scope() {
    let file = classes(&[holds("Kit", [10, 12], &[])]);
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file), ("b.ts", "")]), |cx| {
        let kit = TypeRef { name: cx.name("Kit"), file: cx.file_of("a.ts") };
        assert_eq!(cx.path_call_in_scope(cx.file_of("a.ts"), None, kit), Ok(true));
    });
}
