//! What a function hands down of the helpers that it declares: `helper` of `useClub`, called in another function.

use super::*;
use crate::tests::param;

/// The value of an argument: a name of the caller.
fn arg(call: &str, line: u32, index: u32, name: &str) -> String {
    format!(r#"{{"kind":"arg","call":"{call}","line":{line},"index":{index},"from":{{"name":"{name}"}}}}"#)
}

fn copy(from: &str, to: &str) -> String {
    format!(r#"{{"kind":"copy","line":1,"from":{{{from}}},"to":{{{to}}}}}"#)
}

fn taking(name: &str) -> String {
    list("params", &[param(name, "")])
}

/// One step of a chain: the function, what it takes, the function it calls and what the facts say of its values.
type Step<'a> = (&'a str, &'a str, &'a str, &'a [String]);

/// The last step calls `helper`. The first is `useClub`, and each has ten lines, with its call on the fifth of them.
fn reached(steps: &[Step], more: &[String]) -> Meant {
    let row = |(at, (name, takes, called, facts)): (u32, &Step)| {
        let mut calls = vec![call(called, at + 5, "")];
        calls.extend(more.iter().filter(|_| at == 0).cloned());
        let holds = fields(&[takes, &list("calls", &calls), &list("valueFlow", facts)]);
        function(name, [at + 1, at + 9], &holds)
    };
    let mut rows: Vec<String> = (0..).step_by(10).zip(steps).map(row).collect();
    rows.push(function("helper", [2, 3], ""));
    let (last, line) = (steps.last().unwrap().0, steps.len() as u32 * 10 - 5);
    with_file(&rows, &[], |cx| meant(cx, last, line))
}

#[test]
fn a_helper_is_handed_down_two_calls_and_three_where_it_is_written_as_an_argument() {
    let takes = &taking("helper")[..];
    let three: [Step; 3] = [("useClub", "", "warm", &[]), ("warm", takes, "train", &[]), ("train", takes, "helper", &[])];
    let four: [Step; 4] = [three[0], ("warm", takes, "cool", &[]), ("cool", takes, "train", &[]), three[2]];
    assert_eq!([reached(&three, &[]), reached(&four, &[])], [handed(2), NONE]);
    let named = [call("helper", 6, r#""passed":"argument""#)];
    assert_eq!(reached(&four, &named), handed(2));
    assert_eq!(reached(&four, &[call("helper", 6, r#""passed":"return""#)]), NONE);
}

#[test]
fn a_member_is_reached_by_its_last_name() {
    let takes = &taking("helper")[..];
    let member = |name| -> [Step; 2] { [("useClub", "", "self:warm", &[]), (name, takes, "helper", &[])] };
    assert_eq!(["Squad.warm", "Squad:warm", "Squad#warm"].map(|name| reached(&member(name), &[])), [handed(2); 3]);
}

#[test]
fn a_name_that_holds_the_helper_hands_it_on_however_far() {
    let takes = &taking("helper")[..];
    let by_name = |first: &str, index: u32, taker: &str| {
        let own = [copy(r#""name":"helper""#, r#""name":"kit""#), arg(first, 5, index, "kit")];
        let stated = [arg("cool", 15, 0, "helper")];
        let last = [arg("train", 25, 0, "helper")];
        let steps: [Step; 4] =
            [("useClub", "", first, &own), ("warm", taker, "cool", &stated), ("cool", takes, "train", &last), ("train", takes, "helper", &[])];
        reached(&steps, &[])
    };
    assert_eq!(by_name("warm", 0, takes), handed(2), "a copy is the helper as well");
    assert_eq!(by_name("squad.warm.call", 1, takes), handed(2), "the first argument is the receiver");
    assert_eq!([by_name("warm.call", 0, takes), by_name("warm.apply", 1, takes), by_name("warm", 1, takes)], [NONE; 3]);
    assert_eq!(by_name("warm", 0, &list("params", &[param("helper", r#""variadic":true"#)])), NONE);
}

#[test]
fn a_member_that_holds_the_helper_hands_it_to_the_local_that_takes_the_member() {
    let by_member = |member: &str, takes: &str| {
        let own = [copy(r#""name":"helper""#, &format!(r#""name":"<arg@5#0>","member":"{member}""#)), arg("warm", 5, 0, "<arg@5#0>")];
        let [stated, last] = [("cool", 15), ("train", 25)].map(|(called, line)| [arg(called, line, 0, "helper")]);
        let plain = taking("helper");
        let steps: [Step; 4] =
            [("useClub", "", "warm", &own), ("warm", takes, "cool", &stated), ("cool", &plain, "train", &last), ("train", &plain, "helper", &[])];
        reached(&steps, &[])
    };
    assert_eq!(by_member("save", &taking("{ save: helper }")), handed(2), "past the last hop it goes on into what holds it");
    assert_eq!([by_member("save", &taking("{ helper }")), by_member("save", &taking("{ save: { helper } }"))], [NONE; 2]);
    assert_eq!(by_member("save", &taking("props")), NONE);
}

#[test]
fn a_call_runs_the_declaration_that_its_name_is_bound_to() {
    let takes = taking("helper");
    let step = |line: u32, called: &str, more: &str| {
        fields(&[&takes, &list("calls", &[call(called, line, more)]), &list("valueFlow", &[arg(called, line, 0, "helper")])])
    };
    let from = |bound: &str| {
        let (own, warm, cool) = (step(8, "warm", bound), step(12, "cool", ""), step(16, "train", ""));
        let last = fields(&[&takes, &calls("helper", 22, "")]);
        let rows = [("useClub", [1, 9], &own[..]), ("helper", [2, 3], ""), ("warm", [11, 13], &warm), ("cool", [15, 17], &cool), ("train", [20, 29], &last)];
        with_functions(&rows, |cx| meant(cx, "train", 22))
    };
    let at = |line: u32, end: u32| format!(r#""declaredAt":{}"#, span(line, 0, end, 9));
    assert_eq!([from(""), from(&at(11, 13)), from(&at(40, 49))], [handed(2), handed(2), NONE]);
}

#[test]
fn a_parameter_that_every_call_gives_another_value_is_no_helper() {
    let from = |own: &str, facts: &[String], more: &str| {
        let own = fields(&[own, &calls("train", 8, ""), &list("valueFlow", facts)]);
        let rows = [("useClub", [1, 9], &own[..]), ("helper", [2, 3], more), ("train", [20, 29], &fields(&[&taking("helper"), &calls("helper", 22, "")]))];
        with_functions(&rows, |cx| meant(cx, "train", 22))
    };
    let kit = [arg("train", 8, 0, "kit")];
    assert_eq!([from(&taking("kit"), &kit, ""), from("", &kit, "")], [NONE, handed(2)], "only a value of the caller is another one");
    assert_eq!(from("", &[arg("train", 8, 0, "kit"), copy(r#""name":"pads""#, r#""name":"kit""#)], ""), NONE);
    assert_eq!(from(&taking("<kit"), &[arg("train", 8, 0, "<kit")], ""), handed(2), "a cell for one use");
    assert_eq!([from("", &[], ""), from("", &[], r#""onlyCalled":true"#)], [handed(2), NONE]);
}
