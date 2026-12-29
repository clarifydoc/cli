//! What is asked of one overload or of one name beside the choice.

use super::super::bound_type::BoundType;
use super::*;
use crate::tests::{class, classes, imports, method, param, with_shared};
use crate::{Link, Links, ProjectGroups};
use link_api::{CallHooks, Hooks, ResultApplication};

/// A `Row` of the library takes a list, a `Unit` none, whatever the project calls so.
const LANGUAGE: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| written.trim_start_matches("league.").into()),
        result_application: &ResultApplication { never: Some(|written, of_project| written == "Unit" && !of_project(written)), takes: None },
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

const APPLIED: &str = r#""calls":{"resultApplication":{"members":["apply"]},"has":{"overloadTypeKey":true}}"#;

/// Whether a list may be handed to what each definition of `pass` gives.
fn applies(of: &[String], known: &[String]) -> Vec<Option<bool>> {
    let holds = fields(&[&functions(of), &classes(known)]);
    picking(Given { hooks: &LANGUAGE, ..stating(APPLIED, &[(CLUB, &holds)]) }, |picking| {
        let own = group_of(picking, "pass");
        let asked: Vec<_> = own.iter().map(|own| picking.result_applies(*own).unwrap()).collect();
        // It is known the second time.
        assert_eq!(own.iter().map(|own| picking.result_applies(*own).unwrap()).collect::<Vec<_>>(), asked);
        asked
    })
}

