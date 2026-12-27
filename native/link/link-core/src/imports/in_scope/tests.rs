use crate::tests::{borrowed, class, classes, fields, function, import, imports, list, with_run, Given, BY_PATH, PATH_HOOKS};

fn functions(names: &[&str]) -> String {
    list("functions", &(1..).zip(names).map(|(line, name)| function(name, [line, line], "")).collect::<Vec<_>>())
}

/// An import that puts the members of the module in scope.
fn within(module: &str, more: &str) -> String {
    import(module, &format!(r#""inScope":{{"module":"{module}"{more}}}"#))
}

/// The file and the name that `name` means in `a.kt`, and whether the import lists it. `own_file` is true.
fn meant(stated: &str, files: &[(&str, &str)], name: &str) -> Option<(String, String, bool)> {
    let stated = fields(&[BY_PATH, stated]);
    with_run(Given { language: "kotlin", ..Given::of(&PATH_HOOKS, &stated, files) }, |cx| {
        let found = cx.in_scope_member(cx.file_of("a.kt"), cx.name(name), true).unwrap()?;
        Some((cx.run.path(found.found.file).to_owned(), cx.run.texts.get(found.found.def.name).to_owned(), found.named))
    })
}

fn found(file: &str, name: &str, named: bool) -> Option<(String, String, bool)> {
    Some((file.to_owned(), name.to_owned(), named))
}

#[test]
fn an_import_brings_the_members_of_its_module_or_those_that_it_lists() {
    let scores = functions(&["tally", "reset"]);
    let of = |rows: &[String], name: &str| meant("", &[("a.kt", &imports(rows)), ("scores.kt", &scores), ("other.kt", &functions(&["tally"]))], name);
    assert_eq!(of(&[within("scores.kt", "")], "tally"), found("scores.kt", "tally", false));
    assert_eq!(of(&[within("scores.kt", r#","names":["tally"]"#)], "tally"), found("scores.kt", "tally", true));
    assert_eq!(of(&[within("scores.kt", r#","names":["reset"]"#)], "tally"), None);
    assert_eq!(of(&[within("scores.kt", r#","except":["tally"]"#)], "tally"), None);
    assert_eq!(of(&[within("scores.kt", "")], "lost"), None);
    assert_eq!(of(&[within("scores.kt", ""), within("other.kt", "")], "tally"), None, "two modules bring it");
    assert_eq!(of(&[within("scores.kt", ""), within("scores.kt", r#","names":["tally"]"#)], "tally"), found("scores.kt", "tally", true), "the later one says");
    assert_eq!(of(&[], "tally"), None);
    let renamed = import("scores.kt", r#""aliases":{"count":"tally"},"inScope":{"module":"scores.kt","names":["tally"]}"#);
    let by = |name: &str| of(std::slice::from_ref(&renamed), name);
    assert!([by("count"), by("tally")].iter().all(|by| *by == found("scores.kt", "tally", true)));
}

#[test]
fn an_import_that_binds_the_name_itself_goes_before_one_that_brings_a_whole_module() {
    let (scores, club) = (functions(&["tally", "Club"]), classes(&[class("Club", [1, 9], &[], "")]));
    let binds = import("club.kt", r#""specifiers":["Club"]"#);
    let of = |rows: &[String]| meant("", &[("a.kt", &imports(rows)), ("scores.kt", &scores), ("club.kt", &club)], "Club");
    assert_eq!(of(&[within("scores.kt", ""), binds.clone()]), found("club.kt", "Club", true));
    assert_eq!(of(&[within("scores.kt", r#","names":["Club"]"#), binds]), found("scores.kt", "Club", true), "it lists the name too");
    let lost = imports(&[within("scores.kt", ""), import("lost.kt", r#""specifiers":["Club"]"#)]);
    assert_eq!(meant("", &[("a.kt", &lost), ("scores.kt", &scores)], "Club"), None, "a class of a library");
}

#[test]
fn a_module_hands_on_what_it_has_in_scope_where_it_says_so() {
    let through = |more: &str| imports(&[within("hub.kt", more)]);
    let hub = |more: &str| imports(&[within("scores.kt", more)]);
    let transitive = r#","transitive":true"#;
    let of = |own: &str, next: &str| meant("", &[("a.kt", &through(own)), ("hub.kt", &hub(next)), ("scores.kt", &functions(&["tally"]))], "tally");
    assert_eq!(of(transitive, transitive), found("scores.kt", "tally", false));
    assert_eq!([of("", transitive), of(transitive, "")], [None, None]);
    // A ring of modules ends.
    let ring = [("a.kt", through(transitive)), ("hub.kt", imports(&[within("a.kt", transitive), within("hub.kt", transitive)]))];
    assert_eq!(meant("", &borrowed(&ring), "tally"), None);
}

#[test]
fn a_part_of_a_library_has_the_names_of_the_library_and_of_its_imports_in_scope() {
    let library = fields(&[&functions(&["whistle"]), &imports(&[within("a.kt", r#","shared":true"#), within("scores.kt", "")])]);
    let files = [("a.kt", ""), ("league.kt", library.as_str()), ("scores.kt", &functions(&["tally"]))];
    assert_eq!(meant("", &files, "whistle"), found("league.kt", "whistle", false));
    assert_eq!(meant("", &files, "tally"), found("scores.kt", "tally", false));
    with_run(Given { language: "kotlin", ..Given::of(&PATH_HOOKS, BY_PATH, &files) }, |cx| {
        assert_eq!(cx.scope_libraries(cx.file_of("a.kt")).unwrap(), [cx.file_of("league.kt")]);
        assert!(cx.scope_libraries(cx.file_of("scores.kt")).unwrap().is_empty());
    });
}

#[test]
fn the_type_whose_members_are_in_scope_is_none_of_them() {
    let of = |rows: &[String]| {
        let held = fields(&[r#""packageName":"league""#, &classes(rows)]);
        meant(r#""importsDeclaredPackages":true"#, &[("a.kt", &imports(&[within("league.Scores", "")])), ("scores.kt", &held)], "Scores")
    };
    assert_eq!(of(&[class("Scores", [1, 9], &[], "")]), None);
    let within = class("Scores", [2, 3], &[], "");
    assert_eq!(of(&[class("Cup", [1, 9], &[], ""), within]), None, "the package has no such type at its top");
}

#[test]
fn a_function_of_the_own_package_hides_what_a_module_brings_as_a_whole() {
    let of = |more: &str, stated: &str| {
        let own = imports(&[within("kit/scores.kt", more)]);
        let files = [("a.kt", own.as_str()), ("b.kt", &functions(&["tally"])), ("kit/scores.kt", &functions(&["tally"]))];
        meant(stated, &files, "tally")
    };
    let package = r#""packageScope":true"#;
    assert_eq!(of("", package), None);
    assert_eq!(of(r#","names":["tally"]"#, package), found("kit/scores.kt", "tally", true));
    assert_eq!(of("", ""), found("kit/scores.kt", "tally", false));
}

/// The types that every file of the sub-project of `a.cs` has in scope.
fn everywhere(path: &str, files: &[(&str, &str)], implicit: &[&str]) -> Vec<String> {
    let project =
        format!(r#"[{{"id":"app","root":"app","implicitImports":[{}]}}]"#, implicit.iter().map(|name| format!(r#""{name}""#)).collect::<Vec<_>>().join(","));
    let given = Given { language: "csharp", stated: r#""nestedPackageLookup":true"#, files, sub_projects: &project, ..Given::default() };
    with_run(given, |cx| cx.project_static_scopes(cx.file_of(path)).iter().map(|name| cx.run.texts.get(*name).to_owned()).collect())
}

#[test]
fn a_sub_project_can_have_the_members_of_a_type_in_scope_in_all_its_files() {
    let app = r#""projectId":"app""#;
    let wide = |module: &str| {
        let row = import(module, &format!(r#""projectWide":true,"inScope":{{"module":"{module}"}}"#));
        fields(&[app, &imports(&[row])])
    };
    let scores = fields(&[app, r#""packageName":"League""#, &classes(&[class("Scores", [1, 9], &[], "")])]);
    let (in_file, in_test) = (wide("League.Kits"), wide("League.Mocks"));
    let files = [("app/a.cs", app), ("app/b.cs", &in_file), ("app/Tests/c.test.cs", &in_test), ("app/d.cs", &scores), ("e.cs", r#""projectId":"other""#)];
    let implicit = ["global::League . Scores", "League.Lost", "League.Kits"];
    assert_eq!(everywhere("app/a.cs", &files, &implicit), ["League.Kits", "global::League . Scores"], "a class of the sub-project only");
    assert_eq!(everywhere("app/Tests/c.test.cs", &files, &implicit), ["League.Kits", "League.Mocks", "global::League . Scores"]);
    assert_eq!(everywhere("e.cs", &files, &implicit), [""; 0]);
    let given = Given { language: "csharp", files: &files, ..Given::default() };
    with_run(given, |cx| assert!(cx.project_static_scopes(cx.file_of("app/a.cs")).is_empty(), "the language has no such imports"));
}
