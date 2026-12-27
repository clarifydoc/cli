use super::{at, read};
use crate::calls::guards::set;
use crate::calls::ChainSite;
use crate::classes::Hit;
use crate::tests::{call, class, classes, fields, function, list, with_run, Given};
use crate::Told;

const OWN_LABELS: &str = r#""bindingLabels":"own""#;
const LABELS: &str = r#""bindingLabels":true"#;

fn param(name: &str) -> String {
    format!(r#"{{"name":"{name}","type":null,"defaultValue":null}}"#)
}

fn taking(name: &str, line: u32, params: &[&str], more: &str) -> String {
    function(name, [line, line], &fields(&[&list("params", &params.iter().map(|name| param(name)).collect::<Vec<_>>()), more]))
}

/// The line and the type of what a step `kit` on line 40 gives, with the calls of the caller. The class holds `kit` as a
/// closure and as functions.
fn step(stated: &str, methods: &[String], calls: &[String]) -> (u32, Option<String>) {
    let play = function("play", [30, 50], &list("calls", calls));
    let holds = fields(&[&classes(&[class("Club", [1, 20], methods, "")]), &list("functions", &[play])]);
    with_run(Given { stated, files: &[("club.go", &holds)], ..Given::default() }, |cx| {
        let file = cx.file_of("club.go");
        let _kept = set(&cx.caches.calls.chain_site, Some(ChainSite { file, symbol: cx.name("play"), line: 40 }));
        let symbol = cx.name("Club.kit");
        let line = cx.symbol_in(file, symbol).unwrap().unwrap().line;
        let def = cx.called_def(Hit { file, symbol, line }, cx.name("kit")).unwrap().unwrap();
        assert_eq!(def.name, symbol);
        (def.line, cx.rest_of(def).return_type.flatten().map(|written| cx.run.texts.get(written).to_string()))
    })
}

#[test]
fn a_step_with_labels_gives_what_the_functions_give() {
    let closure = taking("kit", 2, &[], r#""returnType":"Shirt","heldClosure":true"#);
    let functions = [taking("kit", 3, &["of"], r#""returnType":"Boot""#), taking("kit", 4, &["by"], r#""returnType":"Ball""#)];
    let all = [closure.clone(), functions[0].clone(), functions[1].clone()];
    let named = |label: &str, line: u32| call("club.kit", line, &format!(r#""argLabels":["{label}"]"#));
    let whole = step(LABELS, &all, &[]);
    assert_eq!(whole.1, None, "the types differ");
    let boot = (3, Some("Boot".to_string()));
    assert_eq!(step(LABELS, &all, &[named("of", 40)]), boot);
    assert_eq!(step(LABELS, &all, &[named("of", 40), named("by", 41)]), boot, "the calls on the line go first");
    assert_eq!(step(LABELS, &all, &[named("of", 41)]), boot, "else every one in the caller");
    assert_eq!(step(LABELS, &all, &[named("of", 41), named("by", 42)]).1, None, "two that give another type");
    for unlabelled in [vec![call("club.kit", 40, "")], vec![named("", 40)], vec![named("of", 40), call("kit", 40, "")], vec![named("at", 40)]] {
        assert_eq!(step(LABELS, &all, &unlabelled), whole);
    }
    assert_eq!([step(OWN_LABELS, &all, &[named("of", 40)]).1, step(LABELS, &functions, &[named("of", 40)]).1], [None, None]);
}

fn above(stated: &str, files: &[(&str, &str)], more: &str) -> Told<String> {
    let run = list("functions", &[function("play", [40, 50], &list("calls", &[call("super.kick", 41, more)]))]);
    let files: Vec<(&str, &str)> = files.iter().copied().chain([("run.go", run.as_str())]).collect();
    with_run(Given { stated, files: &files, ..Given::default() }, |cx| {
        let call = cx.site("run.go", "play", 41).call;
        match cx.super_chain_target(at(cx, "club.go", "Club"), cx.name("kick"), call).unwrap() {
            Told::Is(hit) => Told::Is(read(cx, hit)),
            Told::Nothing => Told::Nothing,
            Told::Unsaid => Told::Unsaid,
        }
    })
}

#[test]
fn super_runs_the_nearest_method_above_that_takes_the_call() {
    let is = |text: &str| Told::Is(text.to_string());
    let of = |team: &[String], side: &[String], more: &str| {
        let holds = classes(&[
            class("Club", [1, 9], &[taking("kick", 2, &[], "")], r#""extends":"Team""#),
            class("Team", [10, 19], team, r#""extends":"Side""#),
            class("Side", [20, 29], side, ""),
        ]);
        above("", &[("club.go", &holds)], more)
    };
    let [none, one, two] = [&[][..], &["to"], &["to", "by"]].map(|params| move |line| taking("kick", line, params, ""));
    assert_eq!(of(&[one(11)], &[none(21)], ""), is("club.go Team.kick 11"));
    assert_eq!(of(&[], &[none(21)], ""), is("club.go Side.kick 21"), "a base that has none passes it on");
    assert_eq!(of(&[], &[], ""), Told::Unsaid);
    let both = [one(11), two(12)];
    assert_eq!([of(&both, &[], r#""argCount":1"#), of(&both, &[], r#""argCount":2"#)], [is("club.go Team.kick 11"), is("club.go Team.kick 12")]);
    assert_eq!(of(&both, &[], r#""argCount":1,"argCountApproximate":true"#), Told::Unsaid, "nothing tells them apart");
    assert_eq!(of(&both, &[], r#""argLabels":["by"]"#), is("club.go Team.kick 12"));
    assert_eq!(of(&both, &[], r#""argLabels":["to"]"#), Told::Unsaid, "both take it");
    assert_eq!(of(&both, &[none(21)], r#""argCount":0"#), is("club.go Side.kick 21"), "the next one up");
    assert_eq!(of(&both, &[none(21), one(22)], r#""argCount":3"#), Told::Nothing, "the chain ends");
}

#[test]
fn a_class_without_a_base_has_nothing_above() {
    let alone = classes(&[class("Club", [1, 9], &[], "")]);
    assert_eq!(above("", &[("club.go", &alone)], ""), Told::Unsaid);
    let round = classes(&[class("Club", [1, 9], &[], r#""extends":"Team""#), class("Team", [10, 19], &[], r#""extends":"Club""#)]);
    assert_eq!(above("", &[("club.go", &round)], ""), Told::Unsaid);
}

#[test]
fn a_lone_method_with_parameters_has_to_fit_where_labels_bind() {
    let holds = |params: &[&str]| classes(&[class("Club", [1, 9], &[], r#""extends":"Team""#), class("Team", [10, 19], &[taking("kick", 11, params, "")], "")]);
    let of = |stated: &str, params: &[&str], more: &str| above(stated, &[("club.go", &holds(params))], more);
    let is = Told::Is("club.go Team.kick 11".to_string());
    assert_eq!(of(LABELS, &[], r#""argCount":3"#), is);
    assert_eq!([of("", &["to"], r#""argCount":3"#), of(LABELS, &["to"], "")], [is.clone(), is]);
}

#[test]
fn the_parts_that_extend_a_class_declare_overloads_too() {
    let holds = classes(&[
        class("Club", [1, 5], &[function("kick", [2, 2], ""), function("rest", [3, 3], "")], ""),
        class("Club", [6, 9], &[function("kick", [7, 7], "")], ""),
        class("Club", [10, 15], &[function("kick", [11, 11], ""), function("kick", [12, 12], "")], r#""extension":true"#),
        class("Team", [20, 25], &[function("kick", [21, 21], "")], r#""extension":true"#),
    ]);
    let of = |symbol: &str, line: u32| -> Vec<u32> {
        with_run(Given { files: &[("club.go", &holds)], ..Given::default() }, |cx| {
            let hit = Hit { file: cx.file_of("club.go"), symbol: cx.name(symbol), line };
            cx.overloads_declared(hit).iter().map(|own| own.line).collect()
        })
    };
    assert_eq!([of("Club.kick", 2), of("Club.kick", 7), of("Club.kick", 12)], [vec![2, 11, 12], vec![7, 11, 12], vec![11, 12]]);
    assert_eq!([of("Club.kick", 99), of("kick", 2), of(".kick", 2)], [vec![11, 12], vec![], vec![]]);
}
