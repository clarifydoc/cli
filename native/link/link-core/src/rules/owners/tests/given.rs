use super::read;
use crate::tests::{
    borrowed, class, classes, fields, function, import, importing, imports, list, object, with_run, with_shared, with_tables, Given, BY_PATH, PATH_HOOKS,
};
use crate::SymbolDef;
use link_api::Hooks;
use std::slice::from_ref;

fn functions(names: &[&str]) -> String {
    list("functions", &names.iter().map(|name| function(name, [3, 5], "")).collect::<Vec<_>>())
}

fn package(name: &str) -> String {
    format!(r#""packageName":"{name}""#)
}

#[test]
fn a_directory_shares_a_function_that_one_file_declares() {
    let of = |stated: &str, own: &str, others: &[(&str, &str)]| {
        let mut files = vec![("cup/a.go", own)];
        files.extend(others);
        with_shared(
            r#""familyOfExtension":{"go":"go","py":"python"}"#,
            Given { stated, files: &files, ..Given::default() },
            |_, _| (),
            |cx| {
                let (file, name) = (cx.file_of("cup/a.go"), cx.name("play"));
                let found = cx.directory_function(file, name).unwrap();
                found.map(|found| (cx.run.path(found.file).to_string(), cx.own_directory_function(file, name).unwrap()))
            },
        )
    };
    let (play, rest) = (functions(&["play"]), functions(&["rest"]));
    let beside = Some(("cup/b.go".to_string(), true));
    assert_eq!(of("", &play, &[("cup/b.go", &play), ("cup/c.go", &rest), ("league/d.go", &play)]), beside);
    assert_eq!(of("", "", &[("cup/b.go", &play), ("cup/c.go", &play)]), None, "two declare it");
    assert_eq!(of("", "", &[("cup/b.py", &play)]), None, "another kind of file");
    assert_eq!(of("", r#""localTypes":["play"]"#, &[("cup/b.go", &play)]), None, "a class of a function has the name");
    let class = classes(&[class("play", [1, 2], &[], "")]);
    assert_eq!(of("", "", &[("cup/b.go", &class)]), Some(("cup/b.go".to_string(), false)), "a class counts, and is no function");

    let (cup, away) = (package("cup"), package("away"));
    let [in_cup, in_away] = [&cup, &away].map(|package| fields(&[package, &play]));
    assert_eq!(of("", &cup, &[("cup/b.go", &in_away)]), None, "another package");
    assert_eq!(of("", &cup, &[("cup/b.go", &play)]), beside, "one that says none");
    assert_eq!(of("", &cup, &[("far/b.go", &in_cup)]), None);
    let scope = r#""packageScope":true"#;
    assert_eq!(of(scope, &cup, &[("far/b.go", &in_cup)]), Some(("far/b.go".to_string(), true)), "the package is the scope");
    assert_eq!(of(scope, &cup, &[("cup/b.go", &in_cup), ("far/b.go", &in_away)]), beside, "one file counts once");
    assert_eq!(of(scope, &cup, &[("cup/b.go", &in_cup), ("far/b.go", &in_cup)]), None);
    assert_eq!(of(scope, "", &[("far/b.go", &play)]), None, "no package is stated");
}

#[test]
fn a_directory_hides_its_tests_and_its_private_classes() {
    let play = functions(&["play"]);
    let of = |own: &str, other: &str, holds: &str| {
        with_run(
            Given { stated: r#""testFilePatterns":[{"source":"_test\\.go$","flags":""}]"#, files: &[(own, ""), (other, holds)], ..Given::default() },
            |cx| cx.directory_function(cx.file_of(own), cx.name("play")).unwrap().is_some(),
        )
    };
    assert_eq!(
        [of("cup/a.go", "cup/b_test.go", &play), of("cup/a_test.go", "cup/b_test.go", &play), of("cup/a_test.go", "cup/b.go", &play)],
        [false, true, true]
    );
    let private = classes(&[class("play", [3, 5], &[], r#""markers":["private"]"#)]);
    let of = |line: u32| {
        let files = [("cup/a.go", ""), ("cup/b.go", private.as_str())];
        let declare = |run: &link_api::Run, tables: &mut crate::Tables| {
            let name = run.texts.keep("play");
            tables.symbols.declare(run.file("cup/b.go").unwrap(), name, SymbolDef::new(name, line, 0));
        };
        with_tables(Given { files: &files, ..Given::default() }, declare, |cx| {
            cx.directory_function(cx.file_of("cup/a.go"), cx.name("play")).unwrap().is_some()
        })
    };
    assert_eq!([of(3), of(7)], [false, true], "a function of the name is no part of the class");
}

#[test]
fn files_lie_in_one_directory_where_what_stands_before_the_last_slash_is_the_same() {
    with_run(
        Given { files: &[("cup/a.go", ""), ("cup/b.go", ""), ("cup/far/c.go", ""), ("d.go", ""), ("e.go", ""), ("d.gm", "")], ..Given::default() },
        |cx| {
            let same = |a: &str, b: &str| cx.same_directory(cx.file_of(a), cx.file_of(b)).unwrap();
            assert_eq!(
                [same("cup/a.go", "cup/b.go"), same("cup/a.go", "cup/far/c.go"), same("d.go", "e.go"), same("d.go", "d.gm")],
                [true, false, false, true]
            );
        },
    );
}

#[test]
fn a_framework_hands_out_the_nearest_function_of_the_name() {
    const INJECTS: Hooks = Hooks { parameter_injector: Some(|decorators, _, _| decorators == ["given"]), ..Hooks::NONE };
    let given = |line: u32| list("functions", &[function("club", [line, line], r#""decorators":["given"]"#)]);
    let of = |hooks, has: &str, own: &str| {
        let files = [
            ("a/b/match.py", own.to_string()),
            ("top.py", given(2)),
            ("a/b/top.py", given(3)),
            ("a/top.py", given(4)),
            ("a/b/c/far/top.py", functions(&["club"])),
        ];
        with_run(Given { language: "python", hooks, stated: has, files: &borrowed(&files), ..Given::default() }, |cx| {
            cx.injected_function(cx.file_of("a/b/match.py"), cx.name("club")).unwrap().map(|hit| read(cx, hit))
        })
    };
    let has = r#""has":{"parameterInjector":true}"#;
    assert_eq!(of(&INJECTS, has, "").as_deref(), Some("a/b/top.py club 3"));
    assert_eq!(of(&INJECTS, has, &given(9)).as_deref(), Some("a/b/match.py club 9"), "the file's own");
    assert_eq!(of(&Hooks::NONE, "", &given(9)), None);
}

#[test]
fn a_macro_comes_from_the_nearest_file_that_is_included() {
    let macros = |names: &[&str], more: &str| {
        let row = |name: &&str| object(&[&format!(r#""name":"{name}","params":[],"line":1,"endLine":1"#), more]);
        list("macros", &names.iter().map(row).collect::<Vec<_>>())
    };
    let of = |shares: bool, own: &str, name: &str| {
        let files = [
            ("a.h", own.to_string()),
            ("one.h", fields(&[&macros(&["SAVE", "TWICE", "OWN"], ""), &importing(&["a.h", "two.h", "far.h"])])),
            ("other.h", macros(&["TWICE"], "")),
            ("two.h", fields(&[&macros(&["SAVE", "NEXT"], ""), &importing(&["three.h"])])),
            ("three.h", importing(&["four.h"])),
            ("four.h", fields(&[&macros(&["FOURTH"], ""), &importing(&["five.h"])])),
            ("five.h", macros(&["FIFTH"], "")),
            ("undone.h", macros(&["UNDONE"], r#""fileScoped":true"#)),
            ("run.h", macros(&["RUN"], "")),
            ("far.h", fields(&[r#""projectId":"league""#, &macros(&["FAR"], "")])),
        ];
        let stated = fields(&[BY_PATH, if shares { r#""importsShareScope":true"# } else { "" }]);
        with_run(Given { hooks: &PATH_HOOKS, stated: &stated, files: &borrowed(&files), ..Given::default() }, |cx| {
            let found = cx.macro_definition(cx.file_of("a.h"), cx.name(name)).unwrap();
            found.map(|(file, _)| cx.run.path(file).to_string())
        })
    };
    let sources = ["one.h", "other.h", "undone.h", "gone.h"].map(|source| import(source, ""));
    let includes = imports(&[&sources[..], &[import("run.h", r#""executes":true"#)]].concat());
    let reached = |name: &str| of(true, &includes, name);
    assert_eq!([reached("SAVE"), reached("NEXT"), reached("FOURTH")].map(Option::unwrap), ["one.h", "two.h", "four.h"]);
    for (name, why) in [
        ("TWICE", "two of one level"),
        ("FIFTH", "too far"),
        ("UNDONE", "taken back"),
        ("RUN", "a program that is run"),
        ("FAR", "another project"),
        ("NONE", "no macro"),
    ] {
        assert_eq!(reached(name), None, "{why}");
    }
    let own = fields(&[&includes, &macros(&["OWN"], r#""fileScoped":true"#)]);
    assert_eq!([of(true, &own, "OWN"), of(false, &own, "OWN"), of(false, &own, "SAVE")], [Some("a.h".to_string()), Some("a.h".to_string()), None]);
}

/// The one procedure of a project under a name, as a call in a file of it asks for it.
struct Asked<'a> {
    stated: &'a str,
    own: &'a str,
    /// The files with the procedures that they put into the scope of all.
    others: &'a [(&'a str, &'a str)],
    sub_projects: &'a str,
    caller: &'a str,
    head: Option<&'a str>,
}

const ASKED: Asked = Asked { stated: "", own: "", others: &[], sub_projects: "[]", caller: "start", head: Some("") };

fn global(asked: Asked) -> Option<String> {
    let own = fields(&[r#""projectId":"cup""#, asked.own]);
    let others: Vec<(&str, String)> =
        asked.others.iter().map(|(path, globals)| (*path, fields(&[r#""projectId":"cup""#, &functions(&["LogIt"]), globals]))).collect();
    let mut files = vec![("a.vb", own.as_str())];
    files.extend(others.iter().map(|(path, holds)| (*path, holds.as_str())));
    with_run(Given { language: "vb", stated: asked.stated, files: &files, sub_projects: asked.sub_projects, ..Given::default() }, |cx| {
        let hit = cx.project_global_member(cx.file_of("a.vb"), cx.name(asked.caller), asked.head.map(|head| cx.name(head)), cx.name("LogIt"), 5);
        hit.unwrap().map(|hit| read(cx, hit))
    })
}

fn globals(rows: &[&str]) -> String {
    list("projectGlobals", &rows.iter().map(|more| object(&[r#""name":"LogIt","symbol":"LogIt""#, more])).collect::<Vec<_>>())
}

#[test]
fn a_procedure_of_the_project_is_in_scope_where_one_declares_it() {
    let (plain, twice) = (globals(&[""]), globals(&["", ""]));
    let one = [("b.vb", plain.as_str())];
    let found = Some("b.vb LogIt 3".to_string());
    assert_eq!(global(Asked { others: &one, ..ASKED }), found);
    assert_eq!(global(Asked { others: &[("b.vb", &twice)], ..ASKED }), found, "a statement twice is one");
    assert_eq!(global(Asked { others: &[("b.vb", &plain), ("c.vb", &plain)], ..ASKED }), None, "two");
    assert_eq!(global(Asked { others: &one, head: None, ..ASKED }), None, "a longer chain");
    assert_eq!(global(Asked { others: &one, head: Some("Helpers"), ..ASKED }), None, "no module says so");
    let module = globals(&[r#""module":"Helpers""#]);
    let of = |stated, head| global(Asked { others: &[("b.vb", &module)], stated, head: Some(head), ..ASKED });
    assert_eq!([of("", "Helpers"), of("", "helpers"), of(r#""caseInsensitiveNames":true"#, "helpers")], [found.clone(), None, found]);
}

#[test]
fn a_module_of_a_namespace_is_seen_by_who_opens_it() {
    let rules = globals(&[r#""module":"Rules","namespace":"League""#]);
    let of = |opened: &str, head| {
        global(Asked { own: &format!(r#""openNamespaces":["{opened}"]"#), others: &[("b.vb", &rules)], head: Some(head), ..ASKED }).is_some()
    };
    assert_eq!(
        ["League", "Cup.League", "League.Rules", "CupLeague", "Cup", "League.Rule"].map(|opened| of(opened, "")),
        [true, true, true, false, false, false]
    );
    assert_eq!([of("League", "Rules"), of("Cup", "Rules")], [true, false]);
}

#[test]
fn a_member_of_a_type_is_bare_where_the_type_is_imported() {
    let rules = globals(&[r#""module":"Rules","namespace":"League","ofType":true"#]);
    let sub_project = |more: &str| format!("[{}]", object(&[r#""id":"cup","root":"""#, more]));
    let rooted = sub_project(r#""rootNamespaces":["Cup"]"#);
    let of = |own: &str, sub_projects: &str, head| global(Asked { own, others: &[("b.vb", &rules)], sub_projects, head: Some(head), ..ASKED }).is_some();
    let whole = importing(&["League.Rules"]);
    assert_eq!([of("", "[]", ""), of(&whole, "[]", ""), of(&whole, "[]", "Rules")], [false, true, false]);
    assert!(!of(&imports(&[import("League.Rules", r#""specifiers":["Rules"]"#)]), "[]", ""), "an import of names");
    let behind = importing(&["Cup.League.Rules"]);
    assert_eq!([of(&behind, "[]", ""), of(&behind, &rooted, "")], [false, true], "behind the root namespace");
    assert!(of("", &sub_project(r#""implicitImports":["League.Rules"]"#), ""), "the build imports it");
    let module = globals(&[""]);
    let both = [("b.vb", rules.as_str()), ("c.vb", module.as_str())];
    assert_eq!(global(Asked { own: &whole, others: &both, ..ASKED }).as_deref(), Some("c.vb LogIt 3"), "a module comes first");
}

#[test]
fn what_the_caller_s_scopes_hold_comes_before_the_project() {
    let of = |own: &str, caller, head| {
        let module = globals(&[r#""module":"Helpers""#]);
        global(Asked { own, others: &[("b.vb", &module)], caller, head: Some(head), ..ASKED }).is_some()
    };
    let start = |more: &str| list("functions", &[function("start", [1, 9], more)]);
    let holds = |field: &str, name: &str| start(&list(field, &[format!(r#"{{"name":"{name}","type":"Club"}}"#)]));
    for field in ["params", "localTypes"] {
        assert_eq!([of(&holds(field, "LogIt"), "start", ""), of(&holds(field, "LogIt"), "start", "Helpers")], [false, true], "{field}");
        assert_eq!([of(&holds(field, "Helpers"), "start", ""), of(&holds(field, "Helpers"), "start", "Helpers")], [true, false], "{field}");
    }
    assert_eq!([of(r#""implicitMembers":["LogIt"]"#, "start", ""), of(r#""implicitMembers":["LogIt"]"#, "start", "Helpers")], [false, true]);

    let start = function("start", [2, 9], "");
    let club =
        |methods: &[String], more: &str| classes(&[class("Club", [1, 9], methods, more), class("Team", [11, 19], &[function("LogIt", [12, 13], "")], "")]);
    let asks = |own: &str, head| of(own, "Club.start", head);
    assert!(asks(&club(from_ref(&start), ""), ""));
    assert!(!asks(&club(&[start.clone(), function("LogIt", [9, 9], "")], ""), ""), "a method of the class");
    assert!(!asks(&club(from_ref(&start), r#""properties":[{"name":"LogIt"}]"#), ""));
    assert!(!asks(&club(from_ref(&start), r#""properties":[{"name":"Helpers"}]"#), "Helpers"), "a field of the head's name");
    assert!(!asks(&club(from_ref(&start), r#""extends":"Team""#), ""), "a method of its base");
    assert!(!asks(&club(from_ref(&start), r#""extends":"Form""#), ""), "nobody says what the base has");
    assert!(asks(&club(from_ref(&start), r#""extends":"Form""#), "Helpers"));
    let listed = |members: &str| club(from_ref(&start), &format!(r#""extends":"Form","baseMembers":[{members}]"#));
    assert_eq!([asks(&listed(r#""Show""#), ""), asks(&listed(r#""Show","LogIt""#), "")], [true, false]);
}
