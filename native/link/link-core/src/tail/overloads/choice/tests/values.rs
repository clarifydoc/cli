//! What a call chooses by its arguments as values: pointers, what a parameter binds, and what is boxed.

use super::*;
use crate::tests::{class, classes, param};
use link_api::{AliasHolds, AliasedValue, CallHooks, Hooks, ParameterBinding, ValueForm};
use model::ValueBinding;
use std::borrow::Cow;

/// A `*` behind a type makes a pointer and a `&` a reference, one that is only read behind `const `. `T&&` forwards `T`. An
/// alias of the form `held Kit` says what it holds.
const LANGUAGE: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| written.trim_start_matches("const ").trim_end_matches(['*', '&']).into()),
        pointee_const: Some(|written| written.ends_with('*').then(|| written.starts_with("const "))),
        parameter_binding: Some(|written| {
            let (referent, binding) = match (written.strip_suffix("&&"), written.strip_suffix('&')) {
                (Some(own), _) => (own, ValueBinding::Temporary),
                (_, Some(own)) if own.starts_with("const ") => (&own["const ".len()..], ValueBinding::Readonly),
                (_, Some(own)) => (own, ValueBinding::Named),
                _ => return None,
            };
            Some(ParameterBinding { binding, referent: Cow::Borrowed(referent) })
        }),
        forwarded_parameter: Some(|written| written.strip_suffix("&&").filter(|own| *own == "T")),
        aliased_value: Some(|written| {
            let held = match written.as_bytes().last()? {
                b'*' => AliasHolds::Pointer,
                b'&' => AliasHolds::Reference,
                _ => AliasHolds::Value,
            };
            Some(AliasedValue { held, readonly: written.starts_with("const ") })
        }),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

const HAS: &str = r#""has":{"overloadTypeKey":true,"pointeeConst":true,"parameterBinding":true,"forwardedParameter":true,"aliasedValue":true}"#;