#[test]
fn a_result_takes_a_list_where_its_class_declares_the_member() {
    let known = [
        class("League::Shelf", [201, 209], &[method("apply", 202)], ""),
        class("Rack", [211, 219], &[], r#""extends":"Shelf""#),
        class("Bare", [221, 229], &[], ""),
        class("Far", [231, 239], &[], r#""extends":"LibraryFar""#),
    ];
    let of = |line, more: &str| function("pass", [line, line], more);
    let gives = |line, result: &str| of(line, &format!(r#""returnType":"{result}""#));
    let all: Vec<String> = (1..).zip(["Shelf", "Rack", "Bare", "Far", "Row", "Unit"]).map(|(line, result)| gives(line, result)).collect();
    assert_eq!(applies(&all, &known), [Some(true), Some(true), Some(false), None, None, Some(false)]);
    // Nothing is known of a result that nobody states, nor of one that an open type stands for as it is.
    let open = |line, result: &str| of(line, &format!(r#""returnType":"{result}","typeParameterNames":["F"]"#));
    assert_eq!(applies(&[of(1, ""), open(2, "F"), open(3, "league.F")], &known), [None, None, Some(false)]);
    // The type of a property is known by a name alone, which another class may bear.
    let property = |line, more: &str| of(line, &fields(&[r#""property":true"#, more]));
    let own = [
        property(1, r#""returnType":"Bare""#),
        property(2, r#""returnType":"Shelf""#),
        property(3, r#""returnType":"Unit""#),
        property(4, r#""returnType":"Shelf","heldClosure":true"#),
    ];
    assert_eq!(applies(&own, &known), [None, Some(true), Some(false), None]);
    // An extension of the project adds the member to a type of the library, and may do so to any property's.
    let added = [class("Row", [201, 209], &[method("apply", 202)], r#""extension":true"#)];
    assert_eq!(applies(&[gives(1, "Unit"), property(2, r#""returnType":"Unit""#)], &added), [Some(false), None]);
}

#[test]
fn a_getter_hands_a_list_on_that_its_result_may_take() {
    let of = |line, more: &str| function("pass", [line, line], more);
    let holds = functions(&[
        of(1, r#""getter":true"#),
        of(2, r#""getter":true,"returnType":"Unit""#),
        of(3, r#""returnType":"Row""#),
        fields(&[&takes_with("pass", 4, &["int"], r#""getter":true"#)]),
    ]);
    let asked = |loaded: &str| {
        picking(Given { hooks: &LANGUAGE, ..stating(loaded, &[(CLUB, &holds)]) }, |picking| {
            group_of(picking, "pass").iter().map(|own| [picking.hands_on(*own).unwrap(), picking.result_takes_list(*own).unwrap()]).collect::<Vec<_>>()
        })
    };
    assert_eq!(asked(APPLIED), [[true, true], [false, false], [false, true], [false, true]]);
    // Where the language hands no list on, no result takes one.
    assert_eq!(asked(r#""calls":{"has":{"overloadTypeKey":true}}"#), [[false, false]; 4]);
}

#[test]
fn a_property_takes_a_call_that_means_no_method_of_its_name() {
    let own = |more: &str| function("crest", [1, 9], &fields(&[r#""property":true,"returnType":"Crest""#, more]));
    let asked = |more: &str, known: &[String], call_of: &str, caller: &str| {
        let calls = list("calls", &[call("crest", 5, call_of)]);
        let functions_of = match caller {
            "" => vec![own(&fields(&[more, &calls]))],
            caller => vec![own(more), function(caller, [11, 19], &calls)],
        };
        let holds = fields(&[&functions(&[functions_of, vec![takes("crest", 21, &["int"])]].concat()), &classes(known)]);
        picking(Given { hooks: &LANGUAGE, ..stating(APPLIED, &[(CLUB, &holds)]) }, |picking| {
            let link = link_on(picking, 5, "crest");
            let site = picking.sites_of_link(link).unwrap()[0].clone();
            picking.property_takes_call(overload(picking, "crest", 1), &site).unwrap()
        })
    };
    let labelled = fields(&[&passing(&["int"]), r#""argLabels":["for"]"#]);
    // In its own body a call with labels means a method of the name.
    assert_eq!([asked("", &[], &labelled, ""), asked("", &[], &passing(&["int"]), ""), asked("", &[], &labelled, "play")], [false, true, true]);
    // The project may declare that the type takes one.
    assert!(asked("", &[class("Crest", [201, 209], &[method("apply", 202)], "")], &labelled, ""));
}

/// The declared type of `kit` for the call on line 5, with the file where it is a class of the project.
fn bound(own: &str, more: &str) -> Option<(String, bool)> {
    let calls = list("calls", &[call("pass", 5, &passing(&["@kit"]))]);
    let holds =
        fields(&[&functions(&[function("play", [1, 99], &fields(&[own, &calls])), takes("pass", 101, &["int"]), takes("pass", 102, &["string"])]), more]);
    let files = [(CLUB, holds.as_str())];
    let given = stating(r#""calls":{"has":{"overloadTypeKey":true}}"#, &files);
    with_shared(
        r#""externalModulePrefixes":["com."]"#,
        given,
        |_, _| (),
        |cx| {
            let mut links = Links::default();
            let picking = &Picking::new(cx, &mut links, &ProjectGroups::default(), false).unwrap();
            let link = link_on(picking, 5, "pass");
            let site = picking.sites_of_link(link).unwrap()[0].clone();
            let link = Link { source_symbol: picking.cx.name("play"), ..picking.link(link) };
            let found = picking.bound_type(&link, &site, picking.cx.name("kit")).unwrap();
            found.map(|BoundType { name, file }| (picking.cx.run.texts.get(name).to_owned(), file.is_some()))
        },
    )
}

#[test]
fn a_variable_has_the_one_type_that_it_is_bound_to() {
    let of = |of: &str| params(&[typed("kit", of)]);
    let locals = |of: &[&str]| list("localTypes", &of.iter().map(|of| typed("kit", of)).collect::<Vec<_>>());
    let kit = class("Kit", [201, 209], &[], "");
    let known = classes(std::slice::from_ref(&kit));
    assert_eq!(bound(&of("Kit"), &known), Some(("Kit".to_owned(), true)));
    assert_eq!(bound(&locals(&["Kit", "Kit"]), &known), Some(("Kit".to_owned(), true)));
    // Bound to two types, to none, to one that nobody declares or to anything.
    let none = [bound(&locals(&["Kit", "Crest"]), &known), bound("", &known), bound(&of("Crest"), &known), bound(&of("any"), &known)];
    assert_eq!(none, [None, None, None, None]);
    // Another class of the name with a supertype of its own may be meant. The last one is read, and one that says no more is the same.
    assert_eq!(bound(&of("Kit"), &classes(&[class("Kit", [211, 219], &[], r#""extends":"Crest""#), kit.clone()])), None);
    assert_eq!(bound(&of("Kit"), &classes(&[kit, class("Kit", [211, 219], &[], "")])), Some(("Kit".to_owned(), true)));
}

#[test]
fn a_type_that_the_file_imports_from_outside_is_no_class_of_the_project() {
    let import = |source: &str| imports(&[crate::tests::import(source, r#""specifiers":["Kit"]"#)]);
    let of = |of: &str| params(&[typed("kit", of)]);
    let outside = Some(("Kit".to_owned(), false));
    assert_eq!(bound(&of("Kit"), &import("com.cars.Kit")), outside);
    assert_eq!(bound(&of("Kit<int>?"), &import("com.cars.Kit")), outside);
    assert_eq!(bound(&of("cars.Kit"), &import("com.cars.Kit")), None);
    // What stands under a package of the project may be what a class of it holds.
    let own = fields(&[&import("com.league.Club.Kit"), r#""packageName":"com.league""#]);
    assert_eq!(bound(&of("Kit"), &own), None);
    let alias = fields(&[&import("com.cars.Kit"), r#""typeAliases":[{"name":"Kit","type":"Crest","line":2}]"#]);
    assert_eq!(bound(&of("Kit"), &alias), None);
}

#[test]
fn an_overload_that_converts_what_it_hands_on_is_none_of_those_meant() {
    let asked = |facts: &str, kind: &str, lines: &[u32], other: &str| {
        let loaded = format!(r#""calls":{{{}}}"#, fields(&[r#""has":{"overloadTypeKey":true}"#, facts]));
        let own = fields(&[&params(&[typed("club", "Club")]), &list("calls", &[call("pass", 5, &passing(&[kind]))])]);
        let holds = functions(&[function("pass", [1, 9], &own), takes("pass", 21, &[other])]);
        picking(stating(&loaded, &[(CLUB, &holds)]), |picking| {
            let link = link_on(picking, 5, "pass");
            let lines: Vec<Line> = lines.iter().copied().map(Line::of).collect();
            picking.converting_holder(link, &lines, &group_of(picking, "pass")).unwrap().map(Line::spelled)
        })
    };
    assert_eq!(asked("", ".club.name", &[1, 21], "string"), Some(1));
    // It has to be one of the lines, and to hand its own parameter on.
    assert_eq!(asked("", ".club.name", &[21, 31], "string"), None);
    assert_eq!(asked("", ".clubs.name", &[1, 21], "string"), None);
    assert_eq!(asked("", "@club", &[1, 21], "string"), None);
    // The other one takes anything.
    assert_eq!(asked("", ".club.name", &[1, 21], "object"), None);
    // The language names the members that convert. A call converts too.
    let named = r#""convertingMembers":["text"]"#;
    assert_eq!([".club.name", ".club.text", ".club.name()"].map(|kind| asked(named, kind, &[1, 21], "string")), [None, Some(1), Some(1)]);
}

#[test]
fn an_argument_confirms_an_overload_by_the_class_of_its_parameter() {
    let known = classes(&[
        class("Club", [201, 209], &[], ""),
        class("Home", [211, 219], &[], r#""extends":"Club""#),
        class("Far", [221, 229], &[], r#""extends":"Away""#),
    ]);
    let holds = fields(&[&functions(&[takes("pass", 1, &["Club", "int"]), takes("pass", 2, &["int", "int"])]), &known]);
    let asked = |kinds: &[&str]| {
        picking(stating(r#""calls":{"has":{"overloadTypeKey":true}}"#, &[(CLUB, &holds)]), |picking| {
            let kinds = names(picking, kinds);
            let one = overload(picking, "pass", 1);
            let said =
                [picking.confirmed_by(one, &kinds).unwrap(), picking.misfit_by(one, &kinds).unwrap(), picking.unconfirmed_by(one, &kinds, None).unwrap()];
            let two = overload(picking, "pass", 2);
            assert!(!picking.confirmed_by(two, &kinds).unwrap() && !picking.unconfirmed_by(two, &kinds, None).unwrap());
            said
        })
    };
    assert_eq!(asked(&["Home", "int"]), [true, false, false]);
    assert_eq!(asked(&["Home", "string"]), [false, true, false]);
    assert_eq!(asked(&["?", "int"]), [false, false, true]);
    assert_eq!(asked(&["Far", "int"]), [false, false, true]);
    // `null` fits a class and tells none.
    assert_eq!(asked(&["int", "int"]), [false, true, false]);
}

#[test]
fn a_function_is_passed_for_a_value() {
    let more = param("rest", r#""type":"int","variadic":true"#);
    let holds = functions(&[takes("pass", 1, &["int"]), takes("pass", 2, &["Club"]), function("pass", [3, 3], &params(&[more]))]);
    picking(stating(r#""calls":{"has":{"overloadTypeKey":true}}"#, &[(CLUB, &holds)]), |picking| {
        let asked = |kind: &str| [1, 2, 3].map(|line| picking.function_for_value(overload(picking, "pass", line), &names(picking, &[kind])).unwrap());
        assert_eq!([asked("->1"), asked("string")], [[true, false, false], [false; 3]]);
    });
}
