use super::other_file::step_at;
use super::*;
use crate::tests::with_shared;

/// What the step says of the call of `play` in `a.go`, line 5, beside the other files.
fn of(stated: &str, own: &str, others: &[(&str, &str)]) -> String {
    let shared = r#""languageOfExtension":{".go":"go"},"familyOfExtension":{"go":"pitch"}"#;
    let files: Vec<(&str, &str)> = [("a.go", own)].into_iter().chain(others.iter().copied()).collect();
    with_shared(
        shared,
        Given { stated, files: &files, ..Given::default() },
        |_, _| (),
        |cx| {
            let site = cx.site("a.go", "play", 5);
            step_at(cx, site, |cx, site, asked, found| cx.by_the_written_path(site, asked, found), |_, _| ()).unwrap()
        },
    )
}

fn playing(name: &str, more: &str) -> String {
    list("functions", &[function("play", [1, 9], &fields(&[&calls(name, 5, ""), more]))])
}

fn club() -> String {
    list("classes", &[class("Club", [20, 28], &[function("find", [21; 2], "")], "")])
}

#[test]
fn a_class_that_no_import_names_has_the_member() {
    let club = club();
    let of = |stated: &str, more: &str, name: &str| of(stated, &playing(name, more), &[("b.go", &club)]);
    let found = "b.go Club.find:21 ClassName Inferred";
    assert_eq!([of("", "", "Club.find"), of("", "", "Club.lose"), of("", "", "find")], [found, "on", "on"]);
    assert_eq!(of("", r#""localTypes":[{"name":"Club","type":"Kit"}]"#, "Club.find"), "on", "a local of another type has the name");
}

#[test]
fn a_path_that_lost_its_first_names_is_no_class() {
    let club = club();
    let own = list("functions", &[function("play", [1, 9], &calls("Club.find", 5, r#""receiverCut":true"#))]);
    assert_eq!(of(r#""valuePathsNameNoType":true"#, &own, &[("b.go", &club)]), "on");
    assert_eq!(of("", &own, &[("b.go", &club)]), "b.go Club.find:21 ClassName Inferred");
}

#[test]
fn a_class_of_a_library_ends_the_search() {
    let club = fields(&[r#""packageName":"home""#, &club()]);
    let own = fields(&[&playing("Club.find", ""), r#""imports":[{"source":"vendor.Club","specifiers":["Club"]}]"#]);
    assert_eq!(of(r#""importsDeclaredPackages":true"#, &own, &[("b.go", &club)]), "none");
}

#[test]
fn a_path_of_a_package_comes_before_a_namesake() {
    let (home, away) = (fields(&[r#""packageName":"league.home""#, &club()]), fields(&[r#""packageName":"league.away""#, &club()]));
    let files = [("b.go", home.as_str()), ("c.go", &away)];
    assert_eq!(of(r#""importsDeclaredPackages":true"#, &playing("league.away.Club.find", ""), &files), "c.go Club.find:21 DeepQualified Extracted");
    let own = fields(&[r#""packageName":"league""#, &playing("away.Club.find", "")]);
    assert_eq!(of(r#""nestedPackageLookup":true"#, &own, &files), "c.go Club.find:21 ClassName Inferred");
}
