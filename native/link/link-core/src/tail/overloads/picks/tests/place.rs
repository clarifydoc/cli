//! What the place and the receiver of a call leave of a group.

use super::*;
use crate::tests::{call, calls, class, classes, fields, function, functions, list, method, param, params, typed, PATH_HOOKS};
use model::SymbolLinkStrategy::{ClassName, InterfaceFanout, InterfaceRedirect, ValueFlow};

const CLASS: &str = r#""classLevel":true"#;
const PRIVATE: &str = r#""visibility":"private""#;

/// What the place of the link leaves, by the lines, whether it came from a hidden overload, and where the link is then.
fn left(picking: &Picking, link: LinkId, scoped: bool) -> (Vec<u32>, bool, String) {
    let (list, off_hidden) = picking.left_by_place(link, scoped, group_of(picking, link)).unwrap().expect("an overload is left");
    (lines_of(picking, &list), off_hidden, rest(picking, link))
}

/// Two classes `Builder` of one file, each with two `build`; the second stands in `play`, unless it is told otherwise.
fn builders(local: bool, more: &str) -> String {
    let builder = |line: u32| class("Builder", [line, line + 4], &[method("build", line + 1), method("build", line + 2)], "");
    let play = function("play", [if local { 9 } else { 19 }, 20], &list("calls", &[call("Builder.build", 18, "")]));
    fields(&[&functions(&[play]), &classes(&[builder(1), builder(10)]), more])
}

#[test]
fn a_path_of_owners_names_one_of_two_classes_of_one_name() {
    let holds = builders(false, "");
    let made = ["Right.Builder.build", "Builder.build"].map(|name| row(("Kit.java", "play", 18), name, ("Kit.java", "Builder.build", 12)).by(ClassName));
    asked(java(r#""calls":{}"#, &[("Kit.java", &holds)]), &made, |picking, links| {
        assert_eq!(left(picking, links[0], false).0, [11, 12]);
        assert_eq!(left(picking, links[1], false).0, [2, 3, 11, 12], "a shorter path may name the wrong one");
    });
}

#[test]
fn a_class_that_a_function_holds_is_seen_from_inside_that_alone() {
    let holds = builders(true, "");
    let from = |line, to| row(("Kit.java", "play", line), "build", ("Kit.java", "Builder.build", to));
    let made = [from(18, 11), from(18, 2), from(30, 2), from(30, 11)];
    asked(java(r#""calls":{}"#, &[("Kit.java", &holds)]), &made, |picking, links| {
        let of = |at: usize| left(picking, links[at], false).0;
        assert_eq!(of(0), [11, 12], "inside of the function its own class is meant");
        assert_eq!(of(1), [2, 3, 11, 12], "the link took the other one, which may be wrong");
        assert_eq!((of(2), of(3)), (vec![2, 3], vec![11, 12]), "from outside the other one is no candidate");
    });
}

#[test]
fn a_twin_that_an_earlier_rule_settled_leaves_its_own() {
    let holds = builders(false, "");
    let made = [row(("Kit.java", "play", 18), "build", ("Kit.java", "Builder.build", 11))];
    asked(java(r#""calls":{}"#, &[("Kit.java", &holds)]), &made, |picking, links| {
        assert_eq!(left(picking, links[0], false).0, [2, 3, 11, 12]);
        let file = picking.cx.file_of("Kit.java");
        let key = crate::calls::TwinKey { call: (file, 18), class: (file, 11) };
        picking.cx.caches.calls.settled_twins.borrow_mut().insert(key, ());
        assert_eq!(left(picking, links[0], false).0, [11, 12]);
    });
}

/// `Club.create` twice: of the instance on line 3, of the class object on lines 5 and 6.
fn sides(source: &str) -> String {
    let created =
        [method("create", 3), function("create", [5, 5], CLASS), function("create", [6, 6], CLASS), function("open", [8, 9], CLASS), method("play", 10)];
    fields(&[&classes(&[class("Club", [1, 12], &created, "")]), source])
}

