//! The two steps that change what the members hold, on the points that the build made. What it made of a member before is
//! asked beside it.

use super::*;
use crate::members::types::member_types;
use crate::tests::fields;
use crate::Point;

const PATHS: &str = r#""pathCallTypesNeedScope":{"separator":"::","selfTypes":["Self"],"parentModule":"super","ownModule":"self"},
    "has":{"resolveImport":true,"importedFile":true,"seesRestrictedMember":true}"#;
const NESTS: &str = r#""nestedClassesAreMembers":{"ownHeads":["self"]},"has":{"importedFile":true}"#;

fn told_point(cx: Cx, point: &Point) -> String {
    format!("{}@{}", cx.run.texts.get(point.type_name), point.type_file.map_or("-", |file| cx.run.path(file)))
}

/// What the member `kit` of the class of `user.x` held when it was made and what it holds in the end.
fn kit_of(stated: &str, class: &str, files: &[(&str, &str)]) -> [String; 2] {
    with(stated, files, |cx| {
        let before = member_types(cx).unwrap();
        let sides = [(&before.types, &before.points), (&cx.tables.member_types, &cx.tables.points)];
        sides.map(|(types, points)| {
            let members = types.of(cx.file_of("user.x"), cx.name(class)).expect("a class with members");
            told_point(cx, points.of(*members.get(cx.name("kit")).expect("the member")))
        })
    })
}

/// The file of the type at the end.
fn file_of_kit(user: &str, others: &[(&str, &str)]) -> String {
    let [_, after] = kit_of(PATHS, "Garage", &[&[("user.x", user)], others].concat());
    after
}

