//! The namespaces around a call, and what opens another one for it.

use super::*;
use crate::tests::{call, class, classes, fields, function, functions, import, list, params, typed, BY_PATH, PATH_HOOKS, SEES_INCLUDED, TYPE_KEYS};
use model::Language;

const LOOKS_UP: &str = r#""calls":{"argumentDependentLookup":true,"has":{"overloadTypeKey":true}}"#;
const ONE: &str = r#""argCount":1"#;

fn space(of: &str) -> String {
    format!(r#""namespace":"{of}""#)
}

/// A `rank` of a namespace, or of none.
fn rank(line: u32, namespace: &str, kit: &str) -> String {
    let own = if namespace.is_empty() { String::new() } else { space(namespace) };
    function("rank", [line, line], &fields(&[&params(&[typed("kit", kit)]), &own]))
}

/// A function `start` that makes these calls from line 81 on.
fn start(more: &str, made: &[(&str, &str)]) -> String {
    let calls: Vec<String> = (81..).zip(made).map(|(line, (name, more))| call(name, line, more)).collect();
    function("start", [80, 99], &fields(&[more, &list("calls", &calls)]))
}

/// The same with calls on one line.
fn at_once(more: &str, made: &[(&str, &str)]) -> String {
    let calls: Vec<String> = made.iter().map(|(name, more)| call(name, 81, more)).collect();
    function("start", [80, 99], &fields(&[more, &list("calls", &calls)]))
}

fn to_rank(line: u32, name: &str, target: u32) -> Row<'_> {
    row(("a.cpp", "start", line), name, ("a.cpp", "rank", target))
}

const TYPED_PATHS: Hooks = Hooks { calls: &TYPE_KEYS, ..PATH_HOOKS };

fn cpp<T>(holds: &str, rows: &[Row], ask: impl FnOnce(&Picking, &[LinkId]) -> T) -> T {
    let stated = fields(&[BY_PATH, SEES_INCLUDED]);
    asked(Given { language: "cpp", hooks: &TYPED_PATHS, stated: &stated, loaded: LOOKS_UP, files: &[("a.cpp", holds)], ..Given::default() }, rows, ask)
}

fn four_ranks() -> [String; 4] {
    [rank(2, "league", "Kit"), rank(4, "away", "Kit"), rank(6, "", "Kit"), rank(8, "league::cup", "Kit")]
}

