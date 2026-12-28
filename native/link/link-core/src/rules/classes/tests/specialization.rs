//! A bare call in a class whose member template is written out for some arguments elsewhere in the file.

use crate::rules::Specialized;
use crate::tests::{call, class, classes, fields, function, list, typed, with_run, Given};
use link_api::{CallHooks, Hooks};

/// Types are compared as they are written here.
const HOOKS: Hooks = Hooks {
    calls: &CallHooks { overload_type_key: Some(|written| written.into()), known_foreign_type: Some(|key| key == "Ticket"), ..CallHooks::NONE },
    ..Hooks::NONE
};
const COMPARES: &str = r#""calls":{"explicitSpecializations":true,"has":{"overloadTypeKey":true,"knownForeignType":true}}"#;

/// `play` of `Garage::Bay` calls `store`; the file writes `store` out at line 41 and maybe at line 51.
#[derive(Clone, Copy)]
struct World<'s> {
    loaded: &'s str,
    call: &'s str,
    /// The arguments that each function is written out for, the class that it is of and its parameters.
    out: &'s [(&'s str, &'s str, &'s [String])],
    garage: &'s str,
    members: &'s [String],
    rest: &'s [String],
}

const WORLD: World = World { loaded: COMPARES, call: "", out: &[], garage: "", members: &[], rest: &[] };

