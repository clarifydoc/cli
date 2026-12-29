//! The overload that a reference to a name means.

use super::*;
use crate::tests::{class, classes, param};
use link_api::{CallHooks, Hooks, ValueForm};

const KEYS: &str = r#""calls":{"has":{"overloadTypeKey":true}}"#;

/// The call that hands the name on, with what it is known to be run with.
fn handing(of: &str) -> String {
    format!(r#""handed":{{{of}}}"#)
}

fn pass_of(handed: &[&str], loaded: &str) -> Vec<String> {
    let calls: Vec<String> = handed.iter().map(|of| handing(of)).collect();
    let defined = [takes("pass", 101, &["int"]), takes("pass", 102, &["string"]), takes("pass", 103, &["int", "string"])];
    let holds = fields(&[
        &functions(&[vec![play("pass", &calls, "")], defined.to_vec()].concat()),
        &classes(&[class("Club", [120, 130], &[takes("relay", 121, &[])], "")]),
    ]);
    chosen(stating(loaded, &[(CLUB, &holds)]), "pass")
}

#[test]
fn a_reference_means_the_overload_that_takes_what_it_is_run_with() {
    let all = "101|102|103";
    let one = [r#""count":1,"type":"int""#, r#""count":1,"type":"string""#, r#""count":2,"type":"int""#, r#""count":1,"type":"Club""#];
    // The third one hands two of one type, which the one of the count misfits. No overload of one argument takes a `Club`.
    assert_eq!(pass_of(&one, KEYS), ["101", "102", all, "101|102"]);
    // Without a language that spells the types nothing is known.
    assert_eq!(pass_of(&one[..1], r#""calls":{"has":{}}"#), [all]);
    let unknown = ["", r#""count":1"#, r#""count":1,"by":"each""#, r#""count":1,"by":"relay""#, r#""count":2"#, r#""count":0"#, r#""type":"int""#];
    assert_eq!(pass_of(&unknown, KEYS), [all, "101|102", "101|102", all, "103", all, all]);
}

/// `clubs.map(Club::new)` over a list of numbers, where no constructor takes a number: the one it means is written by a tool.
#[test]
fn a_reference_to_a_class_that_no_constructor_fits_ties_them_all() {
    let calls = [handing(r#""count":1,"type":"int""#), handing(r#""count":1,"type":"Garage""#)];
    let garage = class("Garage", [120, 121], &[], "");
    let holds =
        fields(&[&functions(&[play("Club", &calls, ""), takes("Club", 101, &["Garage"]), takes("Club", 102, &["Garage", "Stand"])]), &classes(&[garage])]);
    assert_eq!(chosen_as(stating(KEYS, &[(CLUB, &holds)]), "Club", true), ["101|102", "101"]);
}

#[test]
fn one_argument_more_ties_the_overloads_of_both_readings() {
    let more = [
        r#""count":1,"type":"int","more":"string""#,
        // No overload takes a second number.
        r#""count":1,"type":"int","more":"int""#,
        // What the type of the receiver decides is settled where that type is known.
        r#""count":1,"type":"int","more":"?""#,
        r#""count":1,"more":"?""#,
        r#""count":1,"type":"int","more":"""#,
    ];
    assert_eq!(pass_of(&more, KEYS), ["101|103", "101", "101", "101|102|103", "101"]);
}

#[test]
fn an_instance_or_a_receiver_is_handed_first() {
    let calls = [
        handing(r#""count":1,"type":"Club","throughType":true"#),
        handing(r#""count":1,"type":"Club""#),
        handing(r#""count":1,"type":"Kit","throughType":true"#),
        handing(r#""count":1,"type":"Club","more":"int","throughType":true"#),
    ];
    let of_class = takes_with("pass", 112, &["int"], r#""isStatic":true"#);
    let methods = [takes("pass", 111, &[]), of_class, takes("pass", 113, &["int"])];
    let kit = class("Kit", [120, 121], &[], "");
    let holds = fields(&[&functions(&[play("Club.pass", &calls, "")]), &classes(&[class("Club", [110, 119], &methods, ""), kit])]);
    let files = [(CLUB, holds.as_str())];
    assert_eq!(chosen(stating(KEYS, &files), "Club.pass"), ["111", "112|113", "111|112", "111|113"]);

    let receiver = param("of", r#""type":"Club","isReceiver":true"#);
    let extending = |line, more: &[String]| function("pass", [line, line], &params(&[std::slice::from_ref(&receiver), more].concat()));
    let defined = [extending(101, &[]), extending(102, &[typed("by", "int")]), takes("pass", 103, &["int"])];
    let holds = functions(&[vec![play("pass", &calls[1..2], "")], defined.to_vec()].concat());
    picking(stating(KEYS, &[(CLUB, &holds)]), |picking| {
        let list = group_of(picking, "pass");
        assert_eq!(shown(&picking.choose(&list, onto(picking, 0, "pass"), false).unwrap()), "101");
        // The changed copy is one overload for the pass, and takes one argument more.
        let made = [list[0], list[2]].map(|own| [None, None, Some(picking.cx.name("Club"))].map(|instance| picking.handed_instance(own, instance)));
        assert!(made[0][0] == made[0][1] && made[0][0] != list[0] && made[1][0] == list[2] && made[1][2] != list[2]);
        let counts = |own: OverloadId| (picking.overload(own).min, picking.overload(own).max, picking.overload(own).params.len());
        assert_eq!([counts(list[0]), counts(made[0][0]), counts(made[1][2])], [(0, 0, 0), (1, 1, 1), (2, 2, 2)]);
    });
}

/// `Integer` is the box of an `int`, and both are of one key.
const BOXES: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| if written == "Integer" { "int".into() } else { written.into() }),
        value_form: Some(|written| match written {
            "int" => Some(ValueForm::Primitive),
            "Integer" => Some(ValueForm::Boxed),
            _ => None,
        }),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

#[test]
fn a_box_is_handed_as_one() {
    let calls = [handing(r#""count":1,"type":"Integer""#), handing(r#""count":1,"type":"int""#)];
    let holds = functions(&[play("pass", &calls, ""), takes("pass", 101, &["int"]), takes("pass", 102, &["Integer"])]);
    let loaded = r#""calls":{"has":{"overloadTypeKey":true,"valueForm":true}}"#;
    assert_eq!(chosen(Given { hooks: &BOXES, ..stating(loaded, &[(CLUB, &holds)]) }, "pass"), ["102", "101"]);
}