#[test]
fn the_side_of_a_call_leaves_the_members_of_the_class_object_or_those_of_an_instance() {
    let built = functions(&[function("start", [20, 30], &calls("Club.create", 25, r#""argCount":0,"constructedReceiver":true"#))]);
    let holds = sides(&built);
    let from = |symbol, line, name, to| row(("Club.java", symbol, line), name, ("Club.java", "Club.create", to));
    let made = [
        from("start", 21, "Club.create", 3),
        from("start", 25, "Club.create", 5),
        from("Club.open", 9, "create", 3),
        from("Club.play", 10, "self.create", 3),
        from("start", 22, "club.create", 6),
        from("start", 22, "club.create", 3),
        from("start", 22, "Mine.create", 3),
    ];
    let files = [("Club.java", holds.as_str())];
    let given = Given { stated: r#""selfReceivers":["Mine"]"#, ..java(r#""calls":{}"#, &files) };
    asked(given, &made, |picking, links| {
        let of = |at: usize| left(picking, links[at], false);
        assert_eq!((of(0).0, of(0).2), (vec![5, 6], "Club.java Club.create:6 touched".to_string()), "the member that the class object keeps under the name");
        assert_eq!((of(1).0, of(1).2), (vec![3], "Club.java Club.create:3 touched".to_string()), "a value that is built on the spot");
        assert_eq!(of(2).0, [5, 6], "a caller on the class");
        assert_eq!(of(3).0, [3], "the caller's own instance");
        assert_eq!((of(4).0, of(4).2), (vec![5, 6], "Club.java Club.create:6 touched".to_string()), "the link rests on that side");
        assert_eq!(of(5).0, [3], "a value");
        assert_eq!(of(6).0, [5, 6], "the word of the language for the caller's class");
    });
}

#[test]
fn a_scope_that_chose_the_line_keeps_it() {
    let holds = sides("");
    let made = [row(("Club.java", "start", 21), "Club.create", ("Club.java", "Club.create", 3))];
    asked(java(r#""calls":{}"#, &[("Club.java", &holds)]), &made, |picking, links| {
        assert_eq!((left(picking, links[0], true).0, picking.line_of(links[0])), (vec![5, 6], Line::of(3)));
    });
}

#[test]
fn a_private_overload_is_seen_in_its_class_alone() {
    let gate = |visible: &[u32]| {
        let methods: Vec<String> = [2, 3, 4].map(|line| function("open", [line, line], if visible.contains(&line) { "" } else { PRIVATE })).into();
        classes(&[class("Gate", [1, 9], &methods, "")])
    };
    let (two, one, none) = (gate(&[3, 4]), gate(&[3]), gate(&[]));
    let part = classes(&[class("Gate", [1, 9], &[], "")]);
    let files = [("Two.java", two.as_str()), ("One.java", &one), ("None.java", &none), ("Part.java", &part), ("Main.java", "")];
    let from = |file, symbol, to| row((file, symbol, 5), "gate.open", (to, "Gate.open", 2));
    let made = [
        from("Main.java", "play", "Two.java"),
        from("Main.java", "play", "One.java"),
        from("Main.java", "play", "None.java"),
        from("Part.java", "play", "Two.java"),
        from("Main.java", "Gate.close", "Two.java"),
        from("Main.java", "play", "Two.java").by(ValueFlow),
        from("Two.java", "play", "Two.java"),
    ];
    asked(java(r#""calls":{}"#, &files), &made, |picking, links| {
        let of = |at: usize| left(picking, links[at], false);
        assert_eq!(of(0), (vec![3, 4], true, "Two.java Gate.open:3".into()), "a tie of those that it sees");
        assert_eq!(of(1), (vec![3], false, "One.java Gate.open:3 touched".into()), "the one that it sees is meant");
        assert_eq!(of(2), (vec![2, 3, 4], false, "None.java Gate.open:2".into()));
        for at in 3..=6 {
            assert_eq!((of(at).0, of(at).1), (vec![2, 3, 4], false), "link {at} sees them all");
        }
    });
}

#[test]
fn the_owner_of_a_member_named_with_its_parameters_stands_before_its_own_name() {
    let open = |line| function("open(Club.Ticket)", [line, line], PRIVATE);
    let holds = classes(&[class("Gate", [1, 9], &[open(2), open(3)], "")]);
    let from = |symbol| row(("Main.java", symbol, 5), "gate.open", ("Gate.java", "Gate.open(Club.Ticket)", 2));
    let made = [from("Gate.close"), from("play")];
    asked(java(r#""calls":{}"#, &[("Gate.java", &holds), ("Main.java", "")]), &made, |picking, links| {
        assert_eq!([0, 1].map(|at| picking.is_hidden_from(&picking.link(links[at]))), [false, true]);
    });
}

/// A `Shelf` with these lines of `put(Kit)`, `above` it, and `Rack.put` on lines 12, 13 and 14, the last with two parameters.
fn shelf(lines: &[u32], above: &str, rack: &str) -> String {
    let put = |line: u32, count: usize| function("put", [line, line], &params(&vec![typed("kit", "Kit"); count]));
    let shelf: Vec<String> = lines.iter().map(|line| put(*line, 1)).collect();
    let shelf = class("Shelf", [1, 9], &shelf, &fields(&[r#""kind":"interface""#, above]));
    let play = function("play", [20, 30], &list("calls", &[call("shelf.put", 25, r#""argCount":1"#), call("shelf.put", 26, r#""argCount":2"#)]));
    fields(&[&functions(&[play]), &classes(&[shelf, class("Rack", [11, 19], &[put(12, 1), put(13, 1), put(14, 2)], rack)])])
}

fn redirected(calls: &str, holds: &str, fans: &[(u32, u32)], line: u32) -> Vec<u32> {
    let fan = |(from, to): &(u32, u32)| row(("Shelf.java", "Shelf.put", *from), "put", ("Shelf.java", "Rack.put", *to)).by(InterfaceFanout);
    let through = row(("Shelf.java", "play", line), "shelf.put", ("Shelf.java", "Rack.put", 14)).by(InterfaceRedirect);
    let made: Vec<Row> = [through].into_iter().chain(fans.iter().map(fan)).collect();
    asked(java(calls, &[("Shelf.java", holds)]), &made, |picking, links| left(picking, links[0], false).0)
}

#[test]
fn a_call_through_an_interface_means_an_overload_that_the_interface_declares() {
    let calls = r#""calls":{}"#;
    let holds = shelf(&[2], "", r#""implements":["Shelf"]"#);
    assert_eq!(redirected(calls, &holds, &[(2, 13)], 25), [13]);
    assert_eq!(redirected(calls, &holds, &[(2, 13)], 26), [12, 13, 14], "it takes one argument, and the call passes two");
    assert_eq!(redirected(calls, &holds, &[], 25), [12, 13, 14], "nothing is known of the interface");
    assert_eq!(redirected(r#""calls":{"overloadsChosenAtRuntime":true}"#, &holds, &[(2, 13)], 25), [12, 13, 14]);
}

#[test]
fn an_interface_may_reach_an_overload_that_no_link_tells_of() {
    let calls = r#""calls":{}"#;
    let missing = shelf(&[2, 3], "", r#""implements":["Shelf"]"#);
    assert_eq!(redirected(calls, &missing, &[(2, 13)], 25), [12, 13, 14], "a method of it has no link");
    assert_eq!(redirected(calls, &missing, &[(2, 13), (3, 12)], 25), [12, 13]);
    let open = shelf(&[2], r#""extends":"Collection""#, r#""implements":["Shelf"]"#);
    assert_eq!(redirected(calls, &open, &[(2, 13)], 25), [12, 13, 14], "a library declares what is above it");
    let base = fields(&[&shelf(&[2], "", r#""extends":"Store","implements":["Shelf"]"#)
        .replace(r#""classes":["#, r#""classes":[{"name":"Store","line":40,"endLine":45,"methods":[{"name":"put","line":41,"endLine":41}]},"#)]);
    assert_eq!(redirected(calls, &base, &[(2, 13)], 25), [12, 13, 14], "a superclass declares the name too");
}

#[test]
fn a_property_whose_value_takes_no_call_is_no_candidate() {
    let applied = r#""calls":{"resultApplication":{"members":[]}}"#;
    let property = |line: u32, of: &str| function("name", [line, line], &format!(r#""property":true,"returnType":"{of}""#));
    let taken = function("name", [4, 4], &params(&[param("of", "")]));
    let play = functions(&[function("play", [20, 30], &list("calls", &[call("club.name", 25, "")]))]);
    let holds = fields(&[&play, &classes(&[class("Club", [1, 9], &[property(2, "String"), taken], "")])]);
    let of = row(("Club.java", "play", 25), "club.name", ("Club.java", "Club.name", 2));
    let made = [of, of.by(ValueFlow)];
    asked(java(applied, &[("Club.java", &holds)]), &made, |picking, links| {
        let kept = left(picking, links[1], false).0;
        assert_eq!(kept, [2, 4], "a value that is handed on is not called by the name");
    });
    asked(Given { hooks: &PATH_HOOKS, ..java(r#""calls":{}"#, &[("Club.java", &holds)]) }, &made, |picking, links| {
        assert_eq!(left(picking, links[0], false).0, [2, 4], "a language that hands no list to a result");
    });
}