#[test]
fn a_call_that_writes_a_namespace_means_the_functions_of_that() {
    let written = |path: &str| format!(r#""namespaceQualified":"{path}""#);
    let (away, cup, lost) = (written("away"), written("cup"), written("lost"));
    let made = [
        ("rank", ""),
        ("rank", away.as_str()),
        ("rank", r#""globalScope":true"#),
        ("league.rank", r#""receiverType":"league""#),
        ("rank", &cup),
        ("rank", &lost),
    ];
    let mut all = four_ranks().to_vec();
    all.extend([rank(10, "youth::cup", "Kit"), start("", &made)]);
    let rows = [
        to_rank(81, "rank", 2),
        to_rank(82, "rank", 2),
        to_rank(83, "rank", 2),
        to_rank(84, "league.rank", 2),
        to_rank(85, "rank", 8),
        to_rank(85, "rank", 10),
        to_rank(85, "rank", 2),
        to_rank(86, "rank", 4),
        to_rank(90, "rank", 4),
        row(("a.cpp", "start", 82), "rank", ("a.cpp", "Club.rank", 2)),
    ];
    cpp(&functions(&all), &rows, |picking, links| {
        let list = group_of(picking, links[0]);
        let of = |at: usize| picking.through_written_namespace(links[at], &list).unwrap().map(|list| lines_of(picking, &list));
        assert_eq!([of(0), of(8), of(9)], [None, None, None], "it writes none, no call is known, or the link is onto a method");
        assert_eq!([of(1), of(2), of(3)], [Some(vec![4]), Some(vec![6]), Some(vec![2])]);
        assert_eq!([of(4), of(5), of(6)], [Some(vec![8]), Some(vec![10]), Some(vec![8, 10])], "of two that fit, the one that the link rests in");
        assert_eq!(of(7), Some(vec![4]), "none fits, so the link keeps its namespace");
        assert!(picking.through_written_namespace(links[1], &list[..1]).unwrap().is_none(), "there is one namespace");
    });
}

#[test]
fn two_scopes_on_one_line_say_nothing_of_the_call() {
    let mut all = four_ranks().to_vec();
    all.push(at_once("", &[("rank", r#""globalScope":true"#), ("rank", "")]));
    cpp(&functions(&all), &[to_rank(81, "rank", 2)], |picking, links| {
        assert!(picking.through_written_namespace(links[0], &group_of(picking, links[0])).unwrap().is_none());
    });
}

/// The lines of the overloads that a bare call in `start` keeps, and of those it may rest on, for a link on line `to`.
fn nearest(functions_of: &[String], more: &str, to: u32) -> Option<(Vec<u32>, Vec<u32>)> {
    cpp(&fields(&[&functions(functions_of), more]), &[to_rank(81, "rank", to)], |picking, links| {
        let scope = picking.nearest_namespace(links[0], &group_of(picking, links[0])).unwrap();
        scope.map(|scope| (lines_of(picking, &scope.kept), lines_of(picking, &scope.rests)))
    })
}

fn ranks_of(kit: &str, start: String) -> Vec<String> {
    vec![rank(2, "league", kit), rank(4, "away", kit), rank(6, "", kit), start]
}

#[test]
fn a_bare_call_means_the_nearest_namespace_that_has_the_name() {
    let from = |more: &str, call_says: &str| ranks_of("int", start(more, &[("rank", call_says)]));
    let near = |more: &str| nearest(&from(more, ONE), "", 2);
    let only = |line: u32| Some((vec![line], vec![line]));
    assert_eq!([near(&space("league")), near(&space("league::cup")), near(&space("away::b")), near("")], [only(2), only(2), only(4), only(6)]);
    assert_eq!(near(r#""scopeNamespace":"away""#), only(4));
    let of_league = |call_says: &str| nearest(&from(&space("league"), call_says), "", 2);
    assert_eq!(of_league(r#""argCount":2"#), None, "it takes no such count");
    assert_eq!(of_league(r#""argCount":0,"argCountApproximate":true"#), only(2), "which is only read off the text");
    for scope in [r#""globalScope":true"#, r#""namespaceQualified":"away""#, r#""receiverType":"Kit""#, r#""receiverCut":true"#] {
        assert_eq!(of_league(&format!("{ONE},{scope}")), None, "{scope}");
    }
    let far = [rank(2, "league", "int"), rank(4, "away", "int"), start(&space("youth"), &[("rank", ONE)])];
    assert_eq!(nearest(&far, "", 2), None, "none around the call has the name");
}

#[test]
fn an_argument_may_bring_in_its_namespace() {
    let near = |kit: &str, to: u32, more: &str| nearest(&ranks_of(kit, start(&space("league"), &[("rank", ONE)])), more, to);
    assert_eq!(near("Kit", 4, ""), Some((vec![2, 4, 6], vec![2])), "the type of the argument is not known: it rests on the nearest");
    assert_eq!(near("Kit", 2, ""), None, "nothing is left out and the link rests where it may");
    let typed_away = classes(&[class("Badge", [20, 21], &[], &space("away"))]);
    assert_eq!(near("int", 2, &typed_away), Some((vec![2, 4], vec![2])), "a type of the namespace may convert");
    let uncalled = ranks_of("int", start(&space("league"), &[("rank", "")]));
    assert_eq!(nearest(&uncalled, "", 2), Some((vec![2], vec![2])), "of a call that is not counted the parameters say it");
    assert_eq!(nearest(&uncalled, &typed_away, 2), Some((vec![2, 4], vec![2])));
}

#[test]
fn a_using_opens_its_namespace_for_the_name() {
    let using = |source: &str, name: &str| list("imports", &[import(source, &format!(r#""specifiers":["{name}"]"#))]);
    let near = |more: &str, opened: &str| nearest(&ranks_of("int", start(more, &[("rank", ONE)])), opened, 6);
    let league = space("league");
    let both = |a, b| Some((vec![a, b], vec![a, b]));
    assert_eq!([near("", &using("away::rank", "rank")), near(&league, &using("::away::rank", "rank"))], [both(4, 6), both(2, 4)], "the name is brought in");
    assert_eq!(near("", &using("away::win", "win")), Some((vec![6], vec![6])));
    assert_eq!(near("", &using("away", "away")), both(4, 6), "the namespace is open");
    assert_eq!(near(&league, &using("away", "away")), Some((vec![2], vec![2])), "its names stand further out than the nearest one");
    let alias = |target: &str| fields(&[&using("aw", "aw"), &list("namespaceAliases", &[format!(r#"{{"name":"aw","target":"{target}","line":1}}"#)])]);
    assert_eq!(near("", &alias("away")), both(4, 6), "it is opened by another name");
    assert_eq!(near("", &alias("youth")), Some((vec![6], vec![6])));
}

#[test]
fn the_namespace_of_a_caller_is_the_one_that_its_alias_names() {
    let alias = list("namespaceAliases", &[r#"{"name":"lg","target":"league","line":1}"#.to_string()]);
    let inner = list("namespaceAliases", &[r#"{"name":"cp","target":"cup","line":1,"declaredIn":"league"}"#.to_string()]);
    let from = |written: &str, more: &str| nearest(&ranks_of("int", start(&space(written), &[("rank", ONE)])), more, 6);
    assert_eq!(from("lg", &alias), Some((vec![2], vec![2])));
    assert_eq!(from("league::cp", &inner), None, "an inner step is an alias");
    assert_eq!(from("league::cp", ""), Some((vec![2], vec![2])));
    let inline = format!(r#""inlineNamespaces":["league::v2"]"#);
    assert_eq!(from("league::v2", &inline), Some((vec![2], vec![2])));
}

#[test]
fn a_method_of_the_class_hides_the_functions_around_it() {
    let asks = |own: &str, above: &str, from: At<'static>| {
        let method = function("start", [31, 39], &list("calls", &[call("rank", 35, ONE)]));
        let methods = if own.is_empty() { vec![method] } else { vec![method, own.to_string()] };
        let club = class("Club", [30, 49], &methods, &fields(&[&space("league"), r#""extends":"Base""#]));
        let base = class("Base", [50, 59], &if above.is_empty() { vec![] } else { vec![above.to_string()] }, &space("league"));
        let holds = fields(&[&functions(&ranks_of("int", start("", &[]))), &classes(&[club, base])]);
        cpp(&holds, &[row(from, "rank", ("a.cpp", "rank", 6))], |picking, links| {
            picking.nearest_namespace(links[0], &group_of(picking, links[0])).unwrap().map(|scope| lines_of(picking, &scope.kept))
        })
    };
    let inside = ("a.cpp", "Club.start", 35);
    let friend = |line| function("rank", [line, line], r#""friend":true"#);
    assert_eq!(asks("", "", inside), Some(vec![2]), "the namespace of the class is that of the method");
    assert_eq!([asks(&rank(40, "", "int"), "", inside), asks("", &rank(51, "", "int"), inside)], [None, None]);
    assert_eq!(asks(&friend(40), &friend(51), inside), Some(vec![2]), "a friend is no member");
    assert_eq!(asks("", "", ("a.cpp", "Club.start", 45)), None, "the link is outside of what its caller spans");
}

#[test]
fn the_namespaces_of_a_type_are_its_own_and_those_above_it() {
    let base = class("Base", [20, 21], &[], &space("away"));
    let club = class("Club", [22, 23], &[], &fields(&[&space("league"), r#""extends":"Base""#]));
    let box_of = class("Box", [24, 25], &[], &fields(&[&space("league"), r#""typeParameterNames":["T"]"#]));
    let open = class("Open", [26, 27], &[], &fields(&[&space("league"), r#""extends":"Store""#]));
    let all = ranks_of("int", start("", &[]));
    cpp(&fields(&[&functions(&all), &classes(&[base, club, box_of, open])]), &[to_rank(81, "rank", 2)], |picking, links| {
        let of = picking.overload(group_of(picking, links[0])[0]);
        let ask = |kind: &str, namespace: &str| picking.is_of_namespace(kind, of, (Language::Cpp, picking.cx.name(namespace))).unwrap();
        assert_eq!(["league", "away", "youth"].map(|namespace| ask("Club", namespace)), [true, true, false]);
        assert_eq!(["league", "away"].map(|namespace| ask("Base*", namespace)), [false, true]);
        assert_eq!(["null", "->1", "int", "string*"].map(|kind| ask(kind, "away")), [false; 4], "a value is of no namespace");
        assert_eq!(["Box", "Open", "Lost"].map(|kind| ask(kind, "youth")), [true; 3], "a template, a type over a library's, one of no file may bring in any");
    });
}
