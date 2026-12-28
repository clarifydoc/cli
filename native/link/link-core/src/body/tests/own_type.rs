//! Whether the class of a receiver has the member that is read from it.

use super::*;
use link_api::{Hooks, Lexical};

/// A class of ten lines or more stands in `Away`, every other one in `Home`, where each line is.
static HOOKS: Hooks = Hooks {
    lexical_constants: &Lexical {
        path_of: Some(|class, _, run| format!("{}::{}", if class.end_line - class.line > 9 { "Away" } else { "Home" }, run.texts.get(run.class_name(class)))),
        nesting: Some(|_, _, _| vec!["Home".to_owned()]),
    },
    ..Hooks::NONE
};
const LEXICAL: &str = r#""has":{"lexicalConstants":true}"#;

/// What `Match.play` with this local reads on line 5.
fn reads(stated: &str, [name, more, local]: [&str; 3], files: &[(&str, &str)]) -> bool {
    let play = function("play", [2, 6], &fields(&[&calls(name, 5, more), &format!(r#""localTypes":[{local}]"#)]));
    let own = list("classes", &[class("Match", [1, 7], &[play], r#""properties":[{"name":"kit","type":"Kit"}]"#)]);
    let files = [&[("match.rb", own.as_str())], files].concat();
    with_run(Given { language: "ruby", hooks: &HOOKS, stated, files: &files, ..Given::default() }, |cx| {
        cx.read_by_its_type(cx.site("match.rb", "Match.play", 5)).unwrap()
    })
}

const KIT: &str = r#"{"name":"kit","type":"Kit"}"#;

/// A class `Kit` or a base of it, with the methods.
fn kit(name: &str, end: u32, methods: &[&str], more: &str) -> String {
    let methods: Vec<String> = methods.iter().map(|name| function(name, [2, 2], "")).collect();
    list("classes", &[class(name, [1, end], &methods, more)])
}

#[test]
fn a_member_is_read_from_the_class_of_the_receiver() {
    let (with, without) = (kit("Kit", 9, &["name"], ""), kit("Kit", 9, &["wash"], ""));
    let of = |name: &str, more: &str, local: &str, kit: &str| reads(LEXICAL, [name, more, local], &[("kit.rb", kit)]);
    assert_eq!([of("kit.name", "", KIT, &with), of("kit.name", "", KIT, &without)], [true, false]);
    let stated = r#""receiverType":"Kit""#;
    assert_eq!([of("other.name", stated, "", &with), of("other.name", stated, "", &without)], [true, false], "the call states the class");
    assert!(!reads(LEXICAL, ["this.kit.name", "", ""], &[("kit.rb", &without)]), "a field on the way");
}

#[test]
fn what_is_no_plain_read_of_a_known_class_may_be_anything() {
    let without = kit("Kit", 9, &[], "");
    let files = [("kit.rb", without.as_str())];
    assert!(reads("", ["kit.name", "", KIT], &files), "no constants to look up");
    assert!(reads(LEXICAL, ["kit.name=", "", KIT], &files), "a write");
    assert!(reads(LEXICAL, ["name", "", KIT], &files), "no receiver");
    assert!(reads(LEXICAL, ["other.name", "", KIT], &files), "nothing types it");
    assert!(reads(LEXICAL, ["kit.name", "", r#"{"name":"kit","type":"Shirt"}"#], &files), "a class of nobody");
    let from_head = fields(&[LEXICAL, r#""callPathsFromHead":true"#]);
    let cut = |stated: &str| reads(stated, ["kit.name", r#""receiverCut":true"#, KIT], &files);
    assert_eq!([cut(&from_head), cut(LEXICAL)], [true, false], "the end of a longer path");
    assert!(reads(LEXICAL, ["kit.a.b.c.d.e.f.g.h.name", "", KIT], &files), "a chain that is too long");
    assert!(!reads(LEXICAL, ["kit.name?", "", KIT], &files) && !reads(LEXICAL, ["kit.name!", "", KIT], &files), "a mark ends a name");
}

#[test]
fn a_member_of_a_base_is_not_that_of_a_namesake_of_the_base() {
    let below = kit("Kit", 9, &[], r#""extends":"Gear""#);
    let of = |files: &[(&str, &str)]| reads(LEXICAL, ["kit.name", "", KIT], &[&[("kit.rb", below.as_str())], files].concat());
    let (home, away, empty) = (kit("Gear", 9, &["name"], ""), kit("Gear", 19, &["name"], ""), kit("Gear", 9, &[], ""));
    assert!(of(&[("gear.rb", &home)]));
    assert!(of(&[("gear.rb", &away)]), "one class of the name is it, wherever it stands");
    assert!(!of(&[("gear.rb", &away), ("other/gear.rb", &empty)]), "`Home::Gear` is the base");
    assert!(of(&[("gear.rb", &home), ("other/gear.rb", &kit("Gear", 19, &[], ""))]));
}

#[test]
fn a_member_of_a_class_that_is_called_alike_is_not_that_of_another_path() {
    let own = kit("Kit", 9, &[], r#""extends":"Cup::Kit""#);
    let of = |end: u32| reads(LEXICAL, ["kit.name", "", KIT], &[("kit.rb", &own), ("cup.rb", &kit("Cup::Kit", end, &["name"], ""))]);
    assert!(of(9), "it descends from it");
    assert!(!of(19), "`Away::Cup::Kit` is no class that it names");
}

#[test]
fn a_field_of_the_class_or_of_a_base_bears_the_name() {
    let play = function("play", [2, 6], &calls("load", 5, ""));
    let property = |name: &str| format!(r#""properties":[{{"name":"{name}"}}]"#);
    let club = class("Club", [1, 9], &[play], &fields(&[&property("seats"), r#""extends":"Base""#]));
    let holds = list("classes", &[club, class("Base", [11, 19], &[], &property("load")), class("Other", [21, 29], &[], &property("draw"))]);
    with_run(Given { files: &[(CLUB, &holds)], ..Given::default() }, |cx| {
        let site = cx.site(CLUB, "Club.play", 5);
        let of = |owner: Option<&str>, name: &str| cx.names_own_field(site, owner.map(|owner| cx.name(owner)), cx.name(name)).unwrap();
        assert_eq!([of(Some("Club"), "seats"), of(None, "seats"), of(Some("Club"), "load")], [true; 3]);
        assert_eq!([of(None, "load"), of(Some("Club"), "draw")], [false; 2]);
    });
}
