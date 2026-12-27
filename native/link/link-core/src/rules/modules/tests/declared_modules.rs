//! Modules that a build file or a class declares, and what a file sees of them.

use crate::calls::{guards, CallAt};
use crate::tests::{calls, class, classes, fields, function, import, imports, list, with_run, Given};
use crate::Cx;

fn module(name: &str, dir: &str) -> String {
    format!(r#"{{"name":"{name}","dir":"{dir}"}}"#)
}

const WHOLE: &str = r#""importsReachWholeModule":true"#;

/// Whether `a/a.swift` does not see the type `Lineup` of `b/b.swift`, where these are the other files.
fn unseen(a: &str, others: &[(&str, &str)], modules: &[String]) -> bool {
    let modules = list("declaredModules", modules);
    let files = [&[("a/a.swift", a), ("b/b.swift", ""), ("build.swift", &modules)], others].concat();
    with_run(Given { language: "swift", stated: WHOLE, files: &files, ..Given::default() }, |cx| {
        cx.module_unseen(cx.file_of("a/a.swift"), cx.file_of("b/b.swift"), cx.name("Lineup")).unwrap()
    })
}

#[test]
fn a_file_sees_the_modules_that_it_imports_and_what_those_hand_on() {
    let both = [module("App", "a"), module("Kit", "b"), module("Hub", "c")];
    let imports_hub = imports(&[import("Hub", "")]);
    assert!(unseen("", &[], &both));
    assert!(!unseen(&imports(&[import("Kit", "")]), &[], &both), "it imports the module");
    assert!(!unseen("", &[], &both[..1]), "nobody says the module of the other file");
    assert!(!unseen("", &[], &both[1..]), "nobody says the own module");
    assert!(!unseen("", &[], &[module("App", "a"), module("App", "b")]), "one module of two folders");
    assert!(!unseen("", &[], &[module("App", "a"), module("Kit", "b"), module("Net", "b")]), "two build files name one folder");
    let hands_on = imports(&[import("Kit", r#""reexported":true"#)]);
    assert!(!unseen(&imports_hub, &[("c/c.swift", &hands_on)], &both));
    assert!(unseen("", &[("c/c.swift", &hands_on)], &both), "the module that hands it on is not imported");
    assert!(!unseen("", &[("d/d.swift", &hands_on)], &both), "of a file without a module nobody says who sees it");
    let one_type = |name: &str| list("handedOnTypes", &[format!(r#"{{"name":"{name}","module":"Kit"}}"#)]);
    assert!(!unseen(&imports_hub, &[("c/c.swift", &one_type("Lineup"))], &both));
    assert!(unseen(&imports_hub, &[("c/c.swift", &one_type("Bench"))], &both), "it hands on another type");
}

#[test]
fn a_module_says_nothing_in_a_language_whose_imports_do_not_reach_all_of_it() {
    let modules = list("declaredModules", &[module("App", "a"), module("Kit", "b")]);
    with_run(Given { language: "swift", files: &[("a/a.swift", &modules), ("b/b.swift", "")], ..Given::default() }, |cx| {
        assert!(!cx.module_unseen(cx.file_of("a/a.swift"), cx.file_of("b/b.swift"), cx.name("Lineup")).unwrap());
    });
}

#[test]
fn an_alias_of_a_type_around_the_call_brings_the_module_it_takes_the_name_from() {
    let modules = list("declaredModules", &[module("App", "a"), module("Kit", "b")]);
    let of = |alias: &str, line: u32| {
        let screen = class("Screen", [2, 9], &[function("show", [3, 8], "")], &format!(r#""memberTypeAliases":{{"Lineup":"{alias}"}}"#));
        let holds = fields(&[&list("functions", &[function("play", [1, 40], &calls("warm", line, ""))]), &classes(&[screen]), &modules]);
        with_run(Given { language: "swift", stated: WHOLE, files: &[("a/a.swift", &holds), ("b/b.swift", "")], ..Given::default() }, |cx| {
            let site = cx.site("a/a.swift", "play", line);
            let _at = guards::set(&cx.caches.calls.call_at, Some(CallAt { file: site.file, symbol: site.symbol, line, column: None }));
            cx.module_unseen(site.file, cx.file_of("b/b.swift"), cx.name("Lineup")).unwrap()
        })
    };
    assert!(!of("Kit.Lineup", 5) && !of("Kit . Lineup<Player>", 5));
    assert!(of("Kit.Lineup", 20), "the call stands outside of the type");
    assert!(of("Kit.Bench", 5) && of("Kit.Lineup.Row", 5) && of("Lineup", 5));
}

/// What `a.kt` finds: the file and the symbol.
fn member(cx: Cx, name: &str, parts: &[&str], module: bool) -> Option<(String, String)> {
    let parts: Vec<_> = parts.iter().map(|part| cx.name(part)).collect();
    let site = cx.site("app/a.kt", "play", 5);
    let link = if module { cx.declared_module_member(site, cx.name(name), &parts) } else { cx.aliased_namespace_member(site, cx.name(name), &parts) };
    link.unwrap().map(|link| (cx.run.path(link.target_file).to_owned(), cx.run.texts.get(link.target_symbol).to_owned()))
}

fn rules() -> String {
    classes(&[class("League.Rules", [1, 5], &[function("offside", [2, 2], "")], "")])
}

#[test]
fn a_module_of_a_name_with_points_is_the_one_class_that_is_called_so() {
    let play = fields(&[r#""projectId":"app""#, &list("functions", &[function("play", [1, 9], &calls("Rules.offside", 5, ""))])]);
    let of = |files: &[(&str, &str)], name: &str, parts: &[&str]| {
        let files = [&[("app/a.kt", play.as_str())], files].concat();
        with_run(Given { language: "kotlin", files: &files, ..Given::default() }, |cx| member(cx, name, parts, true))
    };
    let (rules, parts) = (rules(), ["Rules", "offside"]);
    let found = |path: &str| Some((path.to_owned(), "League.Rules.offside".to_owned()));
    let of_app = fields(&[r#""projectId":"app""#, &rules]);
    let one = [("lib/one.kt", rules.as_str())];
    assert_eq!(of(&one, "League.Rules", &parts), found("lib/one.kt"));
    assert_eq!(of(&[one[0], ("lib/two.kt", &rules)], "League.Rules", &parts), None, "two files declare it");
    assert_eq!(of(&[one[0], ("app/two.kt", &of_app)], "League.Rules", &parts), found("app/two.kt"), "the own sub-project goes first");
    assert_eq!(of(&one, "Rules", &parts), None, "a name without a point is no such module");
    assert_eq!(of(&one, "League.Rules", &["Rules", "offside", "reset"]), None);
    assert_eq!(of(&one, "League.Rules", &["Rules", "corner"]), None);
}

#[test]
fn an_alias_of_a_namespace_names_the_one_class_in_it() {
    let calendar = fields(&[r#""packageName":"league.fixtures""#, &classes(&[class("Calendar", [1, 5], &[function("build", [2, 2], "")], "")])]);
    let of = |more: &str, parts: &[&str], twice: bool| {
        let play = list("functions", &[function("play", [1, 9], &calls("Fx.Calendar.build", 5, ""))]);
        let holds = fields(&[&play, &imports(&[import("league.fixtures", more)])]);
        let files = [("app/a.kt", holds.as_str()), ("lib/one.kt", &calendar), ("lib/two.kt", if twice { &calendar } else { "" })];
        with_run(Given { language: "kotlin", files: &files, ..Given::default() }, |cx| member(cx, "league.fixtures", parts, false))
    };
    let (alias, parts) = (r#""specifiers":["Fx"]"#, ["Fx", "Calendar", "build"]);
    assert_eq!(of(alias, &parts, false), Some(("lib/one.kt".to_owned(), "Calendar.build".to_owned())));
    assert_eq!(of(alias, &parts, true), None, "two files declare the class");
    assert_eq!(of(r#""specifiers":["Fx","Kit"]"#, &parts, false), None, "an alias is the one name of its import");
    assert_eq!(of(r#""specifiers":["Fx"],"isNamespace":true"#, &parts, false), None);
    assert_eq!(of(alias, &["Kit", "Calendar", "build"], false), None);
    assert_eq!([of(alias, &["Fx", "Calendar"], false), of(alias, &["Fx", "Cup", "build"], false)], [None, None]);
}
