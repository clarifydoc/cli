//! A look-up by name can end in another class than the one that is meant.

use crate::tests::{borrowed, class, classes, fields, function, import, imports, with_run, Given, BY_PATH, PATH_HOOKS, SEES_INCLUDED};
use crate::TypeRef;
use link_api::Hooks;

/// The header with these classes, which includes the others.
fn header(rows: &[String], includes: &[&str]) -> String {
    fields(&[&classes(rows), &imports(&includes.iter().map(|path| import(path, "")).collect::<Vec<_>>())])
}

fn bag(more: &str) -> String {
    class("Bag", [3, 9], &[function("wash", [4, 5], "")], more)
}

/// A `Kit` with the bases that `more` states.
fn kit(more: &str) -> String {
    class("Kit", [11, 19], &[], more)
}

/// Whether the class that `kit.h` calls `Kit` has nothing to do with the `owner` of the file that is named.
fn apart<const N: usize>(stated: &str, files: [(&str, String); N], (owner, file): (&str, &str)) -> bool {
    static HOOKS: &Hooks = &PATH_HOOKS;
    with_run(Given { language: "cpp", hooks: HOOKS, stated: &fields(&[BY_PATH, stated]), files: &borrowed(&files), ..Given::default() }, |cx| {
        let file = cx.file_of(file);
        let owner = cx.class_of(TypeRef { name: cx.name(owner), file }).unwrap();
        cx.only_namesake(TypeRef { name: cx.name("Kit"), file: cx.file_of("kit.h") }, owner, file).unwrap()
    })
}

#[test]
fn classes_that_no_file_sees_together_are_two() {
    let heir = r#""extends":"Bag""#;
    let of = |stated: &str, includes: &[&str]| apart(stated, [("kit.h", header(&[kit(heir)], includes)), ("bag.h", header(&[bag("")], &[]))], ("Bag", "bag.h"));
    assert_eq!([of(SEES_INCLUDED, &[]), of(SEES_INCLUDED, &["bag.h"])], [true, false]);
    assert!(!of("", &[]), "imports do not say what a file sees");
    let both = header(&[], &["kit.h", "bag.h"]);
    let beside = [("kit.h", header(&[kit(heir)], &[])), ("bag.h", header(&[bag("")], &[])), ("a.cc", both)];
    assert!(!apart(SEES_INCLUDED, beside, ("Bag", "bag.h")), "a file includes both");
}

#[test]
fn two_declarations_of_one_name_are_two_classes() {
    let other = header(&[class("Kit", [1, 9], &[], "")], &[]);
    let of = |more: &str| apart(SEES_INCLUDED, [("kit.h", header(&[kit(more)], &["other.h"])), ("other.h", other.clone())], ("Kit", "other.h"));
    assert!(of(""));
    assert!(!of(r#""extension":true"#), "a part of the class that it includes");
    assert!(!apart(SEES_INCLUDED, [("kit.h", header(&[kit("")], &[]))], ("Kit", "kit.h")), "the class itself");
    let lost = [("kit.h", header(&[kit(r#""extension":true"#)], &[])), ("bag.h", header(&[bag("")], &[]))];
    assert!(!apart(SEES_INCLUDED, lost, ("Bag", "bag.h")), "nothing shows where the part is declared");
}

#[test]
fn a_base_that_is_written_as_another_class_leads_to_none() {
    // `Kit` includes both headers, and has the base by this path.
    let of = |path: &str, away: &str, owner: &str| {
        let more = format!(r#""extends":"Bag","basePaths":{{"Bag":"{path}"}}"#);
        let files = [
            ("kit.h", header(&[kit(&more)], &["away.h", "home.h"])),
            ("away.h", header(&[bag(away)], &[])),
            ("home.h", header(&[class("Shirt", [1, 9], &[], r#""namespace":"home""#), bag(r#""namespace":"home""#)], &[])),
        ];
        apart(SEES_INCLUDED, files, ("Bag", owner))
    };
    let away = r#""namespace":"away""#;
    assert_eq!([of("home::Bag", away, "away.h"), of("home::Bag", away, "home.h")], [true, false], "the path names the one");
    assert_eq!([of("std::Bag", away, "away.h"), of("cup::Bag", away, "away.h")], [true, true], "no class is declared under it");
    assert!(!of("Shirt::Bag", away, "away.h"), "a class may hold it");
    assert!(!of("", away, "away.h"), "the base is written two ways");
    assert!(!of("Bag", away, "away.h"), "nothing tells the two apart");
    assert!(!of("Über", away, "away.h"), "a letter of two bytes at the end of a path of one name");
}

#[test]
fn a_namespace_that_was_not_read_decides_nothing() {
    let of = |path: &str, more: &str| {
        let heir = format!(r#""extends":"Bag","basePaths":{{"Bag":"{path}"}}"#);
        let files = [("kit.h", header(&[kit(&heir)], &["bag.h"])), ("bag.h", header(&[bag(more)], &[]))];
        apart(SEES_INCLUDED, files, ("Bag", "bag.h"))
    };
    assert_eq!([of("cup::Bag", ""), of("std::Bag", "")], [false, true]);
    assert_eq!([of("cup::Bag", r#""namespace":"home::cup""#), of("cup::Bag", r#""namespace":"home""#)], [false, true]);
}

#[test]
fn every_base_that_leads_to_the_class_has_to_be_another() {
    let of = |paths: &str| {
        let heir = format!(r#""extends":"Bag","implements":["Shirt"],"basePaths":{{{paths}}}"#);
        let shirt = class("Shirt", [21, 29], &[], r#""extends":"Bag""#);
        let files = [("kit.h", header(&[kit(&heir), shirt], &["bag.h"])), ("bag.h", header(&[bag(r#""namespace":"away""#)], &[]))];
        apart(SEES_INCLUDED, files, ("Bag", "bag.h"))
    };
    assert!(!of(r#""Bag":"std::Bag","Shirt":"Shirt""#));
    assert!(of(r#""Bag":"std::Bag","Shirt":"std::Shirt""#));
}