/// `Home` extends `Club`. The class `Garage` has a pointer to one and a plain one, and calls `pass` from its method `play`.
fn league(garage: &[String]) -> String {
    let own = [param("own", r#""type":"Club","pointer":true"#), typed("plain", "Club")];
    classes(&[
        class("Club", [201, 209], &[], ""),
        class("Home", [211, 219], &[], r#""extends":"Club""#),
        class("Fan", [301, 309], &[], r#""extends":"LibraryFan""#),
        class("Garage", [221, 299], garage, &list("properties", &own)),
    ])
}

/// A parameter as it is written, with the type under its pointer or its reference.
fn written(name: &str, of: &str) -> String {
    let plain = of.trim_start_matches("const ").trim_end_matches(['*', '&']);
    let typed = if plain == "T" { String::new() } else { format!(r#""type":"{plain}""#) };
    param(name, &fields(&[&typed, &format!(r#""typeAsWritten":"{of}""#)]))
}

/// The definition `pass` on the line, whose parameters are written so.
fn open(line: u32, of: &[&str], more: &str) -> String {
    let own: Vec<String> = of.iter().map(|of| written("to", of)).collect();
    function("pass", [line, line], &fields(&[&params(&own), more]))
}

fn chosen_by(facts: &str, holds: &str, symbol: &str) -> Vec<String> {
    let loaded = format!(r#""calls":{{{}}}"#, fields(&[HAS, facts]));
    chosen(Given { hooks: &LANGUAGE, ..stating(&loaded, &[(CLUB, holds)]) }, symbol)
}

/// What a call of each kind chooses among functions that take these types, on the lines 101, 102, ….
fn among(calls: &[String], of: &[&str], more: &str) -> Vec<String> {
    let of = (101..).zip(of).map(|(line, of)| open(line, &[of], ""));
    let own = params(&[typed("car", "Club"), typed("fee", "int"), typed("held", "Held"), typed("shut", "Shut"), typed("away", "Home")]);
    let functions: Vec<String> = std::iter::once(play("pass", calls, &own)).chain(of).collect();
    chosen_by("", &fields(&[&super::functions(&functions), more, &league(&[])]), "pass")
}

fn with(kind: &str, more: &str) -> String {
    fields(&[&passing(&[kind]), more])
}

#[test]
fn a_pointer_goes_to_what_takes_one() {
    let point = |mark: &str| with("@car", &format!(r#""argPointee":"{mark}""#));
    let calls = [with("@car", ""), point("-"), point("m"), point("c"), point("p")];
    // The key of a class drops the star, so without the mark both fit alike.
    assert_eq!(among(&calls, &["Club", "Club*"], ""), ["101|102", "101|102", "102", "102", "102"]);
    // A parameter of any type may take it too, one of another class not.
    assert_eq!(among(&calls[2..3], &["Club", "T*"], ""), ["102"]);
    assert_eq!(among(&calls[2..3], &["Club", "Garage*"], ""), ["101"]);
    // What is only read goes to a pointer that only reads.
    assert_eq!(among(&calls, &["Club*", "const Club*"], ""), ["101|102", "101|102", "101", "102", "101|102"]);
    assert_eq!(among(&calls[2..4], &["Club*", "T*"], ""), ["101", "102"]);
}

#[test]
fn a_field_that_is_a_pointer_is_passed_as_one() {
    let asked = |own: &str, kind: &str, more: &str| {
        let calls = list("calls", &[call("pass", 5, &with(kind, more))]);
        let method = function("play", [230, 239], &fields(&[own, &calls]));
        let holds = fields(&[&functions(&[open(101, &["Club"], ""), open(102, &["Club*"], "")]), &league(&[method])]);
        let loaded = format!(r#""calls":{{{HAS}}}"#);
        picking(Given { hooks: &LANGUAGE, ..stating(&loaded, &[(CLUB, &holds)]) }, |picking| {
            let link = link_on(picking, 5, "pass");
            shown(&picking.choose(&group_of(picking, "pass"), link, false).unwrap())
        })
    };
    assert_eq!(asked("", "@own", ""), "102");
    assert_eq!(asked("", "@plain", ""), "101|102");
    // A parameter of the name hides it, and so does a variable that the call sees bound anew.
    assert_eq!(asked(&params(&[typed("own", "Club")]), "@own", ""), "101|102");
    assert_eq!(asked("", "@own", r#""reboundArgs":[0]"#), "101|102");
}

#[test]
fn an_argument_goes_to_the_parameter_that_binds_it_best() {
    let value = |kind: &str, mark: &str| with(kind, &format!(r#""argValues":"{mark}""#));
    let calls = ["m", "c", "r", "l", "-"].map(|mark| value("@car", mark));
    assert_eq!(among(&calls, &["Club&", "const Club&"], ""), ["101", "102", "102", "101|102", "101|102"]);
    assert_eq!(among(&calls, &["const Club&", "Club&&"], ""), ["101", "101", "102", "101", "101|102"]);
    // Where every one is refused nothing is.
    assert_eq!(among(&calls[2..3], &["Club&", "Club&"], ""), ["101|102"]);
    // A `Home` is a `Club`. A number that is converted is a temporary, and of a class that is converted nothing is known.
    assert_eq!(among(&[value("@away", "c")], &["Club&", "const Club&"], ""), ["102"]);
    assert_eq!(among(&[value("@fee", "m")], &["double&", "const double&"], ""), ["102"]);
    // What forwards its argument takes any, so it says nothing.
    assert_eq!(among(&calls[..1], &["T&&", "Club&"], ""), ["102"]);
}

#[test]
fn an_alias_says_what_its_value_is() {
    let aliases = r#""typeAliases":[{"name":"Held","type":"const Club","line":1},{"name":"Shut","type":"const Club*","line":2}]"#;
    let value = |kind: &str| with(kind, r#""argValues":"m""#);
    assert_eq!(among(&[value("@held")], &["Club&", "const Club&"], aliases), ["102"]);
    assert_eq!(among(&[value("@held")], &["Held&", "const Held&"], ""), ["101"]);
}

#[test]
fn a_member_goes_by_what_its_object_is() {
    let method = |line, binding: &str| takes_with("pass", line, &["int"], &format!(r#""objectBinding":"{binding}""#));
    let of_club = [method(202, "changeable"), method(203, "readonly")];
    let asked = |mark: &str, of: &[String]| {
        let calls = list("calls", &[call("car.pass", 5, &with("int", &format!(r#""objectValue":"{mark}""#)))]);
        let holds = fields(&[
            &functions(&[function("play", [1, 99], &fields(&[&params(&[typed("car", "Club")]), &calls]))]),
            &classes(&[class("Club", [201, 209], of, "")]),
        ]);
        chosen_by("", &holds, "Club.pass").remove(0)
    };
    assert_eq!(["m", "c", "l", ""].map(|mark| asked(mark, &of_club)), ["202", "203", "202|203", "202|203"]);
    // A member of the class itself has no object, and the next ones differ in more than what they bind.
    let on_class = [method(202, "any"), method(203, "readonly")];
    assert_eq!(asked("m", &on_class), "202|203");
}

#[test]
fn a_value_of_the_class_is_copied_where_no_constructor_takes_one() {
    let asked = |kind: &str, of: &[&str], facts: &str| {
        let own: Vec<String> = (202..).zip(of).map(|(line, of)| function("constructor", [line, line], &params(&[written("from", of)]))).collect();
        let more = if kind == "?" { r#""argCountApproximate":true"# } else { "" };
        let holds = fields(&[
            &functions(&[play("Club", &[with(kind, more)], &params(&[typed("car", "Club")]))]),
            &classes(&[class("Club", [201, 209], &own, ""), class("Kit", [211, 219], &[], "")]),
        ]);
        let loaded = format!(r#""calls":{{{}}}"#, fields(&[HAS, facts]));
        chosen_as(Given { hooks: &LANGUAGE, ..stating(&loaded, &[(CLUB, &holds)]) }, "Club.constructor", true).remove(0)
    };
    let copies = r#""implicitCopies":true"#;
    assert_eq!(asked("@car", &["Kit", "int"], copies), "class 202");
    // The text of the call may say nothing of the class of the value, and then it may be one of this class.
    assert_eq!(asked("?", &["Kit", "int"], copies), "class 202");
    assert_eq!(asked("int", &["Kit", "int"], copies), "203");
    assert_eq!(asked("@car", &["Kit", "const Club&"], copies), "203");
    assert_ne!(asked("@car", &["Kit", "T"], copies), "class 202");
    assert_ne!(asked("@car", &["Kit", "int"], ""), "class 202");
}

/// A capital makes the box of a primitive, which takes nothing else.
const BOXES: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| match written {
            "Int" => "int".into(),
            "Long" => "long".into(),
            _ => written.into(),
        }),
        value_form: Some(|written| match written {
            "int" | "long" => Some(ValueForm::Primitive),
            "Int" | "Long" => Some(ValueForm::Boxed),
            _ => None,
        }),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

/// What a call that passes the variables of these types chooses among overloads that take the others.
fn boxed(passed: &[&str], of: &[&[&str]]) -> String {
    let names: Vec<String> = (0..passed.len()).map(|at| format!("a{at}")).collect();
    let own: Vec<String> = names.iter().zip(passed).map(|(name, of)| typed(name, of)).collect();
    let kinds: Vec<String> = names.iter().zip(passed).map(|(name, of)| if *of == "?" { "?".to_owned() } else { format!("@{name}") }).collect();
    let kinds: Vec<&str> = kinds.iter().map(String::as_str).collect();
    let of = (101..).zip(of).map(|(line, of)| takes("pass", line, of));
    let functions: Vec<String> = std::iter::once(play("pass", &[passing(&kinds)], &params(&own))).chain(of).collect();
    let loaded = r#""calls":{"has":{"overloadTypeKey":true,"valueForm":true}}"#;
    let holds = fields(&[&super::functions(&functions), &league(&[])]);
    chosen(Given { hooks: &BOXES, ..stating(loaded, &[(CLUB, &holds)]) }, "pass").remove(0)
}

#[test]
fn an_overload_that_takes_a_value_as_it_is_goes_before_one_that_boxes_it() {
    assert_eq!([boxed(&["int"], &[&["int"], &["Int"]]), boxed(&["Int"], &[&["int"], &["Int"]])], ["101", "102"]);
    assert_eq!(boxed(&["int"], &[&["long"], &["Int"]]), "101");
    // The box of another type takes none.
    assert_eq!(boxed(&["int"], &[&["Long"], &["Int"]]), "102");
    // An argument that nothing is known of decides nothing where the two declare it alike, and else may keep both.
    assert_eq!(boxed(&["int", "?"], &[&["int", "Club"], &["Int", "Club"]]), "101");
    assert_eq!(boxed(&["int", "Fan"], &[&["int", "Club"], &["Int", "Fan"]]), "101|102");
    // All of them box.
    assert_eq!(boxed(&["int", "int"], &[&["Int", "int"], &["int", "Int"]]), "101|102");
}

#[test]
fn an_overload_is_taken_strictly_exactly_or_boxed() {
    let of = [&["int", "Club"][..], &["Int", "Club"], &["Long", "Club"], &["int", "T"], &["int"]];
    let own = [typed("fee", "int"), typed("car", "Home")];
    let calls = [passing(&["@fee", "@car"]), passing(&["@fee", "?"])];
    let of = (101..).zip(of).map(|(line, of)| takes_with("pass", line, of, r#""typeParameterNames":["T"]"#));
    let functions: Vec<String> = std::iter::once(play("pass", &calls, &params(&own))).chain(of).collect();
    let holds = fields(&[&super::functions(&functions), &league(&[])]);
    let loaded = r#""calls":{"has":{"overloadTypeKey":true,"valueForm":true}}"#;
    picking(Given { hooks: &BOXES, ..stating(loaded, &[(CLUB, &holds)]) }, |picking| {
        let read = |call, line| {
            let link = onto(picking, call, "pass");
            let site = picking.sites_of_link(link).unwrap()[0].clone();
            let taking = picking.taking_of(overload(picking, "pass", line), &site, link).unwrap().unwrap();
            let said = [(taking.taken, "taken"), (taking.misfits, "misfits"), (taking.boxes, "boxes"), (taking.strict, "strict"), (taking.exact, "exact")];
            said.iter().filter(|(is, _)| *is).map(|(_, name)| *name).collect::<Vec<_>>().join(" ")
        };
        assert_eq!([101, 102, 103, 104].map(|line| read(0, line)), ["taken strict", "taken boxes", "misfits boxes", "taken strict"]);
        // An argument that no parameter stands at is not known to be taken, nor is one that nothing is known of.
        assert_eq!([read(0, 105), read(1, 101)], ["", ""]);
    });
}
