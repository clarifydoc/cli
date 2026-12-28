//! What a bare name means in a class: its member, one of a class around it, or a function of the file.

use super::*;
use crate::tests::{param, typed};
use link_api::{CallHooks, Hooks};

const HIDES: &str = r#""bareMembersHideFunctions":true"#;
const LEAVES_OUT: &str = r#""bareCallsHideReceivers":true"#;
const WHOLE: &str = r#""frontEnd":{"parser":"tree-sitter","grammar":"cpp"}"#;
const ONE: &str = r#""argCount":1"#;

/// What the step says of the call on line 3 by `caller` in the first file: the link, or the definition that goes on.
fn step(given: Given, caller: &str) -> String {
    with_run(given, |cx| {
        let site = cx.site(cx.run.path(cx.run.files()[0].file_path), caller, 3);
        let ControlFlow::Continue(asked) = cx.asked(site).unwrap() else { panic!("the form of the name says it") };
        let nothing = Found {
            file: site.file,
            def: cx.symbol_in(site.file, site.name).unwrap().copied(),
            strategy: SymbolLinkStrategy::Direct,
            exported: None,
            renamed_there: false,
            owner_class: None,
            other_refused: false,
            bound_name: None,
            bound_default: false,
            lacked: None,
        };
        match cx.member_of_the_callers_class(site, &asked, nothing).unwrap() {
            ControlFlow::Continue(Found { def: None, other_refused, .. }) => format!("nothing{}", if other_refused { ", refused" } else { "" }),
            ControlFlow::Continue(Found { def: Some(def), .. }) => format!("goes on with {}:{}", cx.run.texts.get(def.name), def.line),
            ControlFlow::Break(None) => "no link".to_owned(),
            ControlFlow::Break(Some(link)) => {
                let (name, path) = (cx.run.texts.get(link.target_symbol), cx.run.path(link.target_file));
                format!("{path} {name}:{} {:?} {:?}", link.target_line, link.strategy, link.confidence.unwrap())
            }
        }
    })
}

/// `play` on the lines 2 to 4, which calls `store` on line 3.
fn play(more: &str) -> String {
    function("play", [2, 4], &calls("store", 3, more))
}

fn store(line: u32, more: &str) -> String {
    function("store", [line, line], more)
}

fn cpp(stated: &str, holds: &str) -> String {
    step(Given { language: "cpp", stated, files: &[("a.cpp", &fields(&[WHOLE, holds]))], ..Given::default() }, "Garage.play")
}

