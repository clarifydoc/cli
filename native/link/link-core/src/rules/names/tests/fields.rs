//! `fields.rs`

use super::*;
use crate::tests::{class, function, functions, list, params};

fn holding(rows: &[String]) -> String {
    list("properties", rows)
}

/// What the class of the file declares `kit` with, and where.
fn declared(cx: Cx, class: &str, path: &str, with_promoted: bool) -> Option<String> {
    let found = cx.field_declared_type((cx.name(class), Some(cx.file_of(path))), cx.name("kit"), with_promoted).unwrap();
    found.map(|found| format!("{} {}", cx.run.path(found.file), cx.run.texts.get(found.text)))
}

#[test]
fn a_field_is_declared_by_its_class_or_by_a_base() {
    let club = |fields: &[String], more: &str| crate::tests::classes(&[class("Club", [1, 9], &[], &crate::tests::fields(&[&holding(fields), more]))]);
    let team = crate::tests::classes(&[class("Team", [1, 9], &[], &holding(&[typed("kit", "Shirt[]")]))]);
    let of = |fields: &[String], more: &str| with("", &[("club.x", &club(fields, more)), ("team.x", &team)], |cx| declared(cx, "Club", "club.x", true));
    assert_eq!(of(&[typed("kit", "Kit")], "").unwrap(), "club.x Kit");
    assert_eq!(of(&[typed("badge", "Badge")], r#""extends":"Team""#).unwrap(), "team.x Shirt[]", "as it is written there");
    assert_eq!(of(&[], r#""extends":"::Team""#).unwrap(), "team.x Shirt[]");
    assert_eq!(of(&[param("kit", r#""type":"""#)], r#""extends":"Team""#).unwrap(), "team.x Shirt[]", "one without a type says nothing");
    assert_eq!([of(&[], ""), of(&[], r#""extends":"Squad""#), of(&[], r#""extends":"Club""#)], [None, None, None], "a class is not its own base for long");
    with("", &[("club.x", &club(&[], ""))], |cx| assert_eq!(cx.field_declared_type((cx.name("Club"), None), cx.name("kit"), true), Ok(None)));
}

#[test]
fn the_parts_of_a_type_in_one_folder_agree_or_decide_nothing() {
    let part = |written: &str| crate::tests::classes(&[class("Club", [1, 9], &[], &holding(&[typed("kit", written)]))]);
    let of = |second: &str, path: &str| {
        let bare = crate::tests::classes(&[class("Club", [1, 9], &[], "")]);
        with_packages(&[("squad/a.go", &bare), ("squad/b.go", &part("Kit")), (path, &part(second))], |cx| declared(cx, "Club", "squad/a.go", true))
    };
    assert_eq!(of("Kit", "squad/c.go").unwrap(), "squad/c.go Kit", "the last one that says it");
    assert_eq!(of("Shirt", "squad/c.go"), None);
    assert_eq!(of("Shirt", "cup/c.go").unwrap(), "squad/b.go Kit", "another package has a type of its own");
}

#[test]
fn a_field_of_an_embedded_type_is_asked_for_only_where_it_is_wanted() {
    let classes = crate::tests::classes(&[
        class("Club", [1, 9], &[], &holding(&[param("Team", r#""type":"Team","markers":["embedded"]"#)])),
        class("Team", [11, 19], &[], &holding(&[typed("kit", "Kit")])),
    ]);
    with_packages(&[("squad/a.go", &classes)], |cx| {
        assert_eq!(declared(cx, "Club", "squad/a.go", false), None);
        assert_eq!(declared(cx, "Team", "squad/a.go", false).unwrap(), "squad/a.go Kit");
    });
}

#[test]
fn an_extension_reads_the_members_of_what_it_extends() {
    let club = crate::tests::classes(&[class("Club", [1, 9], &[], &holding(&[typed("kit", "Kit")]))]);
    let of = |param: &str| {
        let play = functions(&[function("play", [1, 4], &params(&[param]))]);
        with("", &[("user.x", &play), ("club.x", &club)], |cx| {
            let file = cx.file_of("user.x");
            let callable = cx.enclosing_callable(file, cx.name("play"));
            let this = cx.receiver_point(file, callable).unwrap();
            assert!(this.is_none_or(|this| this.container == Some(false) && this.member == cx.name("this")));
            [
                told_type(cx, Ok(this)),
                told_type(cx, cx.receiver_member(file, callable, cx.name("kit"))),
                told_type(cx, cx.receiver_member(file, callable, cx.name("cup"))),
            ]
        })
    };
    assert_eq!(of(&param("this", r#""type":"Club","isReceiver":true"#)), ["club.x Club", "- Kit", "nothing"]);
    assert_eq!(of(&param("this", r#""type":"Cup","isReceiver":true"#)), ["nothing"; 3], "no class of the project");
    assert_eq!(of(&param("club", r#""type":"Club","isReceiver":true"#)), ["nothing"; 3], "the name is not that of the function itself");
    assert_eq!(of(&typed("this", "Club")), ["nothing"; 3], "an ordinary parameter");
    with("", &[("user.x", "")], |cx| assert_eq!(cx.receiver_point(cx.file_of("user.x"), None), Ok(None)));
}

#[test]
fn the_steps_of_a_receiver_are_written_with_points() {
    with("", &[("user.x", "")], |cx| {
        let path = |written: &str| {
            let chain = cx.receiver_chain_of(written, None).unwrap();
            cx.run.texts.get(cx.dotted_path(&chain)).to_string()
        };
        assert_eq!([path("league.club.keeper.save"), path("league.club().save")], ["league.club.keeper", "league.club"]);
    });
}
