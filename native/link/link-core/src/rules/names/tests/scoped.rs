//! `scoped.rs`

use super::*;
use crate::tests::{call, class, function, list};

/// A `Club` with a kit, whose coach is a method, and what they are.
const LEAGUE: &str = r#""classes":[
    {"name":"Club","line":1,"endLine":9,"properties":[{"name":"kit","type":"Kit"}],"methods":[{"name":"coach","line":2,"endLine":3,"returnType":"Coach"}]},
    {"name":"Kit","line":11,"endLine":12},{"name":"Coach","line":14,"endLine":15}]"#;

fn locals(rows: &[String]) -> String {
    list("localTypes", rows)
}

fn params(rows: &[String]) -> String {
    list("params", rows)
}

fn local(name: &str, more: &str) -> String {
    named(name, &fields(&[r#""type":"""#, more]))
}

/// `play` of `user.x` on the lines 10 to 19, beside two functions that give a club and a kit.
fn playing(play: &str, more: &str) -> String {
    let gives = |name: &str, line: u32, class: &str| function(name, [line, line], &format!(r#""returnType":"{class}""#));
    fields(&[&list("functions", &[function("play", [10, 19], play), gives("draw", 30, "Club"), gives("wear", 31, "Kit"), gives("run", 32, "void")]), more])
}

fn asked<T>(stated: &str, user: &str, ask: impl FnOnce(Cx) -> T) -> T {
    with(stated, &[("user.x", user), ("league.x", LEAGUE)], ask)
}

/// What `side` is in `play`.
fn side(stated: &str, play: &str) -> String {
    asked(stated, &playing(play, ""), |cx| typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None)))
}

/// The same with the types of the branches.
fn branches(stated: &str, play: &str) -> (String, Vec<(String, bool)>) {
    asked(stated, &playing(play, ""), |cx| {
        let mut each = Vec::new();
        let point = cx.scoped_name(place(cx, "play"), cx.name("side"), 0, Some(&mut each));
        (typed(cx, point), each.into_iter().map(|point| (typed(cx, Ok(Some(point))), point.choice)).collect())
    })
}

#[test]
fn a_local_and_a_parameter_are_of_the_type_that_they_state() {
    let club = of_type("side", "Club");
    assert_eq!(side("", &locals(std::slice::from_ref(&club))), "league.x Club");
    assert_eq!(side("", &params(std::slice::from_ref(&club))), "league.x Club");
    assert_eq!(side("", &fields(&[&locals(&[of_type("side", "Kit")]), &params(&[club])])), "league.x Kit", "a local hides the parameter");
    assert_eq!(side("", &locals(&[of_type("side", "Trophy")])), "- Trophy", "a type that no file declares keeps its name");
    assert_eq!([side("", ""), side("", &locals(&[of_type("squad", "Club")]))], ["nothing"; 2]);
}

#[test]
fn only_a_parameter_of_an_ordinary_function_is_filled_by_no_container() {
    let container =
        |play: &str| asked("", &playing(play, ""), |cx| cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None).unwrap().and_then(|point| point.container));
    assert_eq!(container(&params(&[of_type("side", "Club")])), Some(false));
    assert_eq!(container(&params(&[named("side", r#""type":"Club","injected":true"#)])), None);
    assert_eq!(container(&params(&[named("side", r#""type":"Club","qualifier":"home""#)])), None);
    assert_eq!(container(&locals(&[of_type("side", "Club")])), None);
    let constructed = class("Match", [1, 9], &[function("constructor", [2, 3], &params(&[of_type("side", "Club")]))], "");
    asked("", &crate::tests::classes(&[constructed]), |cx| {
        let point = cx.scoped_name(place(cx, "Match.constructor"), cx.name("side"), 0, None).unwrap().unwrap();
        assert_eq!((typed(cx, Ok(Some(point))), point.container), ("league.x Club".to_string(), None), "a constructor is asked to be filled");
    });
}

#[test]
fn a_qualifier_goes_with_the_type_or_stands_alone() {
    let of = |more: &str| {
        asked("", &playing(&params(&[named("side", more)]), ""), |cx| {
            let point = cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None).unwrap().unwrap();
            (typed(cx, Ok(Some(point))), point.qualifier.map(|qualifier| cx.run.texts.get(qualifier).to_string()))
        })
    };
    assert_eq!(of(r#""type":"Club","qualifier":"home""#), ("league.x Club".to_string(), Some("home".to_string())));
    assert_eq!(of(r#""qualifier":"home""#), ("- ".to_string(), Some("home".to_string())));
}

#[test]
fn an_alias_is_what_the_other_name_is() {
    let of = |rows: &[String]| side("", &locals(&[rows, &[of_type("squad", "Club"), of_type("shirt", "Kit")]].concat()));
    let behind = |name: &str| local("side", &format!(r#""aliasOf":"{name}""#));
    assert_eq!(of(&[behind("squad")]), "league.x Club");
    assert_eq!(of(&[behind("squad"), behind("squad")]), "league.x Club");
    assert_eq!(of(&[behind("squad"), behind("shirt")]), "nothing", "each binding has to name the same one");
    assert_eq!(of(&[behind("side")]), "nothing");
    assert_eq!(of(&[behind("squad"), of_type("side", "Club")]), "nothing");
    let ring = [behind("squad"), local("squad", r#""aliasOf":"side""#)];
    assert_eq!(side("", &locals(&ring)), "nothing", "a ring ends");
    let member = asked("", &playing(&locals(&[behind("squad"), of_type("squad", "Club")]), ""), |cx| {
        let point = cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None).unwrap().unwrap();
        cx.run.texts.get(point.member).to_string()
    });
    assert_eq!(member, "side", "it keeps the name that was asked for");
}

#[test]
fn a_local_that_a_call_makes_is_of_what_the_call_gives() {
    let made = |from: &str| local("side", &format!(r#""from":"{from}""#));
    assert_eq!(side("", &locals(&[made("draw()")])), "league.x Club");
    assert_eq!(side("", &locals(&[made("draw()"), made("draw()")])), "league.x Club", "both branches agree");
    let club = params(&[of_type("side", "Coach")]);
    assert_eq!(side("", &fields(&[&locals(&[made("draw()")]), &club])), "league.x Club");
    assert_eq!(side("", &fields(&[&locals(&[made("run()")]), &club])), "league.x Coach", "the parameter keeps its type where the call states none");
    assert_eq!(side("", &locals(&[made("run()")])), "nothing");
}

#[test]
fn branches_that_make_different_types_are_a_choice_only_within_one_conditional() {
    let made = |from: &str, more: &str| local("side", &fields(&[&format!(r#""from":"{from}""#), more]));
    let each = |choice: bool| vec![("league.x Club".to_string(), choice), ("league.x Kit".to_string(), choice)];
    let of = |rows: &[String]| branches("", &locals(rows));
    let nothing = || "nothing".to_string();
    assert_eq!(of(&[made("draw()", r#""choice":4"#), made("wear()", r#""choice":4"#)]), (nothing(), each(true)));
    assert_eq!(of(&[made("draw()", ""), made("wear()", "")]), (nothing(), each(false)));
    assert_eq!(of(&[made("draw()", r#""choice":4"#), made("wear()", r#""choice":5"#)]), (nothing(), each(false)));
    assert_eq!(of(&[made("draw()", ""), made("run()", "")]), (nothing(), Vec::new()), "one that nobody can type leaves none");
    asked("", &playing(&locals(&[made("draw()", ""), made("wear()", "")]), ""), |cx| {
        let count = || {
            let mut each = Vec::new();
            cx.scoped_name(place(cx, "play"), cx.name("side"), 0, Some(&mut each)).unwrap();
            each.len()
        };
        assert_eq!([count(), count()], [2, 2], "an answer that is kept has its branches too");
    });
}

#[test]
fn a_type_read_off_one_assignment_holds_while_the_others_agree() {
    let inferred = named("side", r#""type":"Club","inferred":true"#);
    let made = |from: &str| local("side", &format!(r#""from":"{from}""#));
    assert_eq!(side("", &locals(std::slice::from_ref(&inferred))), "league.x Club");
    assert_eq!(side("", &locals(&[inferred.clone(), made("draw()")])), "league.x Club");
    assert_eq!([side("", &locals(&[inferred.clone(), made("wear()")])), side("", &locals(&[inferred, made("run()")]))], ["nothing"; 2]);
}

#[test]
fn a_union_is_each_class_that_the_value_may_be() {
    const UNIONS: &str = r#""candidateTypeUnions":true"#;
    let of = |stated: &str, written: &str| branches(stated, &locals(&[of_type("side", written)])).1;
    assert_eq!(of(UNIONS, "Club | Kit"), [("league.x Club".to_string(), true), ("league.x Kit".to_string(), true)]);
    assert_eq!(of("", "Club | Kit"), []);
    assert_eq!(of(UNIONS, "Club | Trophy"), [], "the value may be what no file declares");
    let one = asked(UNIONS, &playing(&params(&[of_type("side", "Club | Kit")]), ""), |cx| {
        let mut each = Vec::new();
        cx.scoped_name(place(cx, "play"), cx.name("side"), 0, Some(&mut each)).unwrap();
        (each[0].container, cx.run.texts.get(each[0].member).to_string())
    });
    assert_eq!(one, (Some(false), "Club".to_string()), "a candidate is called by its class");
}

#[test]
fn a_union_may_stand_behind_a_name() {
    let user = playing(&locals(&[of_type("side", "Either")]), "");
    let either = alias("Either", "Club | Kit");
    let files = [("user.x", &*user), ("league.x", LEAGUE), ("either.x", &*either)];
    let of = |stated: &str| {
        with(stated, &files, |cx| {
            let mut each = Vec::new();
            let point = cx.scoped_name(place(cx, "play"), cx.name("side"), 0, Some(&mut each));
            (typed(cx, point), each.len())
        })
    };
    assert_eq!(of(r#""candidateTypeUnions":true"#), ("nothing".to_string(), 2));
    assert_eq!(of(""), ("- Either".to_string(), 0));
}

#[test]
fn a_class_in_the_body_of_the_caller_comes_before_a_namesake() {
    let of = |stated: &str, lines: [u32; 2]| {
        let own = crate::tests::classes(&[class("Kit", lines, &[], "")]);
        let user = fields(&[&playing(&locals(&[of_type("side", "Kit")]), ""), &own]);
        asked(stated, &user, |cx| typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None)))
    };
    assert_eq!(of(r#""lexicalCallScope":true"#, [12, 14]), "user.x Kit");
    assert_eq!(of(r#""lexicalCallScope":true"#, [40, 41]), "user.x Kit", "the class of the file is the nearest one anyway");
}

#[test]
fn a_class_that_is_written_through_its_namespace_is_the_one_declared_there() {
    const EVIDENCE: &str = r#""classNamesByEvidence":{"separator":"/"}"#;
    let kit = |namespace: &str| crate::tests::classes(&[class("Kit", [1, 2], &[], &format!(r#""namespace":"{namespace}""#))]);
    let files = |path: &str| {
        [("user.x", playing(&params(&[named("side", &format!(r#""type":"Kit","typePath":"{path}""#))]), "")), ("home.x", kit("home")), ("away.x", kit("away"))]
    };
    let of = |path: &str| {
        let files = files(path);
        with(EVIDENCE, &crate::tests::borrowed(&files), |cx| typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None)))
    };
    assert_eq!([of("home/Kit"), of("away/Kit")], ["home.x Kit", "away.x Kit"]);
    assert_eq!(of("cup/Kit"), "- Kit", "no namesake stands in for it");
}

#[test]
fn a_name_that_the_function_does_not_bind_is_one_of_the_functions_around_it() {
    const SCOPED: &str = r#""moduleLocalsInScope":true,"explicitSelfMembers":true"#;
    let of = |stated: &str, functions: &[String]| {
        asked(stated, &list("functions", functions), |cx| typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None)))
    };
    let binds = |name: &str, lines: [u32; 2], class: &str| function(name, lines, &locals(&[of_type("side", class)]));
    let play = |more: &str| function("play", [10, 19], more);
    assert_eq!(of(SCOPED, &[binds("match", [1, 30], "Club"), binds("half", [5, 25], "Kit"), play("")]), "league.x Kit", "the innermost one");
    assert_eq!(of(SCOPED, &[binds("half", [20, 25], "Kit"), play("")]), "nothing", "it stands beside");
    assert_eq!(of(SCOPED, &[binds("half", [10, 19], "Kit"), play("")]), "nothing", "the same lines are the function itself");
    assert_eq!(of(SCOPED, &[binds("half", [5, 25], "Kit"), play(""), function("half", [40, 41], "")]), "nothing", "two functions have the name");
    assert_eq!(of(SCOPED, &[binds("<setup>", [1, 40], "Kit"), play("")]), "league.x Kit");
    assert_eq!(of(r#""explicitSelfMembers":true"#, &[binds("<setup>", [1, 40], "Kit"), play("")]), "nothing");
}

#[test]
fn a_name_that_is_bound_anew_is_not_that_of_the_module() {
    const SCOPED: &str = r#""moduleLocalsInScope":true,"explicitSelfMembers":true"#;
    let of = |around: &str, play: &str| {
        let setup = function("<setup>", [1, 40], &locals(&[of_type("side", "Kit")]));
        let functions = [setup, function("half", [5, 25], around), function("play", [10, 19], play)];
        asked(SCOPED, &list("functions", &functions), |cx| typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None)))
    };
    let bound = r#""boundNames":["side"]"#;
    assert_eq!([of("", ""), of("", r#""boundNames":["squad"]"#)], ["league.x Kit"; 2]);
    assert_eq!([of("", bound), of(bound, ""), of(&params(&[named("side", "")]), "")], ["nothing"; 3]);
}

#[test]
fn a_field_of_the_caller_is_read_by_its_bare_name() {
    let user = crate::tests::classes(&[class("Match", [1, 9], &[function("play", [2, 3], "")], &list("properties", &[of_type("side", "Club")]))]);
    let of = |stated: &str| asked(stated, &user, |cx| typed(cx, cx.scoped_name(place(cx, "Match.play"), cx.name("side"), 0, None)));
    assert_eq!(of(""), "league.x Club");
    assert_eq!(of(r#""explicitSelfMembers":true"#), "nothing", "there it is written behind `this`");
}

#[test]
fn a_variable_of_the_package_is_hidden_by_what_the_function_binds() {
    let of = |stated: &str, play: &str| {
        let user = playing(play, &list("moduleBindings", &[named("side", r#""type":"Club","line":1"#)]));
        asked(stated, &user, |cx| typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None)))
    };
    let bound = r#""boundNames":["side"]"#;
    assert_eq!([of("", ""), of("", bound), of(r#""directoryNamesShared":true"#, "")], ["league.x Club"; 3]);
    assert_eq!(of(r#""directoryNamesShared":true"#, bound), "nothing");
}

#[test]
fn the_head_of_a_tail_is_a_member_and_no_local() {
    let play = function("play", [2, 3], &locals(&[of_type("side", "Kit")]));
    let user = crate::tests::classes(&[class("Match", [1, 9], &[play], &list("properties", &[of_type("side", "Club")]))]);
    asked("", &user, |cx| {
        let of = |depth: u32| typed(cx, cx.scoped_name(place(cx, "Match.play"), cx.name("side"), depth, None));
        assert_eq!(of(0), "league.x Kit");
        let _head = crate::calls::guards::set(&cx.caches.calls.tail_head, Some(cx.name("side")));
        assert_eq!([of(0), of(1)], ["league.x Club", "league.x Kit"], "the kept answer is another one");
    });
}

#[test]
fn a_local_of_a_block_is_another_one_from_line_to_line() {
    let of_block = |class: &str, line: u32, end: u32| named("side", &format!(r#""type":"{class}","line":{line},"endLine":{end}"#));
    let play =
        fields(&[&locals(&[of_block("Club", 11, 13), of_block("Kit", 14, 16)]), &list("calls", &[call("side.open", 12, ""), call("side.open", 15, "")])]);
    asked("", &playing(&play, ""), |cx| {
        let of = |line: u32| {
            at_line(cx, "user.x", line);
            typed(cx, cx.scoped_name(place(cx, "play"), cx.name("side"), 0, None))
        };
        assert_eq!([of(12), of(15), of(12)], ["league.x Club", "league.x Kit", "league.x Club"]);
    });
}

#[test]
fn a_function_that_is_called_with_types_gives_what_it_returns() {
    let row = |class: &str, called: &str| named("side", &format!(r#""type":"{class}","calledAs":"{called}""#));
    let called = |class: &str, called: &str| side("", &locals(&[row(class, called)]));
    assert_eq!([called("Trophy", "draw(cup)"), called("Trophy", "wear(cup)")], ["league.x Club", "league.x Kit"]);
    assert_eq!(called("Trophy", "run(cup)"), "- Trophy", "what it returns is no type");
    assert_eq!(called("Kit", "draw(cup)"), "league.x Kit", "a class of the project is made and not read");
    assert_eq!([called("Trophy", "cup.read(1)"), called("Trophy", "read"), called("Trophy", "read(cup)")], ["- Trophy"; 3], "no function of the project");
    let twice = side("", &locals(&[row("Trophy", "draw(cup)"), row("Trophy", "draw(cup)")]));
    assert_eq!(twice, "- Trophy", "it is made at two places");
    let qualified = named("side", r#""type":"Trophy","qualifier":"cup","calledAs":"draw(cup)""#);
    assert_eq!(side("", &locals(&[qualified])), "- Trophy");
}
