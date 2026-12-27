use super::{meant, package, plain, BY_PATH_OF_NAME};
use crate::tests::{classes, fields, importing, with_run, Given, BY_PATH, PATH_HOOKS};
use link_api::Hooks;

const TEST: &str = "tests/pitch.scala";

/// What `Club` can mean in `own`, beside a `Club` of production code and one of a test.
fn of((hooks, stated): (&'static Hooks, &str), own: (&str, &str), real: &str, test: (&str, &str)) -> Vec<String> {
    let files = [own, ("app/club.scala", real), test];
    with_run(Given { language: "scala", hooks, stated, files: &files, ..Given::default() }, |cx| meant(cx, "Club", "Club"))
}

fn club() -> String {
    classes(&[plain("Club")])
}

#[test]
fn the_class_of_a_test_is_none_of_production_code() {
    let club = club();
    let of = |own: &str| of((&Hooks::NONE, ""), (own, ""), &club, (TEST, &club));
    assert_eq!(of("app/a.scala"), ["app/club.scala"]);
    assert_eq!(of("tests/a.scala"), ["app/club.scala", TEST], "a test keeps them all");
    assert_eq!(of("testdata/a.scala"), ["app/club.scala", TEST], "and so does test data");
}

#[test]
fn an_import_that_leads_to_the_test_points_at_it() {
    let club = club();
    let of = |stated: &str, own: &str, helper: &str| {
        let files = [("app/a.scala", own), ("app/club.scala", &club), (TEST, &club), ("tests/setup.scala", helper), ("app/plain.scala", helper)];
        with_run(Given { language: "scala", hooks: &PATH_HOOKS, stated, files: &files, ..Given::default() }, |cx| meant(cx, "Club", "Club"))
    };
    let both = ["app/club.scala", TEST];
    // A file that declares nothing only hands on what it imports.
    let to_test = fields(&[&importing(&[TEST]), &classes(&[plain("Kit")])]);
    assert_eq!(of(BY_PATH, &to_test, ""), both);
    assert_eq!(of(BY_PATH, "", &to_test), ["app/club.scala"], "another file imports it");
    assert_eq!(of(BY_PATH, &importing(&["tests/setup.scala"]), &to_test), both, "a test that it imports does");
    assert_eq!(of(BY_PATH, &importing(&["app/plain.scala"]), &to_test), ["app/club.scala"], "production code between them says nothing");
    let scoped = r#""importsNameDirectories":true,"directoryScope":true,"testFilePatterns":[{"source":"^tests/","flags":""}],"has":{"importedFile":true}"#;
    assert_eq!(of(scoped, &to_test, ""), ["app/club.scala"], "packages keep their tests out of every import");
}

#[test]
fn a_part_of_a_type_stays_with_the_part_that_is_meant() {
    let (club, part) = (club(), fields(&[&club(), &importing(&[TEST])]));
    let of = |stated: &str| {
        let own = importing(&[TEST]);
        let files = [("app/a.scala", own.as_str()), (TEST, &club), ("tests/part.scala", &part), ("tests/other.scala", &club)];
        with_run(Given { language: "scala", hooks: &PATH_HOOKS, stated, files: &files, ..Given::default() }, |cx| meant(cx, "Club", "Club"))
    };
    assert_eq!(of(r#""typesSpanFiles":true,"has":{"importedFile":true}"#), [TEST, "tests/part.scala"]);
    assert_eq!(of(BY_PATH), [TEST]);
}

#[test]
fn a_class_whose_name_says_test_is_meant_by_it() {
    let of = |class: &str, path: &str| {
        let holds = classes(&[plain(class)]);
        let files = [("app/a.scala", ""), (path, holds.as_str())];
        with_run(Given { language: "scala", files: &files, ..Given::default() }, |cx| !meant(cx, class, class).is_empty())
    };
    assert!(of("TestMatch", "tests/TestMatch.scala"), "the word of the folder");
    assert!(of("MatchTESTRun", "test/MatchTESTRun.scala"), "a run of capitals is one word");
    assert!(of("MatchTest", "src/MatchTest.scala"), "the file is a test by its name");
    assert!(!of("Contest", "tests/Contest.scala"), "a part of a word is none");
    assert!(!of("TestMatch", "tests/Kit.scala"), "the file is named after something else");
}

#[test]
fn a_package_or_a_build_unit_can_hold_the_test() {
    let (test, own) = (package("cup.home", &club()), package("cup.home.kit", ""));
    let of = |stated: &str, own: &str| of((&Hooks::NONE, stated), ("app/a.scala", own), "", (TEST, &test)).len() == 1;
    let imports = |source: &str, package_of: &str| package(package_of, &importing(&[source]));
    assert!(of("", &imports("cup.home", "away")) && of("", &imports("cup.home.*", "away")) && of("", &imports("cup.home._", "away")));
    assert!(!of("", &imports("cup.home.Kit", "away")) && !of("", &imports("home", "cup.app")));
    assert!(of(r#""importsRelativeToPackage":true"#, &imports("home", "cup.app")), "from a package around the caller on");

    assert!(!of("", &package("cup.home", "")), "the language says nothing of its packages");
    assert!(of(r#""importsNamePackages":true"#, &package("cup.home", "")) && of(r#""importsDeclaredPackages":true"#, &package("cup.home", "")));
    assert!(!of(r#""importsNamePackages":true"#, &own), "another package");
    let main = r#""importsNamePackages":true,"mainSourceRoots":[{"source":"^app/","flags":""}]"#;
    assert!(!of(main, &package("cup.home", "")), "the main sources build without the tests");

    assert!(of(r#""nestedPackageLookup":true"#, &own) && !of(r#""nestedPackageLookup":true"#, &package("cup.homely", "")));
    assert!(of(r#""typesShareProject":true"#, ""));
    assert!(!of(r#""typesShareProject":true"#, r#""projectId":"away""#), "another sub-project");
}

#[test]
fn a_namespace_of_the_project_points_at_the_class_of_a_test() {
    let of = |hooks: &'static Hooks, stated: &str, (written, class): (&str, &str), own: &str, real: &str| {
        let holds = classes(&[plain(class)]);
        let files = [("app/a.scala", own), ("app/real.scala", real), (TEST, holds.as_str())];
        with_run(Given { language: "scala", hooks, stated, files: &files, ..Given::default() }, |cx| meant(cx, written, class).contains(&TEST.to_string()))
    };
    let declares = r#""importsNameDeclarations":true"#;
    let real = classes(&[plain("League.Kit")]);
    let dotted = |stated: &str, class: &str| of(&Hooks::NONE, stated, (class, class), "", &real);
    assert!(dotted(declares, "League.Club") && !dotted("", "League.Club"));
    assert!(!dotted(declares, "Away.Club") && !dotted(declares, "League"), "no production file has the first name");

    let lexical = r#""has":{"lexicalConstants":true}"#;
    let league = classes(&[plain("League")]);
    let scoped = |stated: &str, written: &str, class: &str, own: &str| of(&BY_PATH_OF_NAME, stated, (written, class), own, "");
    assert!(scoped(lexical, "Club", "League::Club", &league) && !scoped("", "Club", "League::Club", &league));
    assert!(!scoped(lexical, "Club", "League::Club", ""), "the namespace is not open at the call");
    assert!(!scoped(lexical, "Club", "Away::Club", &league));
    assert!(scoped(lexical, "Cup::Club", "League::Cup::Club", &league) && scoped(lexical, "Home::Club", "League::Cup::Club", &league), "the first names agree");
}

#[test]
fn a_copy_goes_behind_the_file_that_is_named_after_the_class() {
    let holds = classes(&[plain("Club")]);
    let of = |paths: &[&str]| {
        let files: Vec<(&str, &str)> = paths.iter().map(|path| (*path, holds.as_str())).collect();
        with_run(Given { language: "scala", files: &files, ..Given::default() }, |cx| {
            let mut files = cx.tables.class_files.of(cx.name("Club")).to_vec();
            let near = |a, b| Ok(!cx.run.path(a).contains("far") && !cx.run.path(b).contains("far"));
            cx.copies_last(&mut files, cx.name("Club"), near).unwrap();
            files.iter().map(|file| cx.run.path(*file).to_string()).collect::<Vec<_>>()
        })
    };
    assert_eq!(of(&["app/Copy.scala", "app/Club.scala"]), ["app/Club.scala", "app/Copy.scala"]);
    assert_eq!(of(&["app/Club.scala", "app/Copy.scala"]), ["app/Club.scala", "app/Copy.scala"]);
    assert_eq!(of(&["cup/Copy.scala", "app/Club.scala"]), ["cup/Copy.scala", "app/Club.scala"], "of two folders");
    assert_eq!(of(&["app/far.scala", "app/Club.scala"]), ["app/far.scala", "app/Club.scala"], "one is nearer");
}
