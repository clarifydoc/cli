//! What a call chooses by how well its arguments fit.

use super::*;
use crate::tests::{class, classes, param};
use link_api::{CallHooks, Hooks};

/// A type is its own key. `Fn` is a function, `any` says nothing, `List` is what a list in braces makes and `T&&` forwards `T`.
const LANGUAGE: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| match written {
            "Fn" => "->1".into(),
            _ => written.trim_end_matches("&&").into(),
        }),
        refuses_argument: Some(|kind, written, names| match written {
            "any" => None,
            "Fn" => Some(kind != "->1"),
            _ => Some(!(names.open)(written)),
        }),
        forwarded_parameter: Some(|written| written.strip_suffix("&&")),
        braced_list_type: Some(|written| written.starts_with("List")),
        value_supertypes: Some(|_| None),
        result_type_hint: Some(|chain| chain.ends_with(".getClub()").then_some("Club")),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

const HAS: &str =
    r#""has":{"overloadTypeKey":true,"refusesArgument":true,"forwardedParameter":true,"bracedListType":true,"valueSupertypes":true,"resultTypeHint":true}"#;

/// `Home` extends `Club`; an `Action` has one method to fill, and a `Table` is not built from a `Fan` that is only there for the call.
fn league() -> String {
    let fill = [function("run", [232, 232], "")];
    classes(&[
        class("Club", [201, 209], &[], ""),
        class("Home", [211, 219], &[], r#""extends":"Club""#),
        class("Board", [221, 229], &[], ""),
        class("Action", [231, 239], &fill, r#""kind":"interface""#),
        class("Table", [241, 249], &[], r#""refusesTemporaryOf":["Fan"]"#),
        class("Fan", [251, 259], &[], r#""extends":"LibraryFan""#),
    ])
}

fn chosen_by(facts: &str, holds: &str, symbol: &str) -> Vec<String> {
    let loaded = format!(r#""calls":{{{}}}"#, fields(&[HAS, facts]));
    chosen(Given { hooks: &LANGUAGE, ..stating(&loaded, &[(CLUB, holds)]) }, symbol)
}

/// What each call that passes the kinds chooses among functions on the lines 101, 102, … that take these types.
fn among(facts: &str, calls: &[&[&str]], of: &[&[&str]]) -> Vec<String> {
    let calls: Vec<String> = calls.iter().map(|kinds| passing(kinds)).collect();
    let of = (101..).zip(of).map(|(line, of)| takes("pass", line, of));
    let functions: Vec<String> = std::iter::once(play("pass", &calls, "")).chain(of).collect();
    chosen_by(facts, &fields(&[&super::functions(&functions), &league()]), "pass")
}

#[test]
fn an_argument_goes_to_the_parameter_that_it_fits_best() {
    let calls: [&[&str]; 6] = [&["Home"], &["Club"], &["Board"], &["int"], &["?"], &["null"]];
    assert_eq!(among("", &calls, &[&["Club"], &["Board"], &["int"]]), ["101", "101", "102", "103", "101|102|103", "101|102"]);
    assert_eq!(among("", &[&["Home"]], &[&["Club"], &["Home"]]), ["102"]);
    // One that no parameter takes ties all of them.
    assert_eq!(among("", &[&["string"]], &[&["Board"], &["int"]]), ["101|102"]);
}

#[test]
fn a_type_that_the_signature_leaves_open_says_nothing() {
    let caller = |more: &str| play("pass", &[passing(&["Club.Type"]), passing(&["Box<int>"]), passing(&["T"])], more);
    let open = |line, of: &str| takes_with("pass", line, &[of], r#""typeParameterNames":["T"]"#);
    let holds = |caller: String, of: &[String]| fields(&[&functions(&[&[caller], of].concat()), &league()]);
    let asked = |caller: String, of: &[String]| chosen_by("", &holds(caller, of), "pass");
    // The type of a class is passed as it is, but not the one of a type parameter that has its name.
    let of = [takes("pass", 101, &["Club.Type"]), takes("pass", 102, &["int"])];
    assert_eq!(asked(caller(""), &of)[0], "101");
    assert_eq!(asked(caller(r#""typeParameterNames":["Club"]"#), &of)[0], "101");
    // A class under other type arguments may be meant, and a bare one too.
    assert_eq!(asked(caller(""), &[takes("pass", 101, &["Box<string>"]), takes("pass", 102, &["Box"]), takes("pass", 103, &["int"])])[1], "101|102");
    // An open parameter is taken as it is written alone.
    assert_eq!(asked(caller(""), &[open(101, "T"), takes("pass", 102, &["Club"])]), ["101", "101", "101"]);
}

#[test]
fn a_closure_goes_to_what_the_language_says_that_it_fills() {
    let calls: [&[&str]; 2] = [&["->1"], &["->2"]];
    let of: [&[&str]; 4] = [&["Fn"], &["Action"], &["Club"], &["any"]];
    // Each stated refusal counts, and nothing is known of `any`.
    assert_eq!(among("", &calls, &of), ["101", "104"]);
    // An interface with one method to fill takes one, a class never.
    let declared = r#""closureFitsFunctionalTypes":true"#;
    assert_eq!(among(declared, &calls, &of[1..3]), ["101", "101"]);
    assert_eq!(among(declared, &[&["int"]], &of[1..3]), ["101|102"]);
    // Only a function takes one.
    let functions = r#""closureFitsFunctionalTypes":"functions""#;
    assert_eq!(among(functions, &calls, &of[..3]), ["101", "101|102|103 by 101"]);
}

#[test]
fn a_tie_of_a_closure_names_the_overloads_that_take_a_function() {
    let functions = r#""closureFitsFunctionalTypes":"functions""#;
    // A closure of a parameter that nothing is known of, behind a value that fits both.
    assert_eq!(among(functions, &[&["->1", "?"]], &[&["Fn", "int"], &["any", "string"]]), ["101|102 by 101"]);
    assert_eq!(among(functions, &[&["?", "?"]], &[&["Fn", "int"], &["any", "string"]]), ["101|102"]);
}

#[test]
fn a_temporary_goes_to_what_forwards_it_too() {
    let ranks = r#""conversionRanks":true"#;
    let forwards = |line, more: &str| function("pass", [line, line], &fields(&[&params(&[param("own", r#""typeAsWritten":"T&&""#)]), more]));
    let holds = |of: &[String]| {
        let calls = [passing(&["int"]), passing(&["@fee"])];
        fields(&[&functions(&[&[play("pass", &calls, &params(&[typed("fee", "int")]))], of].concat()), &league()])
    };
    let asked = |of: &[String]| chosen_by(ranks, &holds(of), "pass");
    // It is tied with one that converts the value, and out where one takes it as it is.
    assert_eq!(asked(&[takes("pass", 101, &["double"]), forwards(102, "")])[0], "101|102");
    assert_eq!(asked(&[takes("pass", 101, &["double"]), forwards(102, "")])[1], "101");
}

#[test]
fn a_class_that_a_temporary_does_not_build_is_out_of_reach_for_one() {
    let given = |mark: &str| fields(&[&passing(&["@own"]), &format!(r#""argValues":"{mark}""#)]);
    let calls = [given("m"), given("r"), given("-")];
    let caller = play("pass", &calls, &params(&[typed("own", "Fan")]));
    let holds = fields(&[&functions(&[caller, takes("pass", 101, &["Table"]), takes("pass", 102, &["any"])]), &league()]);
    assert_eq!(chosen_by(r#""conversionRanks":true,"convertingConstructors":true"#, &holds, "pass"), ["101|102", "102", "101|102"]);
}

#[test]
fn a_list_in_braces_makes_no_template_parameter() {
    let open = |line, of: &str| function("pass", [line, line], &params(&[param("own", &format!(r#""typeAsWritten":"{of}""#))]));
    let asked = |heads: &str| {
        let of = [play("pass", &[passing(&["{}"])], ""), open(101, "T"), open(102, "List<T>"), open(103, "Club")];
        chosen_by("", &fields(&[&functions(&of), heads, &league()]), "pass").remove(0)
    };
    assert_eq!(asked(r#""templateParameterNames":["T"]"#), "102|103");
    assert_eq!(asked(""), "101|102|103");
}

#[test]
fn a_member_of_a_class_template_takes_what_its_object_is_made_of() {
    let open = |line, of: &str| function("pass", [line, line], &params(&[param("own", &format!(r#""typeAsWritten":"{of}""#))]));
    let of_queue = [open(221, "const T&"), open(222, "int")];
    let shelf = class("Queue", [220, 229], &of_queue, r#""typeParameterNames":["T"]"#);
    let caller = |own: &str, kinds: &[&str]| {
        let calls: Vec<String> = kinds.iter().map(|kind| call("clubs.pass", 5, &passing(&[kind]))).collect();
        function("play", [1, 99], &fields(&[&params(&[typed("clubs", own)]), &list("calls", &calls)]))
    };
    let asked = |own: &str, kinds: &[&str]| {
        let known = [class("Club", [201, 209], &[], ""), class("Home", [211, 219], &[], r#""extends":"Club""#), shelf.clone()];
        chosen_by(r#""conversionRanks":true"#, &fields(&[&functions(&[caller(own, kinds)]), &classes(&known)]), "Queue.pass")
    };
    // It speaks for the overload and never against it.
    assert_eq!(asked("Queue<Club>", &["Club", "Home", "Board"]), ["221", "221", "221|222"]);
    assert_eq!(asked("Queue", &["Club"]), ["221|222"]);
    assert_eq!(asked("Queue<Club, int>", &["Club"]), ["221|222"]);
}

#[test]
fn an_argument_behind_the_fixed_ones_is_held_against_an_element() {
    let rest = |line, of: &str| function("pass", [line, line], &params(&[typed("own", "int"), param("more", &format!(r#""type":"{of}","variadic":true"#))]));
    let asked = |facts: &str, calls: &[&[&str]], of: &[String]| {
        let calls: Vec<String> = calls.iter().map(|kinds| passing(kinds)).collect();
        chosen_by(facts, &fields(&[&functions(&[&[play("pass", &calls, "")], of].concat()), &league()]), "pass")
    };
    let of = [rest(101, "Club"), rest(102, "Board")];
    assert_eq!(asked("", &[&["int", "Club"], &["int", "Board", "Board"], &["int"]], &of), ["101", "102", "101|102"]);
    // The language refuses a closure there.
    assert_eq!(asked("", &[&["int", "->1"], &["int", "->1", "->1"]], &[rest(101, "Club"), rest(102, "Fn")]), ["102", "102"]);
}

#[test]
fn a_member_whose_class_a_library_continues_may_mean_an_overload_of_that_one() {
    let of_fan = |of: &[&str]| -> Vec<String> { (252..).zip(of).map(|(line, of)| takes("pass", line, &[of])).collect() };
    let asked = |kinds: &[&str], of: &[&str]| {
        let calls: Vec<String> = kinds.iter().map(|kind| passing(&[kind])).collect();
        let known = [class("Club", [201, 209], &[], ""), class("Kit", [211, 219], &[], ""), class("Fan", [251, 259], &of_fan(of), r#""extends":"LibraryFan""#)];
        chosen_by("", &fields(&[&functions(&[play("pass", &calls, "")]), &classes(&known)]), "Fan.pass")
    };
    // An argument that nothing is known of confirms none, but one whose name tells its type does.
    let kinds = ["int", "Club", "?", ".cup.getClub()", ".cup.getKit()"];
    assert_eq!(asked(&kinds, &["Club", "Kit"]), ["none", "252", "252|253?", "252|253", "252|253?"]);
    assert_eq!(asked(&["string", "?", "int"], &["Club", "int"]), ["none", "252|253", "253"]);
}

#[test]
fn the_one_constructor_that_an_argument_of_a_class_misfits_leaves_the_link_on_the_class() {
    let asked = |kinds: &[&str], of: &str| {
        let calls: Vec<String> = kinds.iter().map(|kind| passing(&[kind])).collect();
        let own = [takes("constructor", 202, &[of]), takes_with("constructor", 203, &["int", "int"], "")];
        let known = [class("Club", [201, 209], &own, ""), class("Kit", [211, 219], &[], "")];
        let holds = fields(&[&functions(&[play("Club", &calls, "")]), &classes(&known)]);
        let loaded = format!(r#""calls":{{{HAS}}}"#);
        chosen_as(Given { hooks: &LANGUAGE, ..stating(&loaded, &[(CLUB, &holds)]) }, "Club.constructor", true)
    };
    assert_eq!(asked(&["Kit", "int", "?", "string", "null"], "int"), ["class 202", "202", "202", "202", "202"]);
    // A parameter of a class says nothing of another class, which may be below it.
    assert_eq!(asked(&["Kit"], "Kit"), ["202"]);
}
