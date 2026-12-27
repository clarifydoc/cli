use crate::calls::guards::set;
use crate::calls::CallAt;
use crate::rules::owners::sight::{class_words, held_type, segments};
use crate::tests::{calls, class, classes, function, import, imports, list, with_run, Given};
use crate::Point;
use link_api::Text;

#[test]
fn a_nested_class_is_meant_by_its_bare_name_where_its_owner_is() {
    let of = |stated: &str, more: &str, name: &str, line: Option<u32>| {
        let holds = [class("Club", [1, 9], &[], ""), class("Kit", [3, 5], &[], ""), class("Staff", [20, 29], &[], more)];
        with_run(Given { stated, files: &[("club.kt", &classes(&holds))], ..Given::default() }, |cx| {
            let file = cx.file_of("club.kt");
            let at = line.map(|line| CallAt { file, symbol: cx.name("play"), line, column: None });
            let _kept = set(&cx.caches.calls.call_at, at);
            cx.bare_name_reaches(file, cx.name(name)).unwrap()
        })
    };
    let own = r#""importsDeclaredPackages":true"#;
    assert_eq!([of(own, "", "Kit", Some(22)), of(own, "", "Kit", Some(9)), of(own, "", "Kit", None)], [false, true, true]);
    assert!(of(own, "", "Staff", Some(2)), "a class at the top");
    assert!(of(own, "", "Match", Some(22)), "a class of another file");
    assert!(of("", "", "Kit", Some(22)), "a language where the name alone does");
    assert!(of(own, r#""extends":"Club""#, "Kit", Some(22)), "a base brings it in");
}

#[test]
fn a_receiver_names_the_class_by_whole_words() {
    let of = |class: &str, receiver: &str| with_run(Given::default(), |cx| cx.names_class(cx.name(class), cx.name(receiver)).unwrap());
    assert!(of("ClubFixture", "clubFixture") && of("Fixture", "fixture"));
    assert!(of("ClubFixtureList", "clubFixture"), "the first word of two");
    assert!(of("AwayClubFixture", "clubFixture"), "the last ones");
    assert!(!of("ClubFixture", "fixture") && !of("ClubFixture", "club"), "one word is the whole name");
    assert!(!of("Fixture", "clubFixture") && !of("AwayClubFixture", "clubMatch"));
    assert!(!of("Club", "_"), "no word");
}

#[test]
fn a_name_splits_into_its_words() {
    assert_eq!(class_words("fixtureList"), ["fixture", "list"]);
    assert_eq!(class_words("HTTPServer_v2"), ["http", "server", "v2"]);
    assert_eq!(class_words("KIT"), ["kit"]);
    assert_eq!(segments("League::Club$Kit").collect::<Vec<_>>(), ["League", "Club", "Kit"]);
    assert_eq!(segments("::Club").collect::<Vec<_>>(), ["", "Club"]);
    assert_eq!(segments("").collect::<Vec<_>>(), [""]);
    assert_eq!(["Club?", "league.Club[]", "Array<Club>", " league::Club! "].map(held_type), ["Club", "Club", "Array", "Club"]);
}

fn in_sight(own: &str, target: (&str, &str), receiver: &str) -> bool {
    let other = classes(&[class("Kit", [1, 2], &[], r#""extends":"league.Gear<Boot>","implements":["Worn"]"#)]);
    let files = [("cup/a.kt", own), target, ("far/kit.kt", other.as_str())];
    with_run(Given { files: &files, ..Given::default() }, |cx| {
        cx.class_in_sight(cx.file_of("cup/a.kt"), cx.name("League.Club"), cx.file_of(target.0), cx.name(receiver)).unwrap()
    })
}

#[test]
fn a_class_is_in_sight_where_the_file_names_it() {
    let away = ("away/b.kt", "");
    assert!(!in_sight("", away, "homeClub"));
    let own = |name: &str, more: &str| classes(&[class(name, [1, 2], &[], more)]);
    assert!(in_sight(&own("Club", ""), away, "it") && in_sight(&own("League", ""), away, "it"));
    assert!(in_sight(&own("Squad", r#""properties":[{"name":"club","type":"Club?"}]"#), away, "it"));
    assert!(!in_sight(&own("Squad", r#""properties":[{"name":"club","type":"List<Club>"}]"#), away, "it"));
    assert!(in_sight(&own("Squad", r#""extends":"Club""#), away, "it") && in_sight(&own("Squad", r#""implements":["Club<Kit>"]"#), away, "it"));
    let called = |name: &str| list("functions", &[function("play", [1, 9], &calls(name, 5, ""))]);
    assert!(in_sight(&called("Club<Kit>"), away, "it") && in_sight(&called("league.Club"), away, "it"));
    assert!(!in_sight(&called("Clubs"), away, "it"));
    assert!(in_sight(&imports(&[import("org.league.Club", "")]), away, "it"));
    assert!(in_sight(&imports(&[import("./x", r#""specifiers":["Club"]"#)]), away, "it"));
    assert!(in_sight(r#""typeReferences":[{"typeName":"Club","usageKind":"variable","sourceFile":"cup/a.kt"}]"#, away, "it"));
}

#[test]
fn a_class_beside_the_file_is_in_sight_by_its_last_word() {
    assert!(in_sight("", ("cup/b.kt", ""), "homeClub"));
    assert!(!in_sight("", ("cup/b.kt", ""), "home"));
    let of = |own: &str, other: &str| {
        let [own, other] = [own, other].map(|name| format!(r#""packageName":"{name}""#));
        in_sight(&own, ("away/b.kt", &other), "homeClub")
    };
    assert_eq!([of("org.cup", "org.cup"), of("org.cup", "org.away"), of("", "")], [true, false, false]);
}

#[test]
fn the_types_above_a_class_in_sight_are_too() {
    let own = classes(&[class("Squad", [1, 2], &[], r#""extends":"Side""#)]);
    let side = classes(&[class("Side", [1, 2], &[], r#""extends":"league.Club<Kit>""#)]);
    assert!(in_sight(&own, ("away/b.kt", &side), "it"));
    let up = |last: &str| {
        let above = [("Side", "Team"), ("Team", last), ("Unit", "Club")].map(|(name, base)| class(name, [1, 2], &[], &format!(r#""extends":"{base}""#)));
        in_sight(&own, ("away/b.kt", &classes(&above)), "it")
    };
    assert_eq!([up("Club"), up("Unit")], [true, false], "only so many steps are shown");
}

#[test]
fn a_base_of_the_framework_gives_a_class_itself() {
    let stated = r#""selfTypedMembers":{"bases":["Store::Base","Record"],"members":["find"],"queries":["where"]}"#;
    let of = |stated: &str, base: &str, method: &str| {
        let holds = [class("Club", [1, 2], &[], &format!(r#""extends":"{base}""#)), class("Side", [3, 4], &[], r#""extends":"::Store::Base""#)];
        with_run(Given { stated, files: &[("club.rb", &classes(&holds))], ..Given::default() }, |cx| {
            let point = Point::of_type(cx.name("Club"), Some(cx.file_of("club.rb")), Text::EMPTY, Text::EMPTY);
            let found = cx.framework_self_member(point, cx.name(method)).unwrap()?;
            assert_eq!((found.type_name, found.type_file, found.container), (point.type_name, point.type_file, Some(false)));
            Some(found.class_side)
        })
    };
    assert_eq!([of(stated, "Record", "find"), of(stated, "Record", "where"), of(stated, "Side", "find")], [Some(false), Some(true), Some(false)]);
    assert_eq!([of(stated, "Record", "kick"), of("", "Record", "find"), of(stated, "Payroll", "find"), of(stated, "Club", "find")], [None; 4]);
    assert_eq!(of(stated, "", "find"), None);
}
