//! The member that a written path of classes leads to, where the file has several of its name.

use super::super::Declarer;
use crate::tests::{class, classes, function, with_run, Given};
use crate::{Cx, SymbolDef};
use link_api::Text;

fn in_file<T>(ground: &str, ask: impl FnOnce(Cx) -> T) -> T {
    let stated = r#""lexicalClassRanges":true"#;
    with_run(Given { language: "java", stated, files: &[("ground.x", ground)], ..Given::default() }, ask)
}

/// The path as its parts, with the last.
fn parts(cx: Cx, path: &str) -> (Vec<Text>, Text) {
    let parts: Vec<Text> = path.split('.').map(|part| cx.name(part)).collect();
    let leaf = parts[parts.len() - 1];
    (parts, leaf)
}

fn at(def: Option<SymbolDef>) -> Option<u32> {
    def.map(|def| def.line)
}

/// The line of the declaration that the path leads to: that of its class itself, and with those inside.
fn declared(ground: &str, path: &str) -> [Option<u32>; 2] {
    in_file(ground, |cx| {
        let (parts, leaf) = parts(cx, path);
        [Declarer::Own, Declarer::OwnOrInside].map(|which| at(cx.declarer_under_written_path(cx.file_of("ground.x"), &parts, leaf, which)))
    })
}

fn with(name: &str, lines: [u32; 2], member: &str, line: u32) -> String {
    class(name, lines, &[function(member, [line, line], "")], "")
}

#[test]
fn the_longest_written_path_that_names_a_class_counts() {
    let ground = classes(&[with("League", [1, 40], "build", 2), with("Club", [5, 20], "build", 6), with("Kit", [30, 35], "wash", 31)]);
    assert_eq!(declared(&ground, "League.Club.build"), [Some(6), Some(6)]);
    assert_eq!(declared(&ground, "League.Club.of().build"), [Some(6), Some(6)], "what stands before the first call is the path");
    assert_eq!(declared(&ground, "League.lost.build"), [Some(2), Some(2)], "no class is called like the last part");
    assert_eq!(declared(&ground, "of().Club.build"), [None, None]);
    assert_eq!(declared(&ground, "League.Kit.build"), [None, None], "the class that is written has none");
}

#[test]
fn the_leaf_at_the_end_of_a_path_without_a_call_is_no_class_of_it() {
    // A class is called like the member.
    let ground = classes(&[with("Club", [1, 9], "Kit", 2), with("Kit", [11, 19], "Kit", 12)]);
    assert_eq!(declared(&ground, "Club.Kit"), [Some(2), Some(2)]);
    assert_eq!(declared(&ground, "Club.Kit.of().Kit"), [Some(12), Some(12)]);
}

#[test]
fn a_nested_path_leads_to_the_class_that_stands_there() {
    let ground = classes(&[
        with("League", [1, 40], "open", 2),
        with("Club", [5, 20], "open", 6),
        with("Builder", [7, 10], "build", 8),
        with("Cup", [25, 39], "open", 26),
        with("Builder", [30, 35], "build", 31),
    ]);
    assert_eq!(declared(&ground, "League.Club.Builder.build"), [Some(8), Some(31)], "by its name alone it is the last");
    assert_eq!(declared(&ground, "x.League.Cup.Builder.build"), [Some(31), Some(31)]);
}

#[test]
fn a_class_goes_by_the_last_part_of_its_name_where_one_ends_so() {
    let ground = |second: &str| classes(&[with("League.Kit", [1, 9], "wash", 2), with(second, [11, 19], "wash", 12)]);
    assert_eq!(declared(&ground("League::Shirt"), "K.Kit.wash"), [Some(2), Some(2)]);
    assert_eq!(declared(&ground("League::Shirt"), "K.Shirt.wash"), [Some(12), Some(12)]);
    assert_eq!(declared(&ground("Cup::Kit"), "K.Kit.wash"), [None, None], "two end so");
    assert_eq!(declared(&ground("AwayKit"), "K.Kit.wash"), [Some(2), Some(2)]);
}

#[test]
fn the_nearest_class_inside_answers_where_no_other_is_as_near() {
    let ground = |last: [u32; 2]| {
        classes(&[
            class("Club", [1, 40], &[], ""),
            class("Kit", [2, 20], &[], ""),
            with("Shirt", [3, 9], "build", 4),
            with("Badge", last, "build", last[0] + 1),
            with("Garage", [50, 59], "build", 51),
        ])
    };
    assert_eq!(declared(&ground([25, 30]), "Club.of().build"), [None, Some(26)], "one class lies around the other");
    assert_eq!(declared(&ground([11, 15]), "Club.of().build"), [None, None], "both are equally near");
    assert_eq!(declared(&ground([11, 15]), "Garage.of().build"), [Some(51), Some(51)]);
}

#[test]
fn of_two_classes_of_a_name_the_written_owners_choose() {
    let ground = |first: &str| {
        classes(&[
            class(first, [1, 20], &[], ""),
            with("Club", [2, 9], "make", 3),
            class("Kit", [30, 60], &[], ""),
            with("Club", [31, 39], "make", 32),
            with("Garage", [70, 79], "make", 71),
        ])
    };
    let named = |ground: &str, path: &str| {
        in_file(ground, |cx| {
            let (parts, leaf) = parts(cx, path);
            at(cx.twin_under_written_path(cx.file_of("ground.x"), &parts, leaf))
        })
    };
    let cup = ground("Cup");
    assert_eq!([named(&cup, "Cup.Club.make"), named(&cup, "Kit.Club.make"), named(&cup, "x.Kit.Club.make")], [Some(3), Some(32), Some(32)]);
    assert_eq!([named(&cup, "Club.make"), named(&cup, "Lost.Club.make")], [None, None], "both share as much");
    assert_eq!([named(&cup, "Cup.Garage.make"), named(&cup, "Cup.Club.lost"), named(&cup, "make")], [None; 3], "one class, no member, no class");
    assert_eq!(named(&cup, "Cup.of().Club.make"), None, "a path is of names alone");
    assert_eq!(named(&ground("Kit"), "Kit.Club.make"), None, "both stand in a class of that name");
}

#[test]
fn a_twin_whose_whole_path_is_written_goes_before_one_that_shares_a_part() {
    let ground =
        classes(&[with("Club", [1, 9], "make", 2), class("Cup", [10, 40], &[], ""), class("Kit", [11, 39], &[], ""), with("Club", [12, 19], "make", 13)]);
    in_file(&ground, |cx| {
        let line = |path: &str| {
            let (parts, leaf) = parts(cx, path);
            at(cx.twin_under_written_path(cx.file_of("ground.x"), &parts, leaf))
        };
        assert_eq!([line("Away.Kit.Club.make"), line("Cup.Kit.Club.make")], [Some(2), Some(13)]);
    });
}
