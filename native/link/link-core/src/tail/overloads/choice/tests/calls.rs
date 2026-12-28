//! What one call chooses by its count, its lists, its labels and what it writes itself.

use super::*;
use crate::tests::{class, classes, param};
use link_api::{CallHooks, Hooks, ResultApplication};
use model::FunctionInfoTemplateParameterKinds as TemplateKind;

const KEYS: &str = r#""calls":{"has":{"overloadTypeKey":true}}"#;

/// What the calls choose where the types have keys of their own spelling.
fn by_key(facts: &str, stated: &str, functions: &[String]) -> Vec<String> {
    asked(facts, stated, &super::functions(functions))
}

fn asked(facts: &str, stated: &str, holds: &str) -> Vec<String> {
    let has = [facts, r#""has":{"overloadTypeKey":true,"templateArgumentKind":true,"isFunctionType":true}"#].map(str::to_owned);
    let loaded = format!(r#""calls":{{{}}}"#, fields(&has.each_ref().map(String::as_str)));
    chosen(Given { hooks: &LANGUAGE, stated, ..stating(&loaded, &[(CLUB, holds)]) }, "pass")
}

/// An `Int` in braces is a value, everything else that is written small a type. A `Row` is handed a list, a `Text` an `int`.
const LANGUAGE: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| written.into()),
        template_argument_kind: Some(|written| match written {
            "3" => Some(TemplateKind::Value),
            "int" => Some(TemplateKind::Type),
            _ => None,
        }),
        is_function_type: Some(|written| written.contains("->")),
        result_application: &ResultApplication {
            never: Some(|written, _| written == "Unit"),
            takes: Some(|written| (written == "Text").then_some(&["int"][..])),
        },
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

#[test]
fn a_constructor_hands_its_construction_to_another_one() {
    let own = |more: &str| {
        let calls = list("calls", &[call("pass", 5, &fields(&[&passing(&["?"]), more]))]);
        chosen(
            stating(
                KEYS,
                &[(CLUB, &functions(&[function("pass", [1, 9], &fields(&[&params(&[typed("fee", "int")]), &calls])), takes("pass", 21, &["string"])]))],
            ),
            "pass",
        )
    };
    assert_eq!([own(""), own(r#""delegates":true"#)], [["1|21"], ["21"]]);
}

#[test]
fn a_call_that_writes_template_arguments_means_a_head_that_takes_them() {
    let head = |line, more: &str| takes_with("pass", line, &["any"], more);
    let kinds = |of: &str| format!(r#""templateParameterKinds":[{of}]"#);
    let written = |of: &str| fields(&[&passing(&["?"]), &format!(r#""templateArgs":[{of}]"#)]);
    let calls = [written(r#""int""#), written(r#""3""#), written(r#""3","int""#), written(r#""Club""#), passing(&["?"])];
    let of = [head(101, &kinds(r#""type""#)), head(102, &kinds(r#""value","pack""#)), head(103, &kinds("")), head(104, &kinds(r#""unknown""#))];
    let caller = play("pass", &calls, "");
    let all = [std::slice::from_ref(&caller), &of[..]].concat();
    assert_eq!(by_key("", "", &all), ["101|104", "102|104", "102", "101|102|104", "101|102|103|104"]);
    // Where no head takes them, and for one that nobody states, nothing is left out.
    assert_eq!(by_key("", "", &[caller.clone(), of[2].clone(), head(105, &kinds(""))])[0], "103|105");
    assert_eq!(by_key("", "", &[caller, of[2].clone(), head(105, "")])[0], "105");
}

#[test]
fn a_call_reaches_the_specialization_that_its_template_arguments_name() {
    let special = |line, of: &str| takes_with("pass", line, &["any"], &format!(r#""specializedOn":[{of}]"#));
    let written = |of: &str| fields(&[&passing(&["?"]), &format!(r#""templateArgs":[{of}]"#)]);
    let calls = [written(r#""int""#), written(r#""Club""#), written(r#""int","int""#)];
    let caller = play("pass", &calls, "");
    let all = [caller.clone(), takes("pass", 101, &["any"]), special(102, r#""int""#), special(103, r#""string""#)];
    let explicit = r#""explicitSpecializations":true"#;
    assert_eq!(by_key(explicit, "", &all), ["102", "101", "101"]);
    assert_eq!(by_key("", "", &all)[0], "101|102|103");
    // Without a primary template all of them stay.
    assert_eq!(by_key(explicit, "", &[caller, special(102, r#""int""#), special(103, r#""string""#)]), ["102", "102|103", "102|103"]);
}

#[test]
fn a_call_without_template_arguments_means_what_can_be_deduced() {
    let calls = [passing(&["?"]), passing(&["?", "?"])];
    let caller = play("pass", &calls, "");
    let open =
        |line, more: &str| function("pass", [line, line], &fields(&[&params(&[typed("a", "any"), param("b", r#""type":"any","defaultValue":"0""#)]), more]));
    let all = [caller.clone(), open(101, ""), open(102, r#""requiresTemplateArgs":true"#), open(103, r#""deducingArgCount":2"#)];
    assert_eq!(by_key("", "", &all), ["101", "101|103"]);
    // Where all of them ask for more than the call has, none is left out.
    assert_eq!(by_key("", "", &[caller, open(103, r#""deducingArgCount":2"#), open(104, r#""deducingArgCount":2"#)])[0], "103|104");
}

#[test]
fn a_call_of_several_lists_means_what_declares_as_many() {
    let of = |line, lists: u32, more: &str| takes_with("pass", line, &["any"], &fields(&[&format!(r#""paramLists":{lists}"#), more]));
    let written = |lists: u32, more: &str| fields(&[&passing(&["?"]), &format!(r#""argLists":{lists}"#), more]);
    let calls = [written(1, ""), written(2, ""), written(3, ""), written(2, r#""passesContext":true"#), passing(&["?"])];
    let caller = play("pass", &calls, "");
    let all = [caller.clone(), of(101, 1, ""), of(102, 2, ""), of(103, 1, r#""contextList":true"#)];
    // Three lists are more than any declares, and without a count all are the same.
    assert_eq!(by_key("", "", &all), ["101|103", "102", "101|102|103", "102|103", "101|102|103"]);
    // Fewer lists than any declares mean one that declares more.
    assert_eq!(by_key("", "", &[caller.clone(), of(102, 2, ""), of(104, 3, "")]), ["102|104", "102", "104", "102", "102|104"]);
    // The result may take what is left, where the language says so.
    let applied = r#""resultApplication":{"members":["apply"]}"#;
    let of = |line, result: &str| of(line, 1, &format!(r#""returnType":"{result}""#));
    assert_eq!(by_key(applied, "", &[caller.clone(), of(101, "Row"), of(102, "Unit")]), ["101|102", "101", "101", "101", "101|102"]);
}

#[test]
fn an_overload_that_the_call_fills_goes_before_one_that_it_leaves_defaults_of() {
    let labels = r#""argLabels":["by"]"#;
    let caller = play("pass", &[fields(&[&passing(&["?"]), labels])], "");
    let own = |line, of: &str, more: &[String]| function("pass", [line, line], &params(&[&[typed("by", of)], more].concat()));
    let slow = [param("slow", r#""type":"bool","defaultValue":"true""#)];
    let hidden = [param("way", r#""type":"bool","defaultValue":"true","phantom":true"#)];
    let bound = |of: &[String]| by_key("", r#""bindingLabels":true"#, &[std::slice::from_ref(&caller), of].concat()).remove(0);
    assert_eq!(bound(&[own(101, "int", &slow), own(102, "int", &[])]), "102");
    // The types are compared without their spaces, and what no call ever passes is no default.
    assert_eq!(bound(&[own(101, "Map<int, int>", &slow), own(102, "Map<int,int>", &[])]), "102");
    assert_eq!(bound(&[own(101, "int", &hidden), own(102, "int", &[])]), "101|102");
    // One that takes another type may be meant, and so may one that states none.
    assert_eq!(bound(&[own(101, "string", &slow), own(102, "int", &[])]), "101|102");
    let untyped = function("pass", [103, 103], &params(&[&[param("by", "")], &slow[..]].concat()));
    assert_eq!(bound(&[untyped, own(102, "int", &[])]), "103|102");
    // Where the labels do not bind, nothing is known of what the arguments fill.
    assert_eq!(by_key("", "", &[caller.clone(), own(101, "int", &slow), own(102, "int", &[])]), ["101|102"]);
    // A label that fits none of them means what the project does not hold.
    let other = |line, name: &str| function("pass", [line, line], &params(&[typed(name, "int")]));
    assert_eq!(bound(&[other(101, "to"), other(102, "of")]), "none");
    assert_eq!(bound(&[other(101, "to"), other(102, "by")]), "102");
}

#[test]
fn a_closure_and_an_argument_of_any_number_stand_at_the_parameters_that_they_fill() {
    let bound = |call: &str, of: [String; 2]| by_key("", r#""bindingLabels":true"#, &[&[play("pass", &[call.to_owned()], "")], &of[..]].concat()).remove(0);
    // `pass(to: 3) { }`: the closure is held against `done`, over the two defaults in front of it.
    let load = |line, of: &str| {
        let own = [typed("to", of), param("size", r#""type":"int","defaultValue":"1""#), param("done", r#""type":"()->Void","defaultValue":"0""#)];
        function("pass", [line, line], &params(&own))
    };
    let trailing = fields(&[&passing(&["int", "->0"]), r#""argLabels":["to"],"trailingClosure":true"#]);
    assert_eq!(bound(&trailing, [load(101, "int"), load(102, "string")]), "101");
    // `pass(1, 2, by: "x")`: every number is held against `goals`, and the label behind them against its own parameter.
    let note = |line, of: &str, by: &str| {
        let goals = param("goals", &format!(r#""type":"{of}","argumentLabel":"_","variadic":true"#));
        function("pass", [line, line], &params(&[goals, typed("by", by)]))
    };
    let several = fields(&[&passing(&["int", "int", "string"]), r#""argLabels":["by"]"#]);
    assert_eq!(bound(&several, [note(101, "int", "int"), note(102, "int", "string")]), "102");
    assert_eq!(bound(&several, [note(101, "string", "string"), note(102, "int", "string")]), "102");
}

/// A `Club` with the getter `pass` of the result, and what each call `pass(…)` chooses beside the other overloads.
fn beside_getter(result: &str, calls: &[String], of: &[String]) -> Vec<String> {
    let getter = function("pass", [101, 101], &format!(r#""getter":true,"returnType":"{result}""#));
    let holds = fields(&[
        &functions(&[&[play("pass", calls, ""), getter], of].concat()),
        &classes(&[class("Bare", [201, 202], &[], ""), class("Taking", [211, 219], &[function("apply", [212, 212], "")], "")]),
    ]);
    asked(r#""resultApplication":{"members":["apply"]}"#, "", &holds)
}

#[test]
fn the_result_of_a_getter_takes_the_list_that_no_overload_takes() {
    let calls = [passing(&["int"]), passing(&["string"]), passing(&["?", "?"]), passing(&["->1"]), passing(&[])];
    let beside = |result: &str| beside_getter(result, &calls, &[takes("pass", 102, &["string"])]);
    // A class of the project that says that it takes one. An argument may still be converted for the overload, a closure not.
    assert_eq!(beside("Taking"), ["101|102", "102", "101", "101", "101"]);
    // One that the language knows takes only an `int`.
    assert_eq!(beside("Text"), ["101|102", "102", "none", "102", "101"]);
    // One that takes none, by its declaration or by the language: the getter hands nothing on.
    assert_eq!(beside("Bare"), ["102", "102", "-", "102", "101"]);
    assert_eq!(beside("Unit"), beside("Bare"));
    // An overload that needs a list more is no other taker by itself.
    let curried = takes_with("pass", 102, &["int"], r#""paramLists":2"#);
    assert_eq!(beside_getter("Taking", &calls[..2], &[curried]), ["101|102", "101"]);
}
