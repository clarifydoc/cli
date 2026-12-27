use super::{method, read};
use crate::classes::MemberSide;
use crate::tests::{class, classes, fields, function, list, stop, with_run, Given};

fn mixins(rows: &[(&str, &str)]) -> String {
    let row = |(name, kind): &(&str, &str)| format!(r#"{{"name":"{name}","kind":"{kind}"}}"#);
    let names: Vec<String> = rows.iter().map(|(name, _)| format!("\"{name}\"")).collect();
    fields(&[&list("implements", &names), &list("mixins", &rows.iter().map(row).collect::<Vec<_>>())])
}

#[test]
fn a_class_has_what_the_one_module_that_it_takes_in_defines() {
    let of = |stated: &str, club: &str, team: &str, caller: &str, name: &str, side| {
        let shared = function("found", [27, 27], r#""classLevel":true"#);
        let rows = [
            class("Club", [1, 9], &[method("start", 2)], club),
            class("Team", [10, 19], &[], team),
            class("Timed", [20, 29], &[method("play", 22), method("stop", 23), shared], ""),
            class("Trained", [30, 39], &[method("play", 32), method("train", 33)], ""),
        ];
        with_run(Given { language: "ruby", stated, files: &[("a.rb", &classes(&rows))], ..Given::default() }, |cx| {
            cx.mixin_member(cx.file_of("a.rb"), cx.name(caller), cx.name(name), side).unwrap().map(|hit| hit.line)
        })
    };
    let (instance, class_side) = (MemberSide::Instance, MemberSide::Class);
    let includes = mixins(&[("Timed", "include")]);
    let on = |club: &str, name, side| of("", club, "", "Club.start", name, side);
    assert_eq!([on(&includes, "play", instance), on(&includes, "play", class_side), on(&includes, "rest", instance)], [Some(22), None, None]);
    assert_eq!([on(&mixins(&[("Timed", "extend")]), "play", instance), on(&mixins(&[("Timed", "extend")]), "play", class_side)], [None, Some(22)]);
    assert_eq!(on(&mixins(&[("Timed", "prepend")]), "play", instance), Some(22));
    let two = mixins(&[("Timed", "include"), ("Trained", "include")]);
    assert_eq!([on(&two, "play", instance), on(&two, "stop", instance), on(&two, "train", instance)], [None, Some(23), Some(33)], "two have it");
    for caller in ["start", ".start", "route:Club.start", "Gone.start"] {
        assert_eq!(of("", &includes, "", caller, "play", instance), None, "{caller}");
    }
    assert_eq!(of("", r#""extends":"Team""#, &includes, "Club.start", "play", instance), Some(22), "a module of the base");
    assert_eq!(of("", r#""extends":"Team""#, r#""extends":"Club""#, "Club.start", "play", instance), None, "they extend each other");

    let implements = r#""implements":["Timed"]"#;
    assert_eq!([on(implements, "play", instance), on(implements, "found", class_side)], [Some(22), None]);
    let gives = |name| of(r#""interfacesGiveClassMembers":true"#, implements, "", "Club.start", name, class_side);
    assert_eq!([gives("found"), gives("play")], [Some(27), None], "to the class its class-level members alone");
}

#[test]
fn a_module_that_another_uses_answers_for_the_names_of_the_class() {
    let given = |name: &str, line: u32| function(name, [line, line], r#""injected":true,"isExported":true"#);
    let uses = |names: &[&str]| {
        let rows: Vec<String> = names.iter().map(|name| format!(r#"{{"name":"{name}","kind":"include","injectedOnly":true}}"#)).collect();
        list("mixins", &rows)
    };
    let modules = classes(&[class("Timed", [1, 9], &[given("start", 2), given("both", 3)], ""), class("Drill", [10, 19], &[given("both", 13)], "")]);
    let club = classes(&[class("Fans", [1, 2], &[], &mixins(&[("Timed", "include")])), class("Club", [3, 9], &[], &uses(&["Timed", "Drill"]))]);
    with_run(Given { files: &[("club.ex", &club), ("timed.ex", &modules)], ..Given::default() }, |cx| {
        let of = |file: &str, written: &[&str], name: &str| {
            let written: Vec<_> = written.iter().map(|name| cx.name(name)).collect();
            cx.injected_member(cx.file_of(file), &written, cx.name(name)).unwrap().map(|hit| read(cx, hit))
        };
        assert_eq!(of("club.ex", &["Cup", "Club"], "start").as_deref(), Some("timed.ex Timed.start 2"));
        assert_eq!([of("club.ex", &["Club"], "both"), of("club.ex", &["Fans"], "start"), of("timed.ex", &["Timed"], "start")], [None, None, None]);
    });
}

#[test]
fn a_module_asks_those_who_take_it_in() {
    let of = |stated: &str, caller: &str, line: u32| {
        let rows = [class("Timed", [1, 9], &[method("start", 2), function("make", [4, 5], r#""classLevel":true"#)], "")];
        with_run(Given { language: "php", stated, files: &[("a.php", &classes(&rows))], ..Given::default() }, |cx| {
            cx.includers_member(cx.file_of("a.php"), cx.name(caller), line, cx.name("play"))
        })
    };
    let calls = r#""mixinsCallIncluders":true"#;
    assert_eq!([of("", "Timed.start", 2), of(calls, "start", 20), of(calls, "Timed.make", 4)], [Ok(None), Ok(None), Ok(None)]);
    assert_eq!(of(calls, "Timed.start", 2), stop(18003));
}

#[test]
fn a_class_may_rename_what_it_takes_in_or_leave_it_out() {
    let timed = class("Timed", [20, 29], &[method("play", 22), method("stop", 23)], "");
    let of = |name: &str| {
        let takes = r#""implements":["Timed"],"mixins":[{"name":"Timed","kind":"include","aliases":{"begin":"play"},"excludes":["stop","begin"]}]"#;
        let rows = [class("Club", [1, 9], &[method("start", 2)], takes), timed.clone()];
        with_run(Given { language: "php", files: &[("a.php", &classes(&rows))], ..Given::default() }, |cx| {
            cx.mixin_member(cx.file_of("a.php"), cx.name("Club.start"), cx.name(name), MemberSide::Instance).unwrap().map(|hit| hit.line)
        })
    };
    assert_eq!([of("begin"), of("play"), of("stop")], [Some(22), Some(22), None]);
}
