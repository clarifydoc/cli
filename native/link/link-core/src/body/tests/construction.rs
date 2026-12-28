use super::other_file::step_at;
use super::*;
use crate::tests::{import, imports, playing, renaming, with_shared};
use link_api::{Hooks, ImportedDirectory};

/// What the step says of the one call on line 5 of the first file, made by `caller`.
fn step(given: Given, caller: &str) -> Res<String> {
    let shared = format!(r#""languageOfExtension":{{".go":"{}"}},"familyOfExtension":{{"go":"pitch"}}"#, given.language);
    let ask = |cx: Cx| {
        let site = cx.site(cx.run.path(cx.run.files()[0].file_path), caller, 5);
        let said = step_at(cx, site, |cx, site, asked, found| cx.as_a_construction(site, asked, found), |_, _| ())?;
        Ok(said.replace(".go ", " ").replace(" Constructor Inferred", "").replace(" Constructor Extracted", "!"))
    };
    with_shared(&shared, given, |_, _| (), ask)
}

fn made(name: &str, line: u32, constructor: &str, more: &str) -> String {
    class(name, [line, line + 8], &[function(constructor, [line + 1; 2], r#""isConstructor":true"#)], more)
}

fn holds(classes: &[&str], more: &str) -> String {
    fields(&[&list("classes", classes), more])
}

/// The call of `play` in `app.go` with the other files of the run.
fn of(language: &str, stated: &str, play: &str, others: &[(&str, String)]) -> String {
    let files: Vec<(&str, &str)> = [("app.go", play)].into_iter().chain(others.iter().map(|(path, holds)| (*path, holds.as_str()))).collect();
    step(Given { language, stated, files: &files, ..Given::default() }, "play").unwrap()
}

#[test]
fn the_text_of_a_call_says_what_it_builds() {
    let club = [("club.go", holds(&[&made("Club", 20, "constructor", "")], ""))];
    let of = |name: &str| of("go", "", &playing(name, ""), &club);
    for name in ["new Club", "New Club", "new   Club", "new \\\\Club", "new Club<Kit>", "new Club<Kit<Home>>", "Club"] {
        assert_eq!(of(name), "club Club.constructor:21", "{name}");
    }
    for name in ["newClub", "new", "new Club<", "new Club<Kit", "new Club()", "rival.Club", "Player"] {
        assert_eq!(of(name), "on", "{name}");
    }
}

#[test]
fn a_literal_runs_no_constructor() {
    let club = [("club.go", holds(&[&made("Club", 20, "constructor", "")], ""))];
    let literal = r#""construction":"literal""#;
    assert_eq!(of("go", "", &playing("Club", literal), &club), "club Club:20");
    let own = |name: &str| fields(&[&playing(name, literal), &holds(&[&made("Club", 20, "constructor", "")], "")]);
    assert_eq!(of("go", "", &own("Club"), &[]), "app Club.constructor:21!");
}

#[test]
fn a_package_that_is_written_decides_between_two_namesakes() {
    let in_package = |line: u32, name: &str| holds(&[&made("Club", line, "constructor", "")], &format!(r#""packageName":"{name}""#));
    let clubs = [("home.go", in_package(20, "example.home")), ("away.go", in_package(40, "example.away"))];
    let of = |name: &str| of("go", "", &playing(name, ""), &clubs);
    assert_eq!(of("new home.Club"), "home Club.constructor:21", "a path may leave out what stands before it");
    assert_eq!(of("new example\\\\away\\\\Club"), "away Club.constructor:41!", "the whole path is as certain as an import");
    assert_eq!(of("example.away.Club"), "away Club.constructor:41!", "a path of packages needs no `new`");
    assert_eq!([of("away.Club"), of("example.Away.Club")], ["on", "on"], "a receiver with its member");
    assert_eq!(of("new System.Threading.Club"), "none", "a class of a library");
}

#[test]
fn the_own_file_comes_before_what_an_import_and_the_project_have() {
    let club = |line: u32| made("Club", line, "constructor", "");
    let own = fields(&[&playing("new Club", ""), &holds(&[&club(20)], "")]);
    assert_eq!(of("go", "", &own, &[("club.go", holds(&[&club(40)], ""))]), "app Club.constructor:21!");
    let library = fields(&[&playing("Club", ""), r#""imports":[{"source":"vendor.Club","specifiers":["Club"]}]"#]);
    assert_eq!(
        of("go", r#""singleTypeImportsShadowPackage":true"#, &library, &[("club.go", holds(&[&club(40)], ""))]),
        "on",
        "the name is the one of the library"
    );
}

#[test]
fn a_namespace_that_is_written_is_never_left_for_a_namesake() {
    let in_namespace = |line: u32, name: &str| holds(&[&made("Club", line, "Club", &format!(r#""namespace":"{name}""#))], "");
    let clubs = [("home.go", in_namespace(20, "home")), ("away.go", in_namespace(40, "away"))];
    let of = |receiver: &str| of("cpp", "", &playing("Club", &format!(r#""receiverType":"{receiver}""#)), &clubs);
    assert_eq!([of("home::Club"), of("::away::Club")], ["home Club.Club:21", "away Club.Club:41"]);
    assert_eq!(of("cup::Club"), "none", "no declaration bears it out");
}

#[test]
fn a_nested_class_is_built_by_its_path() {
    let nests = |name: &str, line: u32| holds(&[&made(name, line, "constructor", "")], "");
    let given = |name: &str, separator: &str, others: &[(&str, String)]| {
        let play = playing(name, "");
        let files: Vec<(&str, &str)> = [("app.go", play.as_str())].into_iter().chain(others.iter().map(|(path, holds)| (*path, holds.as_str()))).collect();
        let loaded = format!(r#""nestedTypePaths":true{separator}"#);
        step(Given { language: "swift", loaded: &loaded, files: &files, ..Given::default() }, "play").unwrap()
    };
    let table = [("table.go", nests("Table::Row", 20)), ("row.go", nests("Row", 40))];
    assert_eq!(given("Table.Row", "", &table), "table Table::Row.constructor:21");
    let dotted = r#","nestedTypeSeparator":".""#;
    assert_eq!(given("Club.Table.Row", dotted, &table), "table Table::Row.constructor:21", "a module may lead the path");
    assert_eq!(given("Club.Table.Row", "", &table), "on");
    let bare = [("table.go", holds(&[&class("Table::Row", [20, 29], &[], "")], ""))];
    assert_eq!(given("Table.Row", dotted, &bare), "table Table::Row:20", "it declares no constructor");
}

#[test]
fn an_owner_that_is_written_nests_the_class() {
    let paths = r#""ownerPathTypes":true"#;
    let right = [
        ("right.go", holds(&[&class("Right", [10, 60], &[], ""), &made("Builder", 20, "constructor", "")], "")),
        ("left.go", holds(&[&made("Builder", 40, "constructor", "")], "")),
    ];
    let of = |stated: &str, name: &str| of("java", stated, &playing(name, ""), &right);
    assert_eq!(of(paths, "new Right.Builder"), "right Builder.constructor:21");
    assert_eq!(of(paths, "new Wrong.Builder"), "none", "never a namesake");
}

#[test]
fn a_class_around_the_caller_nests_the_one_it_builds() {
    let lap = made("LapLog::Lap", 20, "constructor", "");
    let log = class("LapLog", [1, 40], &[function("play", [2, 9], &calls("new Lap", 5, ""))], "");
    let other = holds(&[&made("Lap", 50, "constructor", "")], "");
    let play = holds(&[&log, &lap], "");
    let given = Given { language: "cpp", files: &[("app.go", &play), ("lap.go", &other)], ..Given::default() };
    assert_eq!(step(given, "LapLog.play").unwrap(), "app LapLog::Lap.constructor:21");
}

#[test]
fn a_package_that_the_function_renames_is_what_another_import_binds() {
    const PACKAGES: Hooks = Hooks { package_directory: Some(|_, source, _, _| ImportedDirectory::At(source.to_string())), ..Hooks::NONE };
    let of = |rows: &[String]| {
        let club = |line: u32| holds(&[&made("Club", line, "constructor", "")], "");
        let (play, home, away) = (fields(&[&playing("new kit.Club", ""), &imports(rows)]), club(20), club(40));
        let files = [("app.go", play.as_str()), ("home/club.go", &home), ("away/club.go", &away)];
        let stated = r#""importsNameDirectories":true,"directoryScope":true,"packageEcosystems":["npm"],"has":{"packageDirectory":true}"#;
        step(Given { language: "go", hooks: &PACKAGES, stated, files: &files, ..Given::default() }, "play").unwrap()
    };
    let rows = [import("home", r#""specifiers":["kit"]"#), renaming("away", "kit")];
    assert_eq!([of(&rows), of(&rows[1..])], ["home/club Club.constructor:21", "away/club Club.constructor:41"]);
}
