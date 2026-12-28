use super::{having, holds, linked, linked_beside, or_miss, package, plain, playing, Rule, BY_PATH_OF_NAME};
use crate::calls::guards::set;
use crate::calls::CallAt;
use crate::tests::{classes, fields, function, import, import_within, importing, imports, list, renaming, BY_PATH, PATH_HOOKS};
use link_api::Hooks;

const MEMBER: Rule = |cx, site, parts| cx.class_name_member(site, parts, false, None, None, false);

/// What the call of `play` in `a.scala` names among the other files.
fn of(stated: &str, own: &str, others: &[(&str, &str)]) -> String {
    linked_beside(MEMBER, stated, own, others)
}

fn club(line: u32) -> String {
    classes(&[having("Club", line, &["find"], "")])
}

const FOUND: &str = "b Club.find:21 ClassName Inferred";

#[test]
fn a_class_has_the_member_that_the_call_names() {
    let (find, club) = (playing("Club.find", ""), club(20));
    assert_eq!(of("", &find, &[("b.scala", &club)]), FOUND);
    assert_eq!(of("", &playing("Club.lose", ""), &[("b.scala", &club)]), "none");
    assert_eq!(of("", &playing("Kit.find", ""), &[("b.scala", &club)]), "none");
    let hidden = classes(&[having("Club", 20, &["find"], r#""markers":["private"]"#)]);
    assert_eq!(of("", &find, &[("b.scala", &hidden)]), "none", "it is private there");
    assert_eq!(of("", &find, &[("b.other", &club)]), "b.other Club.find:21 ClassName Inferred", "a file of no family");
    assert_eq!(of("", &find, &[("tests/b.scala", &club)]), "none", "of a test");
}

#[test]
fn the_nearest_of_several_files_answers() {
    let (find, club) = (playing("Club.find", ""), club(20));
    let of = |own: &str, paths: [&str; 2]| {
        let files = [("cup/a.scala", own), (paths[0], club.as_str()), (paths[1], &club)];
        let link = linked(MEMBER, (&PATH_HOOKS, BY_PATH, ""), "play", &files);
        link.split(' ').next().unwrap().to_string()
    };
    assert_eq!(of(&find, ["away/b.scala", "cup/c.scala"]), "cup/c");
    let imports_far = fields(&[&find, &importing(&["home/c.scala"])]);
    assert_eq!([of(&find, ["away/b.scala", "home/c.scala"]), of(&imports_far, ["away/b.scala", "home/c.scala"])], ["away/b", "home/c"], "two are as near");
    assert_eq!(of(&find, ["home/copy.scala", "home/club.scala"]), "home/club", "a copy beside the file that has the name");
}

#[test]
fn modules_that_are_as_near_are_a_guess() {
    let (find, club) = (playing("Club.find", ""), club(20));
    let files = [("b.scala", club.as_str()), ("c.scala", &club)];
    assert_eq!(of(r#""modulesAsReceivers":true"#, &find, &files), "b Club.find:21 ClassName Ambiguous");
    assert_eq!(of("", &find, &files), FOUND);
    assert_eq!(of(r#""modulesAsReceivers":true"#, &find, &files[..1]), FOUND);
}

#[test]
fn a_file_of_another_sub_project_has_to_be_imported() {
    let (find, far) = (playing("Club.find", ""), fields(&[&club(20), r#""projectId":"away""#]));
    let imports_it = fields(&[&find, &importing(&["b.scala"])]);
    assert_eq!([of(BY_PATH, &find, &[("b.scala", &far)]), of(BY_PATH, &imports_it, &[("b.scala", &far)])], ["none", FOUND]);
}

#[test]
fn an_import_gives_a_class_another_name() {
    let own = |source: &str| fields(&[&playing("Side.find", ""), &imports(&[import(source, r#""specifiers":["Side"],"aliases":{"Side":"Club"}"#)])]);
    assert_eq!(of(BY_PATH, &own("b.scala"), &[("b.scala", &club(20))]), FOUND);
}

#[test]
fn the_class_can_be_written_by_the_end_of_its_name() {
    let league = classes(&[having("League::Club", 20, &["find"], "")]);
    let found = "b League::Club.find:21 ClassName Inferred";
    assert_eq!(of("", &playing("Club.find", ""), &[("b.scala", &league)]), found, "the last name alone");
    let deep = classes(&[having("Home::League::Club", 20, &["find"], "")]);
    assert_eq!(of("", &playing("League::Club.find", ""), &[("b.scala", &deep)]), "b Home::League::Club.find:21 ClassName Inferred");
    assert_eq!(of("", &playing("::League::Club.find", ""), &[("b.scala", &league)]), found, "from the outermost scope");
    let nested = classes(&[having("Club", 22, &["find"], ""), crate::tests::class("League", [20, 40], &[], "")]);
    assert_eq!(of("", &playing("League::Club.find", ""), &[("b.scala", &nested)]), "b Club.find:23 ClassName Inferred", "in the body of the module");
    let beside = classes(&[having("Club", 50, &["find"], ""), crate::tests::class("League", [20, 40], &[], "")]);
    assert_eq!(of("", &playing("League::Club.find", ""), &[("b.scala", &beside)]), "none");
}

#[test]
fn the_scopes_of_the_caller_choose_between_namesakes() {
    let lexical = r#""has":{"lexicalConstants":true}"#;
    let of = |own: &str, others: &[(&str, &str)]| {
        let files: Vec<(&str, &str)> = [("a.scala", own)].into_iter().chain(others.iter().copied()).collect();
        linked(MEMBER, (&BY_PATH_OF_NAME, lexical, ""), "play", &files)
    };
    let own = |open: &str| fields(&[&playing("Club.find", ""), &classes(&[crate::tests::class(open, [1, 9], &[], "")])]);
    let (top, league) = (club(20), classes(&[having("League::Club", 30, &["find"], "")]));
    assert_eq!(of(&own("Cup"), &[("b.scala", &top), ("c.scala", &league)]), FOUND);
}

#[test]
fn the_name_of_an_import_is_no_registered_class() {
    let registered = classes(&[having("Club", 20, &["find"], r#""registered":true"#)]);
    let bound = fields(&[&playing("Club.find", ""), &imports(&[import("vendor", r#""specifiers":["Club"]"#)])]);
    assert_eq!(of("", &playing("Club.find", ""), &[("b.scala", &registered)]), FOUND);
    assert_eq!(of("", &bound, &[("b.scala", &registered)]), "none");

    // On the line of the call, where the function itself imports.
    let rule: Rule = |cx, site, parts| {
        let _here = set(&cx.caches.calls.call_at, Some(CallAt { file: site.file, symbol: site.symbol, line: site.line, column: None }));
        MEMBER(cx, site, parts)
    };
    let of = |rows: &[String]| linked_beside(rule, "", &fields(&[&playing("Club.find", ""), &imports(rows)]), &[("b.scala", &registered)]);
    let within = || import_within([30, 40], "vendor", r#""specifiers":["Club"]"#);
    let rows = [renaming("vendor", "Club"), import("kit", r#""isNamespace":true"#), within()];
    assert_eq!([of(&rows), of(&rows[..2])], [FOUND, "none"], "the caller renames it");
    assert_eq!(of(&[renaming("vendor", "Club"), within()]), "none", "only another function binds it, and no import brings every name");
}

#[test]
fn a_package_says_which_of_two_classes_is_meant() {
    let in_package = |name: &str| package(name, &club(20));
    let (home, away) = (in_package("home"), in_package("away"));
    let files = [("b.scala", home.as_str()), ("c.scala", &away)];
    let own = package("away", &playing("Club.find", ""));
    let away = "c Club.find:21 ClassName Inferred";
    assert_eq!(of(r#""nestedPackageLookup":true"#, &own, &files), away);
    assert_eq!(of(r#""nestedPackageLookup":true"#, &package("cup", &playing("Club.find", "")), &files), "none", "no level decides");
    assert_eq!(of(r#""importsDeclaredPackages":true"#, &own, &files), away);
    assert_eq!(of("", &own, &files), FOUND, "the language says nothing of them");
}

#[test]
fn a_member_comes_from_a_base_or_through_the_owner() {
    let (team, club) = (having("Team", 40, &["find"], ""), having("Club", 20, &[], r#""extends":"Team""#));
    assert_eq!(of("", &playing("Club.find", ""), &[("b.scala", &classes(&[club, team]))]), "b Team.find:41 Inheritance Inferred");

    let nested = classes(&[
        crate::tests::class("Right", [20, 39], &[], ""),
        having("Builder", 22, &["build"], ""),
        crate::tests::class("Left", [40, 59], &[], ""),
        having("Builder", 42, &["build"], ""),
    ]);
    let line = |name: &str| of("", &playing(name, ""), &[("b.scala", &nested)]).split([':', ' ']).nth(2).map(str::to_string);
    assert_eq!([line("Right.Builder.build"), line("Left.Builder.build")].map(Option::unwrap), ["23", "43"]);
    assert_eq!(of("", &playing("Right.Builder.lose", ""), &[("b.scala", &nested)]), "none");
}

#[test]
fn a_nested_class_without_the_member_is_reported() {
    let of = |bases: &str| {
        let nested = classes(&[crate::tests::class("Right", [20, 39], &[], ""), having("Builder", 22, &["build"], bases)]);
        let rule: Rule = |cx, site, parts| {
            let mut missed = false;
            let link = cx.class_name_member(site, parts, false, Some(&mut missed), None, false)?;
            or_miss(cx, site, link, missed)
        };
        linked(rule, (&Hooks::NONE, "", ""), "play", &[("a.scala", &playing("Right.Builder.lose", "")), ("b.scala", &nested)])
    };
    assert_eq!([of(""), of(r#""extends":"Kit""#)], ["a miss:0 Direct Inferred", "none"], "a base may have it");
}

#[test]
fn a_call_that_builds_the_class_runs_its_constructor() {
    let stated = r#""constructorCalls":["new"]"#;
    let new = playing("Club.new", "");
    let built = |methods: &str| classes(&[format!(r#"{{"name":"Club","line":20,"endLine":28,{methods}}}"#)]);
    let init = built(&list("methods", &[function("init", [22, 22], r#""isConstructor":true"#)]));
    assert_eq!(of(stated, &new, &[("b.scala", &init)]), "b Club.init:22 Constructor Inferred");
    assert_eq!(of(stated, &new, &[("b.scala", &classes(&[plain("Club")]))]), "b Club:1 Constructor Inferred", "it writes none");
    assert_eq!(of("", &new, &[("b.scala", &init)]), "none", "the language says nothing of the name");
    let reopens = r#""constructorCalls":["new"],"reopenableClasses":["Club"]"#;
    assert_eq!(of(reopens, &new, &[("b.scala", &classes(&[plain("Club")]))]), "none", "the file only adds to a class of the language");
    assert_eq!(of(reopens, &new, &[("b.scala", &holds(&[having("Club", 20, &[], r#""extends":"Team""#)], ""))]), "b Club:20 Constructor Inferred");
}
