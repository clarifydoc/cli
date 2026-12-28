//! `library_package.rs`

use crate::tests::{call, class, classes, fields, function, list, object, with_run, Given};

/// Whether `names`, a path that ends in a class, is of a library in the method `Match.start`.
fn of_library(names: &[&str], package: &str, in_method: &str, in_class: &str) -> bool {
    let start = function("start", [2, 5], &fields(&[&list("calls", &[call("wash", 3, "")]), in_method]));
    let user = classes(&[class("Match", [1, 9], &[start], in_class)]);
    let more = fields(&[package]);
    with_run(Given { files: &[("user.x", &user), ("more.x", &more)], ..Given::default() }, |cx| {
        let site = cx.site("user.x", "Match.start", 3);
        let names: Vec<_> = names.iter().map(|name| cx.name(name)).collect();
        cx.written_library_package(site, &names).unwrap()
    })
}

#[test]
fn a_class_behind_a_package_that_no_file_spells_is_of_a_library() {
    let of = |names: &[&str], package: &str| of_library(names, package, "", "");
    let kit = ["league", "cup", "Kit"];
    assert_eq!([of(&kit, ""), of(&kit, r#""packageName":"league.kit""#)], [true; 2]);
    for package in ["league.cup", "com.league.cup", "league.cup.kit", "com.league.cup.kit"] {
        assert!(!of(&kit, &format!(r#""packageName":"{package}""#)), "{package}");
        assert!(!of(&kit, &format!(r#""declaredNamespace":"{package}""#)), "{package}");
    }
    assert!(of(&kit, r#""packageName":"","declaredNamespace":"league.cup""#), "a package without a name is one too");
    for names in [["League", "cup", "Kit"], ["league", "cup", "kit"], ["league", "cup", "KIT"], ["league", "cup-2", "Kit"], ["_league", "cup", "Kit"]] {
        assert!(!of(&names, ""), "{names:?}");
    }
    assert!(of(&["league", "cup_2", "K1t"], ""));
}

#[test]
fn a_head_that_is_a_value_is_no_package() {
    let names = ["league", "cup", "Kit"];
    let named = |list_name: &str| list(list_name, &[object(&[r#""name":"league","type":"League""#])]);
    assert!(!of_library(&names, "", &named("params"), ""));
    assert!(!of_library(&names, "", "", &named("properties")));
}