fn garage(written: &str) -> String {
    format!(r#"{{"name":"Garage","line":11,"endLine":19,"properties":[{{"name":"kit","type":"{written}"}}]}}"#)
}

fn kit(more: &str) -> String {
    format!(r#"{{"name":"Kit","line":1,"endLine":2{more}}}"#)
}

#[test]
fn a_field_has_the_type_that_its_path_reaches() {
    let (one, user) = (classes(&[&kit("")]), classes(&[&garage("parts::Kit")]));
    let others = [("parts.x", one.as_str()), ("far.x", &one)];
    assert_eq!(file_of_kit(&user, &others), "Kit@parts.x");
    // The path leads nowhere: never the type of the file itself, and what was found stays where the path says nothing.
    let own = classes(&[&garage("lost::Kit"), &kit("")]);
    let files = [&[("user.x", own.as_str())], &others[..]].concat();
    assert_eq!(kit_of(PATHS, "Garage", &files)[1], "Kit@-");
    let lost = classes(&[&garage("lost::Kit")]);
    let [before, after] = kit_of(PATHS, "Garage", &[("user.x", &lost), ("far.x", &one)]);
    assert_eq!([before.as_str(), &after], ["Kit@far.x"; 2]);
}

#[test]
fn a_language_whose_paths_bind_nothing_keeps_its_points() {
    let (one, own) = (classes(&[&kit("")]), classes(&[&garage("parts::Kit"), &kit("")]));
    let [before, after] = kit_of(r#""has":{}"#, "Garage", &[("user.x", &own), ("parts.x", &one)]);
    assert_eq!(before, after);
}

#[test]
fn a_bare_name_is_the_type_of_the_file_unless_a_module_around_imports_it() {
    let (one, own) = (classes(&[&kit("")]), classes(&[&garage("Kit"), &kit("")]));
    let user = |module: &str, import: &str| {
        let module = format!(r#""inlineModules":[{module}]"#);
        fields(&[&own, &module, &format!(r#""imports":[{import}]"#)])
    };
    let others = [("parts.x", one.as_str()), ("super.x", &one), ("super/super.x", &one)];
    let inside = |source: &str, line: u32| format!(r#"{{"source":"{source}","specifiers":["Kit"],"line":{line}}}"#);
    let around = r#"{"name":"tests","line":10,"endLine":20}"#;
    assert_eq!(file_of_kit(&user("", ""), &others), "Kit@user.x");
    assert_eq!(file_of_kit(&user(around, &inside("parts", 5)), &others), "Kit@user.x", "the import stands outside the module");
    assert_eq!(file_of_kit(&user(around, &inside("parts", 10)), &others), "Kit@parts.x");
    for own in ["super", "super::Kit"] {
        assert_eq!(file_of_kit(&user(around, &inside(own, 10)), &others), "Kit@user.x", "`{own}` is the file");
    }
    assert_eq!(file_of_kit(&user(around, &inside("super::super", 10)), &others), "Kit@super/super.x", "a step out of the file");
}

#[test]
fn a_field_loses_a_type_that_the_file_says_to_be_another() {
    let (open, hidden) = (classes(&[&kit("")]), classes(&[&kit(r#","restrictedTo":"gear""#)]));
    let others = [("far/kit.x", open.as_str()), ("gear/lost.x", &hidden)];
    assert_eq!(file_of_kit(&classes(&[&garage("Kit")]), &others), "Kit@far/kit.x", "the one that is not hidden");
    let library = fields(&[&classes(&[&garage("Kit")]), r#""imports":[{"source":"std","specifiers":["Kit"]}]"#]);
    assert_eq!(file_of_kit(&library, &others), "Kit@-");
}

#[test]
fn a_member_built_from_a_class_of_its_own_object_has_the_nested_one() {
    let club = r#"{"name":"Club","line":1,"endLine":9,"properties":[{"name":"kit","type":"self.Kit"}]}"#;
    let nested = r#"{"name":"Kit","line":2,"endLine":3}"#;
    let user = classes(&[club, nested]);
    let top = classes(&[&kit("")]);
    assert_eq!(kit_of(NESTS, "Club", &[("user.x", &user), ("far.x", &top)])[1], "Kit@user.x");
    // A subclass that nests none has the one of its base.
    let heir = r#"{"name":"Club","line":1,"endLine":9,"extends":"Base","properties":[{"name":"kit","type":"self.Kit"}]}"#;
    let base = classes(&[r#"{"name":"Base","line":1,"endLine":9}"#, nested]);
    let bound = fields(&[&classes(&[heir]), r#""imports":[{"source":"base","specifiers":["Base"]}]"#]);
    assert_eq!(kit_of(NESTS, "Club", &[("user.x", &bound), ("base.x", &base)])[1], "Kit@base.x");
    // The name is a nested class somewhere, and none of this one.
    let other = classes(&[r#"{"name":"Rival","line":1,"endLine":9}"#, nested]);
    assert_eq!(kit_of(NESTS, "Club", &[("user.x", &classes(&[club])), ("far.x", &other)])[1], "Kit@-");
    // Nobody nests a class of the name: the member keeps what it had.
    let [before, after] = kit_of(NESTS, "Club", &[("user.x", &classes(&[club])), ("far.x", &top)]);
    assert_eq!(before, after);
}

#[test]
fn a_nested_class_that_its_file_declares_twice_is_named_by_its_line() {
    let club = r#"{"name":"Club","line":1,"endLine":9,"properties":[{"name":"kit","type":"self.Kit"}]}"#;
    let user = classes(&[club, r#"{"name":"Kit","line":2,"endLine":3}"#, r#"{"name":"Kit","line":21,"endLine":22}"#]);
    assert_eq!(kit_of(NESTS, "Club", &[("user.x", &user)])[1], "Kit@L2@user.x");
}

#[test]
fn a_field_without_a_type_gets_the_one_that_its_scope_tells() {
    let (open, hidden) = (classes(&[&kit("")]), classes(&[&kit(r#","restrictedTo":"gear""#)]));
    let user = fields(&[&classes(&[&garage("Kit")]), r#""imports":[{"source":"parts","glob":true}]"#]);
    let files = [("user.x", user.as_str()), ("parts/Kit.x", &open), ("far/kit.x", &open)];
    let with_hidden = [&files[..], &[("gear/lost.x", hidden.as_str())]].concat();
    assert_eq!(kit_of(PATHS, "Garage", &with_hidden), ["Kit@-", "Kit@parts/Kit.x"]);
    assert_eq!(kit_of(PATHS, "Garage", &files)[1], "Kit@-", "nothing is hidden, so that it is not asked");
}
