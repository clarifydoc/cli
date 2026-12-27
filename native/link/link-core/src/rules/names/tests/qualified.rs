//! `qualified.rs`

use super::*;
use crate::tests::{class, function, imports, list};

#[test]
fn a_type_behind_a_package_is_that_of_the_folder_that_the_file_imports() {
    let kit = classes(&["Kit"]);
    let of = |import: &str, written: &str, paths: &[&str]| {
        let user = imports(&[import]);
        let files: Vec<(&str, &str)> = [("user.x", &*user)].into_iter().chain(paths.iter().map(|path| (*path, &*kit))).collect();
        with(r#""typesSpanFiles":true,"typePartsInDirectory":true"#, &files, |cx| {
            cx.qualified_type_ref(cx.name(written), cx.name("Kit"), cx.file_of("user.x")).unwrap().map(|class| shown(cx.run, class))
        })
    };
    let squad = crate::tests::import("example.com/league/squad", "");
    let both = ["home/squad/kit.x", "league/squad/kit.x", "cup/kit.x"];
    assert_eq!(of(&squad, "*squad.Kit", &both).unwrap(), "league/squad/kit.x Kit", "its path ends the most like the import");
    assert_eq!(of(&squad, "squad.Kit", &["home/squad/kit.x", "cup/kit.x"]).unwrap(), "home/squad/kit.x Kit");
    assert_eq!(
        [of(&squad, "Kit", &both), of(&squad, "cup.Kit", &both), of(&squad, "Squad.Kit", &both), of(&squad, "a.squad.Kit", &both)],
        [None, None, None, None]
    );
    assert_eq!(of(&squad, "squad.Kit", &["cup/kit.x"]), None, "no folder of the name");
    let renamed = crate::tests::import("example.com/league/squad", r#""specifiers":["home"]"#);
    assert_eq!(of(&renamed, "home.Kit", &["league/squad/kit.x", "cup/kit.x"]).unwrap(), "league/squad/kit.x Kit", "the name that the import gives it");
}

/// Whether `club.x`, which has a class `Club`, is only a namesake of what the receiver is declared with.
fn is_namesake(declared: &str, target: &str, by_receiver: bool) -> bool {
    let more = format!(r#""receiverDeclared":{{"path":"{declared}"}}"#);
    let user = list("functions", &[function("play", [1, 9], &crate::tests::calls("side.open", 5, &more))]);
    let club = fields(&[target, &classes(&["Club"])]);
    let files = [("user.x", &*user), ("club.x", &*club), ("cup.x", &*classes(&["Cup"])), ("side.x", &*alias("Side", "Cup"))];
    with("", &files, |cx| cx.declared_namesake(cx.site("user.x", "play", 5), cx.file_of("club.x"), by_receiver).unwrap())
}

#[test]
fn a_class_is_a_namesake_where_the_receiver_is_of_a_package_outside_of_the_project() {
    let league = r#""packageName":"league""#;
    assert!(is_namesake("vendor.sport.Club", league, false));
    assert!(!is_namesake("vendor.sport.Club", "", false), "a file without a package says nothing");
    assert!(is_namesake("vendor.sport.Club", r#""declaredNamespace":"league""#, false));
    assert!(!is_namesake("league.Club", league, false), "it is the class itself");
    assert!(!is_namesake("Cup.Club", league, false) && !is_namesake("Side.Club", league, false), "a base of a class of the project may nest it");
    assert!(!is_namesake("vendor.sport.Kit", league, false), "the file has no class of the name");
    assert!(is_namesake("vendor.sport.Kit", league, true), "it was found by the name of the receiver");
    let user = list("functions", &[function("play", [1, 9], &crate::tests::calls("side.open", 5, ""))]);
    with("", &[("user.x", &user)], |cx| assert_eq!(cx.declared_namesake(cx.site("user.x", "play", 5), cx.file_of("user.x"), true), Ok(false)));
}

#[test]
fn a_part_of_a_type_is_in_scope_with_the_declaration_of_its_project() {
    let club = |more: &str| crate::tests::classes(&[class("Club", [1, 9], &[], more)]);
    let of = |part: &str, declaration: &str| {
        with("", &[("user.x", &club(part)), ("club.x", &club(declaration))], |cx| {
            let class = TypeRef { name: cx.name("Club"), file: cx.file_of("user.x") };
            cx.declaration_in_scope(cx.file_of("user.x"), Some(cx.name("Club")), class).unwrap()
        })
    };
    let part = r#""extension":true"#;
    assert!(of(part, ""));
    assert!(!of("", ""), "the file holds the declaration itself");
    assert!(!of(part, part) && !of(part, r#""fileLocal":true"#));
}
