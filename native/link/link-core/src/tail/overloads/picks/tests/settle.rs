//! What the counts and the arguments of a call leave of a group, and where the link rests on it.

use super::*;
use crate::tests::{call, class, classes, fields, function, functions, list, param, params, typed, TYPE_KEYS};
use model::SymbolLinkRelation::{Instantiates, Reference};
use model::SymbolLinkStrategy::{Constructor, Inheritance, Injection, InterfaceRedirect};

const KEYED: Hooks = Hooks { calls: &TYPE_KEYS, ..Hooks::NONE };
const KEYS: &str = r#""calls":{"strictArity":true,"has":{"overloadTypeKey":true}}"#;

fn play(name: &str, line: u32, types: &[&str], more: &str) -> String {
    let taken: Vec<String> = types.iter().map(|of| typed("kit", of)).collect();
    function(name, [line, line], &fields(&[&params(&taken), more]))
}

/// A `start` that makes these calls from line 81 on, each with the kinds of its arguments.
fn start(made: &[(&str, &[&str])]) -> String {
    let passed = |kinds: &[&str]| format!(r#""argCount":{},"argKinds":{kinds:?}"#, kinds.len());
    let calls: Vec<String> = (81..).zip(made).map(|(line, (name, kinds))| call(name, line, &passed(kinds))).collect();
    functions(&[function("start", [80, 99], &list("calls", &calls))])
}

fn strict<'a>(language: &'a str, files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language, hooks: &KEYED, loaded: KEYS, files, ..Given::default() }
}

/// Where the links of `start` in `Main.java` rest, among classes of `Club.java`.
fn java_rests(of_club: &[String], made: &[(&str, &[&str])], rows: &[Row]) -> Vec<String> {
    let (holds, main) = (classes(of_club), start(made));
    rests(strict("java", &[("Club.java", &holds), ("Main.java", &main)]), rows)
}

fn onto<'a>(line: u32, name: &'a str, symbol: &'a str, target: u32) -> Row<'a> {
    row(("Main.java", "start", line), name, ("Club.java", symbol, target))
}