#[test]
fn a_member_hides_the_function_of_its_name() {
    let of = |stated: &str, call: &str, members: &[String]| {
        let garage = class("Garage", [1, 9], &[&[play(call)], members].concat(), "");
        cpp(stated, &holding(&[&store(30, "")], &[&garage], ""))
    };
    let (own, function) = ([store(6, "")], "goes on with store:30");
    assert_eq!(of(HIDES, "", &own), "goes on with Garage.store:6");
    assert_eq!(of("", "", &own), function, "another language finds the function first");
    assert_eq!(of(HIDES, "", &[]), function);
    let outside = [r#""globalScope":true"#, r#""namespaceQualified":"league""#, r#""receiverCut":true"#];
    assert_eq!(outside.map(|call| of(HIDES, call, &own)), [function; 3]);
}

#[test]
fn a_name_that_the_body_imports_is_not_hidden() {
    let of = |line: u32| {
        let import = format!(r#""imports":[{{"source":"kit","specifiers":["store"],"line":{line}}}]"#);
        cpp(HIDES, &holding(&[&store(30, "")], &[&class("Garage", [1, 9], &[play(""), store(6, "")], "")], &import))
    };
    assert_eq!([of(2), of(1)], ["goes on with store:30", "goes on with Garage.store:6"]);
}

#[test]
fn a_member_of_a_base_hides_it_too() {
    let of = |own: &[String], call: &str| {
        let garage = class("Garage", [1, 9], &[&[play(call)], own].concat(), r#""extends":"Shed""#);
        let shed = class("Shed", [11, 19], &[store(12, &list("params", &[param("crate", "")]))], "");
        cpp(HIDES, &holding(&[&store(30, "")], &[&garage, &shed], ""))
    };
    assert_eq!(of(&[], ""), "a.cpp Shed.store:12 Inheritance Inferred");
    let two = store(6, &list("params", &[param("crate", ""), param("place", "")]));
    assert_eq!(of(std::slice::from_ref(&two), ONE), "a.cpp Shed.store:12 Inheritance Inferred", "its own takes two");
    assert_eq!(of(&[two], ""), "goes on with Garage.store:6");
}

#[test]
fn a_member_of_a_class_around_that_takes_no_object_hides_it() {
    let any = r#""objectBinding":"any""#;
    let of = |outer: &[String], more: &str| {
        let rows = [class("Yard", [1, 20], outer, more), class("Yard::Garage", [2, 9], &[play("")], ""), class("Shed", [21, 29], &[store(22, any)], "")];
        let rows: Vec<&str> = rows.iter().map(String::as_str).collect();
        let file = fields(&[WHOLE, &holding(&[&store(30, "")], &rows, "")]);
        step(Given { language: "cpp", stated: HIDES, files: &[("a.cpp", &file)], ..Given::default() }, "Yard::Garage.play")
    };
    assert_eq!(of(&[store(12, any)], ""), "a.cpp Yard.store:12 Direct Inferred");
    assert_eq!(of(&[], r#""extends":"Shed""#), "a.cpp Shed.store:22 Inheritance Inferred");
    assert_eq!(of(&[store(12, "")], ""), "goes on with store:30", "it needs an object");
}

#[test]
fn a_template_written_out_for_the_call_is_what_runs() {
    const HOOKS: Hooks = Hooks { calls: &CallHooks { overload_type_key: Some(|written| written.into()), ..CallHooks::NONE }, ..Hooks::NONE };
    let of = |call: &str, on: &str| {
        let garage = class("Garage", [1, 9], &[play(call), store(6, r#""templated":true"#)], "");
        let stated = format!(r#""specializedOn":["{on}"],"specializedIn":"Garage""#);
        let out = store(30, &fields(&[&stated, &list("params", &[typed("place", on)])]));
        let given = Given {
            language: "cpp",
            hooks: &HOOKS,
            stated: HIDES,
            loaded: r#""calls":{"explicitSpecializations":true,"has":{"overloadTypeKey":true}}"#,
            files: &[("a.cpp", &holding(&[&out], &[&garage], ""))],
            ..Given::default()
        };
        step(given, "Garage.play")
    };
    assert_eq!(of(r#""argKinds":["int"]"#, "int"), "goes on with store:30");
    assert_eq!(of(r#""argKinds":["string"]"#, "int"), "goes on with Garage.store:6");
    assert_eq!(of(r#""argKinds":["?"]"#, "int"), "a.cpp Garage.store:6 Direct Inferred", "nothing says which of the two");
    assert_eq!(of(r#""argKinds":["?"],"conditionArgs":[0]"#, "boolean"), "a.cpp store:30 Direct Inferred");
}

#[test]
fn a_member_of_another_class_may_be_called_on_a_receiver_that_was_left_out() {
    let of = |stated: &str, call: &str, more: &str| {
        let van = class("Van", [21, 29], &[store(22, &list("params", &[param("crate", "")]))], "");
        cpp(stated, &holding(&[], &[&class("Garage", [1, 9], &[play(call)], more), &van], ""))
    };
    assert_eq!(of(LEAVES_OUT, "", ""), "a.cpp Van.store:22 Direct Inferred");
    assert_eq!(of(LEAVES_OUT, ONE, ""), "nothing, refused");
    assert_eq!(of("", "", ""), "nothing");
    let field = r#""properties":[{"name":"store","type":"Shelf","visibility":null,"isStatic":false,"isReadonly":false}]"#;
    assert_eq!(of(LEAVES_OUT, ONE, field), "no link", "it means what the field holds");
    assert_eq!(of("", ONE, field), "nothing");
}

#[test]
fn of_two_classes_of_one_name_the_one_around_the_call_answers() {
    let of = |stated: &str, call: &str, own: &[String]| {
        let first = class("Garage", [1, 9], &[&[play(call)], own].concat(), "");
        let second = class("Garage", [11, 19], &[store(12, "")], "");
        cpp(stated, &holding(&[], &[&first, &second], ""))
    };
    assert_eq!(of("", "", &[store(6, "")]), "goes on with Garage.store:6");
    assert_eq!(of("", "", &[]), "nothing");
    assert_eq!(of(LEAVES_OUT, "", &[]), "a.cpp Garage.store:12 Direct Inferred");
}

#[test]
fn a_name_that_several_classes_have_is_beside_the_link_unless_none_is_meant() {
    let of = |stated: &str, call: &str, more: &str| {
        let load = store(22, &list("params", &[param("crate", "")]));
        let rows = [
            class("Garage", [1, 9], &[play(call)], more),
            class("Van", [21, 24], std::slice::from_ref(&load), ""),
            class("Lorry", [25, 29], &[store(26, "")], ""),
        ];
        let rows: Vec<&str> = rows.iter().map(String::as_str).collect();
        cpp(stated, &holding(&[], &rows, ""))
    };
    assert_eq!([of("", ONE, ""), of(LEAVES_OUT, "", "")], ["no link", "no link"]);
    assert_eq!(of(LEAVES_OUT, ONE, ""), "nothing, refused", "the headers may declare it");
    let field = r#""properties":[{"name":"store","type":"Shelf","visibility":null,"isStatic":false,"isReadonly":false}]"#;
    assert_eq!(of(LEAVES_OUT, ONE, field), "no link");
}

#[test]
fn a_member_of_a_class_that_the_caller_cannot_be_is_not_its_own() {
    let of = |stated: &str, garage: &str| {
        let run = function("run", [2, 4], &calls("self.park", 3, ""));
        let club = class("Club", [1, 9], &[run], garage);
        let file = holding(&[], &[&club, &class("Garage", [11, 19], &[function("park", [12, 13], "")], "")], "");
        answer(stated, &file, "Club.run", 3)
    };
    assert_eq!(of("", ""), found("Garage.park", 12), "the bases may not all be known");
    assert_eq!(of(r#""basesStatedOnClass":true"#, ""), Ok(None));
    assert_eq!(of(r#""basesStatedOnClass":true"#, r#""extends":"Garage""#), found("Garage.park", 12));
}