/// What the call means: the word, or the line of the function.
fn means(world: World) -> String {
    let play = function("play", [12, 14], &fields(&[&list("params", &[typed("kit", "Kit")]), &list("calls", &[call("store", 13, world.call)])]));
    let rows = [&[class("Garage", [1, 30], world.members, world.garage), class("Garage::Bay", [11, 19], &[play], "")], world.rest].concat();
    let out: Vec<String> = [41, 51]
        .iter()
        .zip(world.out)
        .map(|(line, (on, of_class, params))| {
            let stated = format!(r#""specializedOn":[{on}],"specializedIn":"{of_class}""#);
            function("store", [*line, line + 2], &fields(&[&stated, &list("params", params)]))
        })
        .collect();
    let file = fields(&[&classes(&rows), &list("functions", &out)]);
    with_run(Given { language: "cpp", hooks: &HOOKS, loaded: world.loaded, files: &[("a.cpp", &file)], ..Given::default() }, |cx| {
        match cx.means_specialization(cx.site("a.cpp", "Garage::Bay.play", 13), cx.name("Garage::Bay"), cx.name("store")).unwrap() {
            Specialized::By(function) => function.of(cx.run.model()).line.to_string(),
            word => format!("{word:?}"),
        }
    })
}

const INT: &str = r#""int""#;

#[test]
fn the_arguments_that_a_call_writes_decide_alone() {
    let of = |call: &str, of_class: &str| means(World { call, out: &[(INT, of_class, &[typed("place", "int")])], ..WORLD });
    let int = r#""templateArgs":["int"],"argKinds":["string"]"#;
    assert_eq!([of(int, "Garage"), of(int, "Bay"), of(int, "league::Garage"), of(int, "Van"), of(int, "")], ["Yes", "Yes", "Yes", "No", "No"]);
    assert_eq!([of(r#""templateArgs":["long"]"#, "Garage"), of(r#""templateArgs":["int","int"]"#, "Garage")], ["No", "No"]);
    assert_eq!(of(r#""templateArgs":[]"#, "Garage"), "No");
}

#[test]
fn only_a_language_that_writes_templates_out_has_them() {
    let of = |loaded: &str| means(World { loaded, call: r#""templateArgs":["int"]"#, out: &[(INT, "Garage", &[])], ..WORLD });
    assert_eq!(of(COMPARES), "Yes");
    assert_eq!([of(""), of(r#""calls":{"has":{"overloadTypeKey":true}}"#), of(r#""calls":{"explicitSpecializations":true,"has":{}}"#)], ["No"; 3]);
    assert_eq!(means(World { call: r#""templateArgs":["int"]"#, ..WORLD }), "No", "no function is written out");
}

#[test]
fn the_class_above_that_of_the_caller_is_near_too() {
    let of = |garage: &str| {
        let rest = [class("Yard", [31, 39], &[], "")];
        means(World { call: r#""templateArgs":["int"]"#, out: &[(INT, "Yard", &[])], garage, rest: &rest, ..WORLD })
    };
    assert_eq!([of(""), of(r#""extends":"Yard""#)], ["No", "Yes"]);
}

#[test]
fn what_is_passed_deduces_the_arguments() {
    let of = |param: &str, kinds: &str| {
        let call = format!(r#""argCount":1,"argKinds":[{kinds}]"#);
        means(World { call: &call, out: &[(INT, "Garage", &[typed("place", param)])], ..WORLD })
    };
    assert_eq!([of("int", INT), of("int", r#""string""#), of("int", r#""?""#)], ["Yes", "No", "Maybe"]);
    assert_eq!([of("int", r#""~int""#), of("int", r#""~long""#)], ["Yes", "Maybe"], "a guess about it refuses nothing");
    assert_eq!([of("int", r#""Ticket""#), of("int", r#""Lost""#)], ["No", "Maybe"], "`Lost` may be an alias of it");
    assert_eq!([of("int", r#""Garage""#), of("int", r#""Ticket*""#)], ["No", "No"]);
    assert_eq!(of("long", INT), "Maybe", "no parameter spells the argument");
    assert_eq!(of("print", INT), "Maybe", "a part of a word is not spelled");
}

#[test]
fn an_argument_that_is_no_word_is_looked_for_in_the_type() {
    let of = |param: &str| means(World { call: r#""argKinds":["List<int*>"]"#, out: &[(r#""int*""#, "Garage", &[typed("place", param)])], ..WORLD });
    assert_eq!([of("List<int*>"), of("List<int>")], ["Yes", "Maybe"]);
}

#[test]
fn a_parameter_keeps_its_stars() {
    let param = [crate::tests::param("place", r#""type":"int","typeAsWritten":"int*""#)];
    let of = |kind: &str| means(World { call: &format!(r#""argKinds":["{kind}"]"#), out: &[(INT, "Garage", &param)], ..WORLD });
    assert_eq!([of("int*"), of("int")], ["Yes", "No"]);
}

#[test]
fn as_many_arguments_must_be_passed_as_are_taken() {
    let of = |call: &str| means(World { call, out: &[(INT, "Garage", &[typed("place", "int")])], ..WORLD });
    assert_eq!(of(r#""argCount":2,"argKinds":["int","int"]"#), "No");
    assert_eq!(of(r#""argCount":2,"argCountApproximate":true,"argKinds":["int","int"]"#), "Yes");
    assert_eq!(of(r#""argCount":1"#), "Maybe", "nothing says what is passed");
}

#[test]
fn a_member_that_is_no_template_comes_first() {
    let of = |more: &str, takes: &str| {
        let member = function("store", [3, 4], &fields(&[&list("params", &[typed("place", takes)]), more]));
        means(World { call: r#""argKinds":["int"]"#, out: &[(INT, "Garage", &[typed("place", "int")])], members: &[member], ..WORLD })
    };
    assert_eq!([of("", "int"), of(r#""templated":true"#, "int"), of("", "long")], ["No", "Yes", "Yes"]);
}

#[test]
fn a_comparison_most_likely_means_the_one_for_conditions() {
    const BOOLEAN: &str = r#""boolean""#;
    let of = |out: &[(&str, &str, &[String])]| means(World { call: r#""argCount":1,"argKinds":["?"],"conditionArgs":[0]"#, out, ..WORLD });
    let (int, boolean) = ([typed("place", "int")], [typed("place", "boolean")]);
    assert_eq!(of(&[(INT, "Garage", &int), (BOOLEAN, "Garage", &boolean)]), "51");
    assert_eq!(of(&[(BOOLEAN, "Garage", &boolean), (BOOLEAN, "Garage", &boolean)]), "41", "the first one");
    assert_eq!(of(&[(INT, "Garage", &int)]), "Maybe");
}
