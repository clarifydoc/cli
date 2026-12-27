//! `aliases.rs`

use super::*;
use crate::calls::Via;
use crate::tests::fields;

fn dealiased(cx: Cx, name: &str, via: Option<&mut Via>) -> String {
    cx.run.texts.get(cx.dealias(cx.name(name), cx.file_of("user.x"), via).unwrap()).to_string()
}

#[test]
fn a_name_is_what_its_alias_is_written_for() {
    let files = [("side.x", &*alias("Side", "*league.Club")), ("club.x", &*classes(&["Club"])), ("user.x", "")];
    with("", &files, |cx| {
        let mut via = Via { steps: Some(Vec::new()), ..Via::default() };
        assert_eq!([dealiased(cx, "Side", None), dealiased(cx, "Kit", None), dealiased(cx, "Side", Some(&mut via))], ["Club", "Kit", "Club"]);
        assert_eq!((via.file, via.written), (Some(cx.file_of("side.x")), Some(cx.name("*league.Club"))));
        assert_eq!(via.steps, Some(vec![cx.name("*league.Club")]));
        // Where nothing is an alias, what the caller has stays, and nobody has to want the steps.
        assert_eq!(dealiased(cx, "Kit", Some(&mut via)), "Kit");
        assert_eq!(via.file, Some(cx.file_of("side.x")));
        let mut short = Via::default();
        assert_eq!((dealiased(cx, "Side", Some(&mut short)), short.steps), ("Club".to_string(), None));
    });
    with("", &files[1..], |cx| assert_eq!(cx.dealias(cx.name("Side"), cx.file_of("user.x"), None), Ok(cx.name("Side"))));
}

#[test]
fn an_alias_in_front_of_a_path_is_one_of_the_path() {
    let of = |path: &str, declared: &[&str]| {
        let files = [("league.x", &*alias("League", "Table")), ("table.x", &*classes(declared)), ("user.x", "")];
        with("", &files, |cx| dealiased(cx, path, None))
    };
    assert_eq!(of("League::Row", &["Table", "Table::Row"]), "Table::Row");
    assert_eq!(of("League::Row::Cell", &["Table::Row::Cell"]), "Table::Row::Cell", "a shorter front is looked at too");
    assert_eq!(of("League::Row", &["Table"]), "League::Row", "the class of the alias nests none");
    assert_eq!(of("League::Row", &["Table::Row", "League::Row"]), "League::Row", "a class goes by the path itself");
    assert_eq!(of("Cup::Row", &["Table::Row"]), "Cup::Row");
}

#[test]
fn a_type_behind_an_alias_is_looked_for_from_the_file_of_the_alias() {
    let kit = classes(&["Kit"]);
    let of = |target: &str, name: &str| {
        let club = fields(&[&alias("Shirt", target), &importing_names(&["squad"])]);
        with_packages(&[("club.go", &club), ("squad/kit.go", &kit), ("cup/kit.go", &kit), ("user.go", "")], |cx| {
            told(cx.run, cx.aliased_written_type(cx.name(name), cx.file_of("user.go"), cx.name(""), None).unwrap())
        })
    };
    assert_eq!(of("squad.Kit[Size]", "Shirt"), "squad/kit.go Kit");
    assert_eq!(of("Kit", "Shirt"), "unsaid", "it is written without a package");
    assert_eq!(of("squad.Kit", "Kit"), "unsaid", "no alias");
    assert_eq!(of("squad.Badge", "Shirt"), "nothing");
    // Where a type is no matter of its folder, nothing is asked.
    with("", &[("user.x", &alias("Shirt", "squad.Kit")), ("kit.x", &kit)], |cx| {
        assert_eq!(cx.aliased_written_type(cx.name("Shirt"), cx.file_of("user.x"), cx.name(""), None), Ok(Told::Unsaid));
    });
}

#[test]
fn a_file_calls_a_nested_class_by_a_name_of_its_own() {
    let rows = [crate::tests::class("Club", [1, 9], &[], ""), crate::tests::class("Kit", [2, 3], &[], "")];
    let of = |stated: &str, target: &str, name: &str, written: Option<&str>| {
        let club = fields(&[&alias("Shirt", target), &crate::tests::classes(&rows)]);
        with(stated, &[("club.x", &club)], |cx| cx.nested_class_alias(cx.name(name), cx.file_of("club.x"), written).unwrap().map(|class| shown(cx.run, class)))
    };
    const NESTS: &str = r#""nestedClassesAreMembers":{}"#;
    assert_eq!(of(NESTS, "Club.Kit", "Shirt", Some("Shirt[]")).unwrap(), "club.x Kit");
    assert_eq!(of(NESTS, "Club.Kit", "Shirt", Some("cup.Shirt")), None, "the type is one of a path");
    assert_eq!(of(NESTS, "Club.Kit", "Kit", None), None, "another name");
    assert_eq!([of(NESTS, "Kit", "Shirt", None), of(NESTS, "Club.Kit[]", "Shirt", None), of(NESTS, "Club.Badge", "Shirt", None)], [None, None, None]);
    assert_eq!(of("", "Club.Kit", "Shirt", None), None, "nested classes are no members");
}
