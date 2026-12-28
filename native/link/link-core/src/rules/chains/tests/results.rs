//! What a function gives.

use super::*;
use crate::calls::Receiver;
use crate::{SymbolDef, TypeRef};

/// What `make` of this file gives to a caller in `Club`, which has a `Kit` too.
fn returned(stated: &str, more: &str, make: &str, awaited: bool) -> Res<String> {
    let rows = [holds("Club", [1, 4], &[]), holds("Kit", [5, 8], &[])];
    let file = fields(&[&classes(&rows), more, &functions(&[function("make", [20, 29], make)])]);
    with_run(Given::of(&Hooks::NONE, stated, &[("a.ts", &file)]), |cx| {
        let file = cx.file_of("a.ts");
        let def: Option<SymbolDef> = cx.symbol_in(file, cx.name("make"))?.copied();
        let receiver = Receiver { type_name: cx.name("Club"), type_file: Some(file), consumer: Text::EMPTY, class_side: false };
        Ok(told(cx, cx.result_point(file, def, receiver, awaited)?))
    })
}

#[test]
fn a_function_gives_the_class_that_it_declares() {
    let of = |written: &str, awaited: bool| returned(r#""asyncResultTypes":["Task"]"#, "", &format!(r#""returnType":"{written}""#), awaited);
    assert_eq!([of("Kit", false), of("Fans", false)], [ok("a.ts Kit"), ok("none")]);
    for own in ["self", "static", "$this", "this", "Self"] {
        assert_eq!(of(own, false), ok("a.ts Club"), "{own} is what the function is called on");
    }
    assert_eq!([of("Task<Kit>", true), of("Kit", true)], [ok("a.ts Kit"), ok("a.ts Kit")]);
}

#[test]
fn a_generator_binds_what_a_class_of_the_project_holds() {
    let bag = classes(&[holds("Bag", [31, 34], &[])]);
    let of = |stated: &str, written: &str| {
        let make = function("make", [20, 29], &format!(r#""returnType":"{written}""#));
        let file = fields(&[&classes(&[holds("Kit", [5, 8], &[])]), &functions(&[make])]);
        let files = [("a.ts", file.as_str()), ("b.ts", bag.as_str())];
        let given = Given { loaded: stated, ..Given::of(&Hooks::NONE, r#""asyncResultTypes":["Task"]"#, &files) };
        with_run(given, |cx| {
            let file = cx.file_of("a.ts");
            let def = cx.symbol_in(file, cx.name("make")).unwrap().copied();
            told(cx, cx.result_point(file, def, Receiver::none(Text::EMPTY), true).unwrap())
        })
    };
    let binds = r#""calls":{"generatorBindsElement":true}"#;
    assert_eq!([of(binds, "Bag[Kit]"), of(binds, "Task[Kit]"), of(binds, "Bag[Bag[Kit]]")], ["a.ts Kit", "a.ts Kit", "b.ts Bag"]);
    assert_eq!([of(binds, "Bag[Kit, Bag]"), of(binds, "Box[Kit]"), of(binds, "Bag[]")], ["none"; 3], "several, a class of a library, nothing");
    assert_eq!(of("", "Bag[Kit]"), "b.ts Bag");
}

#[test]
fn the_returns_say_what_an_undeclared_function_gives() {
    let kit = |more: &str| fields(&[&locals(&[typed("kit", "Kit"), typed("club", "Club"), given("again", "make()", "")]), more]);
    let of =
        |returned_from: &str, more: &str, awaited: bool| returned("", "", &kit(&fields(&[&format!(r#""returnedFrom":[{returned_from}]"#), more])), awaited);
    assert_eq!([of(r#""kit""#, "", false), of(r#""new Kit()""#, "", false), of(r#""this""#, "", false)], [ok("a.ts Kit"), ok("a.ts Kit"), ok("a.ts Club")]);
    assert_eq!(
        [of(r#""kit","new Kit()""#, "", false), of(r#""kit","club""#, "", false), of(r#""kit","fans""#, "", false)],
        [ok("a.ts Kit"), ok("none"), ok("none")]
    );
    assert_eq!([of(r#""kit""#, r#""isAsync":true"#, false), of(r#""kit""#, r#""isAsync":true"#, true)], [ok("none"), ok("a.ts Kit")]);
    assert_eq!([of("", "", false), of(r#""kit""#, r#""returnType":"Fans""#, false)], [ok("none"), ok("none")], "a declared type comes first");
}

#[test]
fn a_member_of_a_returned_object_is_what_it_is_given() {
    let of = |more: &str, key: &str| {
        let make = function("make", [20, 29], &fields(&[&locals(&[typed("kit", "Kit")]), more]));
        let file = fields(&[&classes(&[holds("Kit", [5, 8], &[])]), &functions(&[make])]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
            let file = cx.file_of("a.ts");
            let def = cx.symbol_in(file, cx.name("make"))?.copied();
            Ok(told(cx, cx.returned_member_point(file, def, cx.name(key), Text::EMPTY)?))
        })
    };
    let member = |kind: &str, more: &str| list("returnedMembers", &[format!(r#"{{"key":"home","kind":"{kind}"{more}}}"#)]);
    assert_eq!([of(&member("value", r#","local":"kit""#), "home"), of(&member("outer", r#","from":"new Kit()""#), "home")], [ok("a.ts Kit"), ok("a.ts Kit")]);
    assert_eq!([of(&member("function", r#","local":"kit""#), "home"), of(&member("value", ""), "home")], [ok("none"), ok("none")]);
    assert_eq!([of(&member("value", r#","local":"kit""#), "away"), of("", "home")], [ok("none"), ok("none")]);
    let spread = fields(&[&member("value", r#","local":"kit""#), r#""returnedSpreads":["fans"]"#]);
    assert_eq!(of(&spread, "home"), ok("none"), "an object that takes in another one");
}

#[test]
fn a_function_can_give_back_its_argument() {
    let of = |more: &str, argument: &str| {
        let keep = function("keep", [30, 31], &fields(&[r#""typeParameterNames":["T"],"params":[{"name":"kit","type":"T"}]"#, more]));
        let play = function("play", [20, 29], &fields(&[&locals(&[typed("home", "Kit")]), &calls("keep", 21, "")]));
        let file = fields(&[&classes(&[holds("Kit", [5, 8], &[])]), &functions(&[play, keep])]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
            let head = Segment { call: true, args: Some(cx.name(argument)), ..Segment::named(cx.name("keep")) };
            Ok(told(cx, cx.pass_through_result(place(cx, "a.ts", "play"), head, 0)?))
        })
    };
    let returns = r#""returnType":"T""#;
    assert_eq!([of(returns, "home"), of(returns, " home , 2"), of(returns, "home.away")], [ok("a.ts Kit"), ok("a.ts Kit"), ok("none")]);
}

#[test]
fn an_imported_function_can_give_back_an_element_of_its_argument() {
    static BAGS: Hooks =
        Hooks { collection_element_of: Some(|written, _| Some(written.strip_prefix("Bag<")?.strip_suffix('>')?.into())), ..crate::tests::PATH_HOOKS };
    let of = |argument: &str| {
        let first = function("first", [30, 31], r#""typeParameterNames":["T"],"params":[{"name":"kits","type":"Bag<T>"}],"returnType":"T""#);
        let own = fields(&[&locals(&[typed("home", "Bag<Kit>"), typed("away", "Kit")]), &calls("first", 11, r#""kind":"cross-file","target":"b.ts""#)]);
        let club = class("Club", [10, 19], &[function("play", [11, 12], &own)], &list("properties", &[typed("spare", "Bag<Kit>")]));
        let from = crate::tests::imports(&[crate::tests::import("b.ts", r#""specifiers":["first"]"#)]);
        let files = [("a.ts", fields(&[&from, &classes(&[holds("Kit", [5, 8], &[]), club])])), ("b.ts", functions(&[first]))];
        with_run(Given::of(&BAGS, r#""has":{"importedFile":true,"collectionElementOf":true}"#, &crate::tests::borrowed(&files)), |cx| {
            let head = Segment { call: true, args: Some(cx.name(argument)), ..Segment::named(cx.name("first")) };
            Ok(told(cx, cx.pass_through_result(place(cx, "a.ts", "Club.play"), head, 0)?))
        })
    };
    assert_eq!([of("home"), of(" this.spare , 2"), of("spare")], [ok("a.ts Kit"), ok("a.ts Kit"), ok("a.ts Kit")]);
    assert_eq!([of("away"), of("fans"), of("home.kit"), of("")], [ok("none"), ok("none"), ok("none"), ok("none")]);
}

#[test]
fn a_new_value_is_of_the_class_that_is_written() {
    let file = classes(&[holds("Kit", [5, 8], &[]), holds("kit", [9, 10], &[])]);
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
        let of = |written: &str, bare: bool| told(cx, cx.instance_point(cx.name(written), cx.file_of("a.ts"), Text::EMPTY, bare).unwrap());
        assert_eq!([of("Kit", false), of("Kit", true), of("kit", false)], ["a.ts Kit", "a.ts Kit", "a.ts kit"]);
        assert_eq!([of("kit", true), of("Fans", false), of("Fans", true)], ["none", "none", "none"], "a call without `new` has a capital letter");
    });
}

#[test]
fn a_nested_class_is_a_member_of_its_owner() {
    let nested = r#""nestedClassesAreMembers":{"ownHeads":["self"]}"#;
    let file = classes(&[holds("Club", [1, 9], &[]), class("Kit", [2, 4], &[], "")]);
    with_run(Given::of(&Hooks::NONE, nested, &[("a.ts", &file)]), |cx| {
        let club = TypeRef { name: cx.name("Club"), file: cx.file_of("a.ts") };
        let of = |name: &str| told(cx, cx.nested_class_read(club, cx.name(name), Text::EMPTY).unwrap());
        assert_eq!([of("Kit"), of("Fans")], ["a.ts Kit", "none"]);
    });
}
