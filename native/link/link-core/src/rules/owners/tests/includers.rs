use super::read;
use crate::tests::{class, classes, fields, function, list, method, with_run, Given};
use link_api::{Hooks, Lexical};

const CALLS: &str = r#""mixinsCallIncluders":true"#;

/// As Ruby looks constants up, with a path for each class as it is written.
const SCOPES: Hooks = Hooks {
    lexical_constants: &Lexical {
        path_of: Some(|class, _, run| run.texts.get(run.class_name(class)).trim_start_matches("::").to_string()),
        nesting: Some(|_, _, _| Vec::new()),
    },
    ..Hooks::NONE
};
const BY_SCOPES: &str = r#""mixinsCallIncluders":true,"has":{"lexicalConstants":true}"#;

fn takes(rows: &[(&str, &str)]) -> String {
    let row = |(name, kind): &(&str, &str)| format!(r#"{{"name":"{name}","kind":"{kind}"}}"#);
    let names: Vec<String> = rows.iter().map(|(name, _)| format!("\"{name}\"")).collect();
    fields(&[&list("implements", &names), &list("mixins", &rows.iter().map(row).collect::<Vec<_>>())])
}

/// What `tally` means in a method of the first class of the first file.
fn tally(given: Given) -> Option<String> {
    let first = given.files[0].0;
    with_run(given, |cx| {
        let file = cx.file_of(first);
        let hit = cx.includers_member(file, cx.name("Scoring.score"), 2, cx.name("tally")).unwrap()?;
        Some(read(cx, hit))
    })
}

fn of(rows: &[String]) -> Option<String> {
    let scoring = class("Scoring", [1, 9], &[method("score", 2)], "");
    tally(Given { language: "php", stated: CALLS, files: &[("a.php", &classes(&[&[scoring], rows].concat()))], ..Given::default() })
}

fn found(hit: &str) -> Option<String> {
    Some(hit.to_string())
}

/// A class with `tally` on its second line.
fn with_tally(name: &str, at: u32, more: &str) -> String {
    class(name, [at, at + 5], &[method("tally", at + 1)], more)
}

fn without(name: &str, at: u32, more: &str) -> String {
    class(name, [at, at + 5], &[method("rest", at + 1)], more)
}

#[test]
fn a_module_finds_what_those_who_take_it_in_have() {
    let scored = takes(&[("Scoring", "include")]);
    let both = takes(&[("Scoring", "include"), ("Tallying", "include")]);
    assert_eq!(of(&[with_tally("Match", 10, &scored)]), found("a.php Match.tally 11"));
    assert_eq!(of(&[with_tally("Match", 10, "")]), None, "nobody takes it in");
    assert_eq!(of(&[with_tally("Match", 10, &scored), with_tally("Cup", 20, &scored)]), None, "they differ");
    assert_eq!(of(&[with_tally("Match", 10, &scored), without("Cup", 20, &scored)]), None, "the one has it by chance");
    let tallying = with_tally("Tallying", 30, "");
    assert_eq!(of(&[without("Match", 10, &both), without("Cup", 20, &both), tallying.clone()]), found("a.php Tallying.tally 31"));
    assert_eq!(of(&[without("Match", 10, &both), without("Cup", 20, &scored), tallying]), found("a.php Tallying.tally 31"), "it lacks the partner");
}

#[test]
fn a_module_reaches_those_who_take_in_a_module_with_it() {
    let scored = takes(&[("Scoring", "include")]);
    let ranked = takes(&[("Ranking", "include")]);
    assert_eq!(of(&[without("Ranking", 10, &scored), with_tally("Match", 20, &ranked)]), found("a.php Match.tally 21"));
    let extends = r#""includerExtends":["Scoring"]"#;
    let on_class = function("tally", [21, 21], r#""classLevel":true"#);
    let fan = class("Match", [20, 25], &[on_class], &ranked);
    assert_eq!(of(&[without("Ranking", 10, extends), fan.clone()]), found("a.php Match.tally 21"), "it is handed on to the class object");
    assert_eq!(of(&[without("Ranking", 10, extends), with_tally("Match", 20, &ranked)]), None);
    assert_eq!(of(&[without("Ranking", 10, extends), class("Match", [20, 25], &[], &takes(&[("Ranking", "extend")]))]), None);
}

#[test]
fn a_member_is_of_the_side_that_the_module_lands_on() {
    let extended = takes(&[("Scoring", "extend")]);
    let on_class = |more: &str| function("tally", [11, 12], &fields(&[r#""classLevel":true"#, more]));
    assert_eq!(of(&[class("Match", [10, 19], &[on_class("")], &extended)]), found("a.php Match.tally 11"));
    assert_eq!(of(&[with_tally("Match", 10, &extended)]), None);
    assert_eq!(of(&[class("Match", [10, 19], &[on_class("")], &takes(&[("Scoring", "include")]))]), None);
}

#[test]
fn a_body_stands_before_a_method_that_asks_for_one() {
    let asks = |name: &str, at: u32, more: &str| class(name, [at, at + 5], &[function("tally", [at + 1, at + 1], r#""abstract":true"#)], more);
    let scored = takes(&[("Scoring", "include")]);
    assert_eq!(of(&[asks("Match", 10, &scored)]), found("a.php Match.tally 11"), "what runs is below it");
    let below = fields(&[&scored, r#""extends":"Cup""#]);
    assert_eq!(of(&[asks("Match", 10, &below), with_tally("Cup", 20, "")]), found("a.php Cup.tally 21"));
    let both = takes(&[("Scoring", "include"), ("Tallying", "include")]);
    assert_eq!(of(&[without("Match", 10, &both), asks("Tallying", 20, "")]), None, "what meets that of a module is out of sight");
}

#[test]
fn classes_of_the_tests_count_only_where_no_other_takes_the_module_in() {
    let scoring = class("Scoring", [1, 9], &[method("score", 2)], "");
    let double = classes(&[with_tally("Double", 1, &takes(&[("Scoring", "include")]))]);
    let club = classes(&[scoring.clone(), with_tally("Match", 10, &takes(&[("Scoring", "include")]))]);
    let php = |files: &[(&str, &str)]| tally(Given { language: "php", stated: CALLS, files, ..Given::default() });
    assert_eq!(php(&[("a.php", &club), ("tests/DoubleTest.php", &double)]), found("a.php Match.tally 11"));
    let alone = classes(&[scoring]);
    assert_eq!(php(&[("a.php", &alone), ("tests/DoubleTest.php", &double)]), None, "production code runs no double");
    let tests = [("tests/ScoringTest.php", alone.as_str()), ("tests/DoubleTest.php", double.as_str())];
    assert_eq!(php(&tests), found("tests/DoubleTest.php Double.tally 2"));
}

#[test]
fn a_module_is_known_by_its_path_in_its_project() {
    let of = |projects: [&str; 3]| {
        let project = |at: usize, rows: &[String]| fields(&[&format!(r#""projectId":"{}""#, projects[at]), &classes(rows)]);
        let scored = takes(&[("Scoring", "include")]);
        let files = [
            project(0, &[class("Scoring", [1, 9], &[method("score", 2)], "")]),
            project(1, &[class("Scoring", [1, 9], &[method("rank", 2)], "")]),
            project(2, &[with_tally("Match", 1, &scored)]),
        ];
        let files = [("a.rb", files[0].as_str()), ("b.rb", files[1].as_str()), ("c.rb", files[2].as_str())];
        tally(Given { language: "ruby", stated: BY_SCOPES, hooks: &SCOPES, files: &files, ..Given::default() })
    };
    assert_eq!(of(["club", "club", "club"]), found("c.rb Match.tally 2"));
    assert_eq!(of(["club", "cup", "club"]), found("c.rb Match.tally 2"), "its own project has the module");
    assert_eq!(of(["club", "cup", "cup"]), None, "it takes in another module of that path");
    assert_eq!(of(["club", "cup", "fans"]), found("c.rb Match.tally 2"), "another project hands it over");
}

#[test]
fn only_a_method_of_an_object_asks() {
    let make = function("make", [4, 5], r#""classLevel":true"#);
    let rows = classes(&[class("Scoring", [1, 9], &[method("score", 2), make], ""), with_tally("Match", 10, &takes(&[("Scoring", "include")]))]);
    let of = |stated: &str, caller: &str, line: u32| {
        with_run(Given { language: "php", stated, files: &[("a.php", &rows)], ..Given::default() }, |cx| {
            cx.includers_member(cx.file_of("a.php"), cx.name(caller), line, cx.name("tally")).unwrap().map(|hit| hit.line)
        })
    };
    assert_eq!([of("", "Scoring.score", 2), of(CALLS, "score", 20), of(CALLS, "Scoring.make", 4)], [None; 3]);
    assert_eq!(of(CALLS, "Scoring.score", 2), Some(11));
}