#[test]
fn a_count_that_no_overload_takes_leaves_the_class() {
    let own = [play("play", 2, &["Kit"], ""), play("play", 3, &["Kit", "Kit"], "")];
    let base = class("Base", [11, 19], &[play("play", 12, &["Kit", "Kit", "Kit"], "")], "");
    let of_club = [class("Club", [1, 9], &own, r#""extends":"Base""#), base];
    let made: [(&str, &[&str]); 4] = [("club.play", &["Kit", "Kit", "Kit"]), ("club.play", &[""; 4]), ("club.play", &["Kit", "Kit"]), ("club.play", &[])];
    let rows = [81, 82, 83, 84].map(|line| onto(line, "club.play", "Club.play", 2).by(Injection));
    assert_eq!(java_rests(&of_club, &made, &rows), ["Club.java Base.play:12 Inheritance", "Club.java Club.play:3 Injection chosen"]);
}

#[test]
fn a_redirect_runs_what_has_the_parameters_of_the_interface() {
    let plays = class(
        "Plays",
        [1, 9],
        &[function("play", [2, 2], &params(&[typed("kit", "Kit"), param("at", r#""type":"int","optional":true"#)]))],
        r#""kind":"interface""#,
    );
    let own = [play("play", 12, &["Kit", "Kit"], ""), play("play", 13, &["Kit", "int"], "")];
    let of_club = [plays, class("Club", [11, 19], &own, r#""implements":["Plays"]"#)];
    let made: [(&str, &[&str]); 1] = [("plays.play", &["Kit"])];
    let of = |rule| java_rests(&of_club, &made, &[onto(81, "plays.play", "Club.play", 12).by(rule)]);
    assert_eq!(of(InterfaceRedirect), ["Club.java Club.play:13 InterfaceRedirect chosen"]);
    assert_eq!(of(Injection), ["Club.java Plays.play:2 Inheritance"]);
}

#[test]
fn a_link_onto_a_class_goes_to_the_constructor_that_the_arguments_choose() {
    let own = [play("Club", 2, &["Kit"], ""), play("Club", 3, &["Badge", "Kit"], "")];
    let of_club = [class("Club", [1, 9], &own, ""), class("Cup", [11, 19], &[play("Cup", 12, &["Kit"], "")], "")];
    let made: [(&str, &[&str]); 4] = [("Club", &["Badge", "Kit"]), ("Club", &["Kit"]), ("Club", &["Kit"; 3]), ("Cup", &["Kit"])];
    let build = |line, name, target| onto(line, name, name, target).with(|link| link.relation = Instantiates);
    let rows =
        [build(81, "Club", 1), build(82, "Club", 1), build(83, "Club", 1), build(84, "Cup", 11), build(81, "Club", 1).with(|link| link.relation = Reference)];
    assert_eq!(
        java_rests(&of_club, &made, &rows),
        [
            "Club.java Club.Club:3 Constructor chosen",
            "Club.java Club.Club:2 Constructor chosen",
            "Club.java Club:1",
            "Club.java Cup.Cup:12 Constructor chosen",
            "Club.java Club:1",
        ],
        "none takes three, and a reference builds nothing"
    );
}

#[test]
fn a_construction_that_no_constructor_takes_may_be_one_of_the_class_all_the_same() {
    let of = |name| {
        let of_club = [class("Club", [1, 9], &[play("init", 2, &["Kit"], ""), play("init", 3, &["Badge"], "")], "")];
        java_rests(&of_club, &[(name, &["Kit", "Kit"])], &[onto(81, name, "Club.init", 2).by(Constructor)])
    };
    assert_eq!(of("Club.init"), ["Club.java Club:1 Constructor"], "it may run one that the class inherits");
    assert_eq!(of("Club"), [""; 0], "a namesake is built");
}

#[test]
fn a_tie_rests_where_the_link_is_or_on_the_first_one() {
    let own = [play("play", 2, &["Kit"], ""), play("play", 3, &["Badge"], ""), play("play", 4, &["Kit", "Kit"], "")];
    let of_club = [class("Club", [1, 9], &own, "")];
    let made: [(&str, &[&str]); 1] = [("club.play", &["?"])];
    let rows = [2, 3, 4].map(|target| onto(81, "club.play", "Club.play", target));
    assert_eq!(java_rests(&of_club, &made, &rows), ["Club.java Club.play:2 of 2", "Club.java Club.play:3 of 2", "Club.java Club.play:2 of 2"]);
}

#[test]
fn a_tie_does_not_rest_on_the_overload_that_makes_the_call() {
    let calls = list("calls", &[call("play", 5, r#""argCount":1,"argKinds":["?"]"#)]);
    let own = [function("play", [2, 6], &fields(&[&params(&[typed("kits", "Kits")]), &calls])), play("play", 7, &["Kit"], ""), play("play", 8, &["Badge"], "")];
    let holds = classes(&[class("Club", [1, 9], &own, "")]);
    let files = [("Club.java", holds.as_str())];
    let rows = [row(("Club.java", "Club.play", 5), "play", ("Club.java", "Club.play", 2))];
    let of = |stated| rests(Given { stated, ..strict("java", &files) }, &rows);
    assert_eq!(of(""), ["Club.java Club.play:2 of 3"]);
    assert_eq!(of(r#""overloadsDelegate":true"#), ["Club.java Club.play:7 of 3"], "where they forward to each other");
}

#[test]
fn a_method_inside_another_one_gives_way_to_a_member() {
    let inner = play("play", 4, &["Badge"], "");
    let own = [function("open", [2, 6], ""), play("play", 3, &["Cup"], ""), inner, play("play", 7, &["Kit"], ""), play("play", 8, &["Boot"], "")];
    let made: [(&str, &[&str]); 1] = [("club.play", &["?"])];
    let of = |rule| java_rests(&[class("Club", [1, 9], &own, "")], &made, &[onto(81, "club.play", "Club.play", 3).by(rule)]);
    assert_eq!(of(Injection), ["Club.java Club.play:7 Injection of 2"]);
    assert_eq!(of(Inheritance), ["Club.java Club.play:3 Inheritance of 4"]);
}

/// Types have keys, in a language that copies a value of a class with no constructor of it.
const COPYING: &str = r#""calls":{"implicitCopies":true,"has":{"overloadTypeKey":true}}"#;

#[test]
fn a_construction_from_a_value_of_the_class_is_the_class() {
    let made: [(&str, &[&str]); 2] = [("Club", &["Club"]), ("Club", &["Kit"])];
    let of = |loaded, own: &[String]| {
        let (holds, main) = (classes(&[class("Club", [1, 9], own, "")]), start(&made));
        let files = [("Club.java", holds.as_str()), ("Main.java", main.as_str())];
        rests(Given { loaded, ..strict("java", &files) }, &[81, 82].map(|line| onto(line, "Club", "Club.Club", 2).by(Constructor)))
    };
    let one = [play("Club", 2, &["Kit"], "")];
    let two = [play("Club", 2, &["Kit"], ""), play("Club", 3, &["Badge"], "")];
    assert_eq!(of(COPYING, &one), ["Club.java Club:1 Constructor", "Club.java Club.Club:2 Constructor"]);
    assert_eq!(of(COPYING, &two), ["Club.java Club:1 Constructor", "Club.java Club.Club:2 Constructor chosen"]);
    let keyed = r#""calls":{"has":{"overloadTypeKey":true}}"#;
    assert_eq!(of(keyed, &one)[0], "Club.java Club.Club:2 Constructor", "no value is copied without a constructor");
}

#[test]
fn an_overload_that_hands_a_parameter_on_converted_does_not_call_itself() {
    let of = |kind: &str| {
        let calls = list("calls", &[call("play", 5, &format!(r#""argCount":1,"argKinds":[{kind:?}]"#))]);
        let own =
            [function("play", [2, 6], &fields(&[&params(&[typed("kits", "Kits")]), &calls])), play("play", 7, &["Kit"], ""), play("play", 8, &["Badge"], "")];
        let holds = classes(&[class("Club", [1, 9], &own, "")]);
        rests(strict("java", &[("Club.java", &holds)]), &[row(("Club.java", "Club.play", 5), "play", ("Club.java", "Club.play", 2))])
    };
    assert_eq!(of(".kits.first"), ["Club.java Club.play:7 of 2"]);
    assert_eq!(of(".cups.first"), ["Club.java Club.play:2 of 3"], "it hands on something else");
}

/// The place of the scope whose own function it is.
const LOCAL: &str = r#""localTo":{"line":1,"column":1,"endLine":9,"endColumn":2}"#;

#[test]
fn a_tie_leaves_the_line_that_the_scope_chose() {
    let of = |more: &str| {
        let holds = functions(&[play("play", 2, &["Kit"], ""), play("play", 3, &["Badge"], ""), play("play", 4, &["Kit", "Kit"], more)]);
        let main = start(&[("play", &["?"])]);
        let files = [("Club.java", holds.as_str()), ("Main.java", main.as_str())];
        asked(strict("java", &files), &[onto(81, "play", "play", 4).by(InterfaceRedirect)], |picking, links| {
            picking.visit(links[0]).unwrap();
            let is_kept = picking.picks.tied_redirects.borrow().contains(links[0]);
            (rest(picking, links[0]), is_kept)
        })
    };
    assert_eq!(of(""), ("Club.java play:2 InterfaceRedirect of 2 touched".to_string(), true));
    assert_eq!(of(LOCAL), ("Club.java play:4 InterfaceRedirect of 2 touched".to_string(), false));
}

#[test]
fn a_copy_leaves_the_constructor_that_the_scope_chose() {
    let of = |more: &str| {
        let own = [play("Club", 2, &["Kit"], ""), play("Club", 3, &["Badge"], "")];
        let holds = fields(&[&functions(&[play("Club.Club", 2, &["Kit"], more)]), &classes(&[class("Club", [1, 9], &own, "")])]);
        let main = start(&[("Club", &["Club"])]);
        let files = [("Club.java", holds.as_str()), ("Main.java", main.as_str())];
        rests(Given { loaded: COPYING, ..strict("java", &files) }, &[onto(81, "Club", "Club.Club", 2).by(Constructor)])
    };
    assert_eq!(of(""), ["Club.java Club:1 Constructor"]);
    assert_eq!(of(LOCAL), ["Club.java Club.Club:2 Constructor"]);
}
