//! What a link is bound to by its own scope, and which local methods a bare call reaches.

use super::*;
use crate::tests::{call, class, classes, fields, function, functions, list, method, params, typed, TYPE_KEYS};
use model::Confidence::Inferred;
use model::Num;
use model::SymbolLinkStrategy::Injection;

/// The place of an instance that holds a method.
fn local([line, column, end, end_column]: [u32; 4]) -> String {
    format!(r#""localTo":{{"line":{line},"column":{column},"endLine":{end},"endColumn":{end_column}}}"#)
}

#[test]
fn a_link_that_was_declared_keeps_its_line() {
    let holds = classes(&[class("Club", [1, 9], &[method("play", 2), method("play", 3), method("stop", 4)], "")]);
    let made = [("Club.play", 3), ("Club.stop", 4)];
    let made = made.map(|(symbol, line)| row(("Club.java", "start", 20), "play", ("Club.java", symbol, line)).with(|link| link.declared = true));
    asked(java(r#""calls":{}"#, &[("Club.java", &holds)]), &made, |picking, links| {
        links.iter().for_each(|link| picking.visit(*link).unwrap());
        assert_eq!([0, 1].map(|at| rest(picking, links[at])), ["Club.java Club.play:3 chosen touched", "Club.java Club.stop:4 chosen"]);
    });
}

#[test]
fn a_function_of_one_scope_is_told_by_its_line_and_its_column() {
    let one = [1, 2, 5, 3];
    let holds = functions(&[
        function("total", [2, 2], &fields(&[&local(one), r#""column":7"#])),
        function("total", [12, 12], &local(one)),
        function("total", [22, 22], ""),
    ]);
    let to = |line| row(("club.java", "play", 4), "total", ("club.java", "total", line));
    let made = [to(2).with(|link| link.target_column = Num::new(7)), to(2).with(|link| link.target_column = Num::new(9)), to(2), to(12), to(22)];
    asked(java(r#""calls":{}"#, &[("club.java", &holds)]), &made, |picking, links| {
        let of = |at: usize| picking.is_bound_to_scope(links[at], &picking.link(links[at]));
        assert_eq!(of(0), (true, true));
        assert_eq!(of(1), (false, true), "another column");
        assert_eq!(of(2), (false, true), "without a column it came by the name");
        assert_eq!((of(3), of(4)), ((true, true), (false, false)));
        picking.visit(links[0]).unwrap();
        assert_eq!(rest(picking, links[0]), "club.java total:2 chosen touched", "the nesting answered it for certain");
    });
}

/// A `Club` whose `make` holds two instances with a `convert` each, beside its own one, over a `Base` that has one as well.
fn holding(own: &str) -> String {
    let kit = params(&[typed("kit", "Kit")]);
    let methods = [
        function("make", [2, 20], ""),
        function("convert", [6, 7], &fields(&[&kit, &local([5, 10, 8, 4])])),
        function("convert", [12, 13], &fields(&[&kit, &local([11, 10, 14, 4])])),
    ];
    let methods: Vec<String> = methods.into_iter().chain((!own.is_empty()).then(|| own.to_string())).collect();
    let base = class("Base", [40, 45], &[function("convert", [41, 41], &kit)], "");
    let calls = [5, 7, 8, 9, 13].map(|line| call("convert", line, r#""argCount":1"#));
    let play = function("Club.make", [2, 20], &list("calls", &calls));
    fields(&[&functions(&[play]), &classes(&[class("Club", [1, 30], &methods, r#""extends":"Base""#), base])])
}

const LOCAL: &str = r#""calls":{"enclosedMethodsAreLocal":true}"#;

#[test]
fn a_bare_call_reaches_a_local_method_from_inside_its_instance_alone() {
    let own = holding(&method("convert", 25));
    let from = |line| row(("Club.java", "Club.make", line), "convert", ("Club.java", "Club.convert", 25));
    let on = [
        |link: &mut Link| link.source_column = Num::new(3),
        |link: &mut Link| link.source_column = Num::new(4),
        |link: &mut Link| link.source_column = Num::new(12),
    ];
    let made = [from(7).with(on[0]), from(13), from(9), from(5).with(on[1]), from(5).with(on[2]), from(8).with(on[1]), from(8).with(on[0])];
    asked(java(LOCAL, &[("Club.java", &own)]), &made, |picking, links| {
        let of = |at: usize| {
            let kept = picking.in_reach_of_scope(links[at], false, &group_of(picking, links[at])).unwrap().map(|list: Group| lines_of(picking, &list));
            (kept.unwrap_or_default(), rest(picking, links[at]))
        };
        let on = |line: u32| (vec![line], format!("Club.java Club.convert:{line} chosen touched"));
        assert_eq!((of(0), of(1), of(2)), (on(6), on(12), on(25)));
        assert_eq!((of(3), of(4)), (on(25), on(6)), "the columns decide on the first line");
        assert_eq!((of(5), of(6)), (on(25), on(6)), "and on the last");
    });
}

#[test]
fn a_bare_call_with_no_method_in_reach_is_one_of_a_supertype_or_of_none() {
    let holds = holding("");
    let made = [row(("Club.java", "Club.make", 9), "convert", ("Club.java", "Club.convert", 6))];
    let left = rests(java(LOCAL, &[("Club.java", &holds)]), &made);
    assert_eq!(left, ["Club.java Base.convert:41 Inheritance"]);
    let alone = holds.replace(r#""extends":"Base""#, r#""extends":"Store""#);
    assert!(rests(java(LOCAL, &[("Club.java", &alone)]), &made).is_empty(), "nothing above it has the name");
}

#[test]
fn a_name_is_bare_where_nothing_else_stands_in_it() {
    let holds = holding("");
    let lone = holds.replacen(r#""name":"convert","line":12"#, r#""name":"revert","line":12"#, 1);
    let made = ["convert", "gate.convert"].map(|name| row(("Club.java", "Club.make", 25), name, ("Club.java", "Club.convert", 6)));
    asked(java(LOCAL, &[("Club.java", &lone)]), &made, |picking, links| {
        links.iter().for_each(|link| picking.visit(*link).unwrap());
        let of = [0, 1].map(|at| rest(picking, links[at]));
        assert_eq!(of, ["Club.java Base.convert:41 Inheritance", "Club.java Club.convert:6"], "a path is not asked where it stands");
    });
}

/// `Club.play` with one parameter, `Base.play` with two, calls with one to three arguments from line 21 on.
fn counted(base: &str) -> String {
    let play = |line: u32, count: usize| function("play", [line, line], &params(&vec![typed("kit", "Kit"); count]));
    let calls = [21, 22, 23].map(|line| call("club.play", line, &format!(r#""argCount":{}"#, line - 20)));
    let start = function("start", [20, 30], &list("calls", &calls));
    fields(&[&functions(&[start]), &classes(&[class("Club", [1, 9], &[play(2, 1)], base), class("Base", [11, 19], &[play(12, 2)], "")])])
}

const STRICT: &str = r#""calls":{"strictArity":true}"#;

#[test]
fn a_count_that_the_class_does_not_take_is_one_of_a_supertype_or_of_none() {
    let direct = [21, 22, 23].map(|line| row(("Club.java", "start", line), "club.play", ("Club.java", "Club.play", 2)));
    let made = direct.map(|row| row.by(Injection));
    let holds = counted(r#""extends":"Base""#);
    assert_eq!(rests(java(STRICT, &[("Club.java", &holds)]), &made), ["Club.java Club.play:2 Injection", "Club.java Base.play:12 Inheritance"]);
    let left = rests(java(STRICT, &[("Club.java", &holds)]), &direct);
    assert_eq!(left, ["Club.java Club.play:2"], "the type of the receiver is not known");
    let hides = r#""calls":{"strictArity":true,"hidesInheritedOverloads":true}"#;
    assert_eq!(rests(java(hides, &[("Club.java", &holds)]), &made).len(), 1, "the class that has the name ends the search");
}

#[test]
fn a_link_onto_an_overload_that_moves_is_at_most_inferred() {
    let holds = counted(r#""extends":"Base""#);
    let made = [row(("Club.java", "start", 22), "club.play", ("Club.java", "Club.play", 2)).by(Injection)];
    asked(Given { hooks: &Hooks { calls: &TYPE_KEYS, ..Hooks::NONE }, ..java(STRICT, &[("Club.java", &holds)]) }, &made, |picking, links| {
        picking.visit(links[0]).unwrap();
        assert_eq!(picking.link(links[0]).confidence, Some(Inferred));
        assert!(!picking.climb_to_supertype(links[0], crate::tail::overloads::picks::climb::Taken::default()).unwrap(), "a link climbs once");
    });
}
