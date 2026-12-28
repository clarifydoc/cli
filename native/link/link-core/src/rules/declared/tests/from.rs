//! What a binding around the call says of its receiver.

use super::*;
use crate::tests::typed;
use crate::Place;
use link_api::ElementUse;

/// `List<Club>` holds clubs, and `(Kit, Club)` types the parameters of a function.
const HOOKS: Hooks = Hooks {
    collection_element_of: Some(|written, _: Option<ElementUse>| written.strip_prefix("List<")?.strip_suffix('>').map(Into::into)),
    function_type_parameters: Some(|written| Some(written.strip_prefix('(')?.strip_suffix(')')?.split(", ").collect())),
    ..Hooks::NONE
};
const STATED: &str = r#""has":{"collectionElementOf":true,"functionTypeParameters":true},"asyncResultTypes":["Future"]"#;

/// The project: `Club` has `kickOff` and the field `kit`; the caller knows `squad`, `club` and functions that give a club.
fn league(from: &str) -> League<'static> {
    let own = [named("squad", " List<Club> ", ""), named("home", "Club", ""), named("late", "Future<Club>", "")];
    let made = |name: &str, line: u32, gives: &str| function(name, [line, line], &format!(r#""returnType":"{gives}""#));
    let pick = r#""returnType":"T","generic":{"typeParams":["T"],"params":["T"]}"#;
    let each = function("each", [33, 33], &list("params", &[named("run", "(Kit, Club)", "")]));
    let functions = list("functions", &[made("make", 30, "Club"), made("makeAll", 31, "List<Club>"), function("pick", [32, 32], pick), each]);
    let locals = list("localTypes", &[r#"{"name":"made","type":"","from":"make()"}"#]);
    let calls = list("calls", &[call("item.kickOff", 5, &format!(r#""receiverFrom":{{{from}}}"#)), call("each", 6, "")]);
    let start = function("start", [3, 9], &fields(&[&calls, &list("params", &own), &locals]));
    let club = class("Club", [1, 10], &[method("kickOff", 2)], &list("properties", &[typed("kit", "Kit")]));
    let files =
        [(CALLER, fields(&[&classes(&[class("Match", [1, 10], &[start], "")]), &functions])), ("club.kt", classes(&[club, without_members("Kit", 11, "")]))];
    League { hooks: &HOOKS, stated: STATED, ..League::of(files) }
}

/// The class of the receiver, and its file.
fn told_of(league: &League) -> String {
    league.ask(|cx| {
        let site = cx.site(CALLER, "Match.start", 5);
        let from = site.call.receiver_from(cx.run.model()).unwrap().of(cx.run.model());
        let point = cx.receiver_from_point(Place::of(cx.run, site), from).unwrap();
        let class = point.map(|point| (cx.run.texts.get(point.type_name), point.type_file.map_or("nowhere", |file| cx.run.path(file))));
        class.map_or("none".into(), |(name, file)| format!("{file} {name}"))
    })
}

fn of(from: &str) -> String {
    told_of(&league(from))
}

const CLUB: &str = "club.kt Club";

#[test]
fn a_binding_with_a_type_is_of_it_or_of_what_it_holds() {
    assert_eq!([of(r#""from":"","type":"Club""#), of(r#""from":"","type":"Club","element":true"#)], [CLUB, "none"]);
    assert_eq!([of(r#""from":"","type":"List<Club>","element":true"#), of(r#""from":"home","type":"Stadium""#)], [CLUB, "none"]);
    assert_eq!([of(r#""from":"","type":"Future<Club>","awaited":true"#), of(r#""from":"home","type":"""#)], [CLUB, "none"]);
}

#[test]
fn a_type_that_is_written_as_a_path_reaches_its_class() {
    let scope = r#""pathCallTypesNeedScope":{"separator":"::"}"#;
    let of = |written: &str| told_of(&League { stated: scope, ..league(&format!(r#""from":"","type":"{written}""#)) });
    assert_eq!([of("Club"), of("rally::Club")], [CLUB, "none"]);
}

#[test]
fn a_bare_name_is_first_the_class_around_the_caller_that_has_it() {
    let mut league = league(r#""from":"","type":"Kit""#);
    assert_eq!(told_of(&league), "club.kt Kit");
    let start = function("start", [3, 9], &list("calls", &[call("item.kickOff", 5, r#""receiverFrom":{"from":"","type":"Kit"}"#)]));
    league.files[0].1 = classes(&[class("Match", [1, 10], &[start], ""), without_members("Match::Kit", 11, "")]);
    assert_eq!(told_of(&league), "match.kt Match::Kit");
}

#[test]
fn a_binding_takes_the_type_of_a_name_or_of_what_the_name_holds() {
    assert_eq!([of(r#""from":"home""#), of(r#""from":"made""#), of(r#""from":"away""#)], [CLUB, CLUB, "none"], "`made` has no type of its own");
    assert_eq!([of(r#""from":"squad","element":true"#), of(r#""from":"home","element":true"#)], [CLUB, "none"]);
    assert_eq!([of(r#""from":"late","awaited":true"#), of(r#""from":"late""#)], [CLUB, "none"]);
}

#[test]
fn a_binding_takes_what_a_call_gives() {
    assert_eq!([of(r#""from":"make()""#), of(r#""from":"makeAll()","element":true"#), of(r#""from":"makeAll()""#)], [CLUB, CLUB, "none"]);
    assert_eq!([of(r#""from":"pick()","argTypes":["Club"]"#), of(r#""from":"pick()""#)], [CLUB, "none"]);
    assert_eq!([of(r#""from":"pick().kit","argTypes":["Club"]"#), of(r#""from":"make().kit","member":true"#)], ["club.kt Kit", "club.kt Kit"]);
}

#[test]
fn a_parameter_of_a_literal_is_typed_by_the_function_that_takes_the_literal() {
    let of = |param: u32| of(&format!(r#""from":"each","handed":{{"line":6,"arg":0,"param":{param}}}"#));
    assert_eq!([of(1), of(0), of(2)], [CLUB, "club.kt Kit", "none"]);
}

#[test]
fn the_call_runs_the_method_of_what_the_binding_is() {
    let answer = ["club.kt Club.kickOff:2 Injection"];
    assert_eq!(league(r#""from":"home""#).declared(), answer);
    let nothing: [&str; 0] = [];
    assert_eq!(league(r#""from":"away""#).declared(), nothing);
    let mut other = league(r#""from":"away""#);
    other.files[0].1 = other.files[0].1.replacen(r#""name":"home""#, r#""name":"item""#, 1);
    assert_eq!(other.declared(), answer, "nothing is known of the binding: the declarations of the name answer");
    let mut chain = league(r#""from":"kit""#);
    chain.files[0].1 = chain.files[0].1.replacen(r#""item.kickOff""#, r#""item.club.kickOff""#, 1).replacen(
        r#""name":"home","type":"Club""#,
        r#""name":"kit","type":"Kit""#,
        1,
    );
    chain.files[1].1 = classes(&[with_kick_off("Club", 1, ""), without_members("Kit", 11, &list("properties", &[typed("club", "Club")]))]);
    assert_eq!(chain.declared(), answer);
}
