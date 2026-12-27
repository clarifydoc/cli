//! What the type of a receiver says against a member that a guess has picked.

use super::*;
use crate::tests::{import, imports};

/// Whether the receiver of `club.kickOff` refuses the member at this place.
fn refuses(league: &League, (file, symbol): (&str, &str)) -> bool {
    league.ask(|cx| {
        let site = cx.site(CALLER, "Match.start", 5);
        let leaf = *cx.dotted_parts(site.name).last().unwrap();
        cx.receiver_type_refuses(site, leaf, (cx.file_of(file), cx.name(symbol))).unwrap()
    })
}

const CAR: (&str, &str) = ("car.kt", "Car.kickOff");

/// The project with the classes `Club` (without the member, unless said) and `Car` (with it).
fn league(has: &str, method: &str, club: String) -> League<'static> {
    let car = one_class(with_kick_off("Car", 1, ""));
    League::of([caller(["club.kickOff", has, method, "", ""]), ("club.kt", one_class(club)), ("car.kt", car)])
}

fn bare_club(more: &str) -> String {
    without_members("Club", 1, more)
}

#[test]
fn a_type_that_has_not_the_member_refuses_that_of_another_class() {
    let param = takes("club", "Club", "");
    assert!(refuses(&league("", &param, bare_club("")), CAR));
    assert!(refuses(&league("", &param, with_kick_off("Club", 1, "")), CAR), "it has one of its own");
    assert!(!refuses(&league("", &param, bare_club(r#""opaqueBase":true"#)), CAR), "a base that no class stands for may have it");
    let from_car = bare_club(r#""extends":"Car""#);
    assert!(!refuses(&league("", &param, from_car), CAR), "it is its own from a base");
    assert!(!refuses(&league("", "", bare_club("")), CAR), "nothing binds the name");
    assert!(!refuses(&league(r#""receiverType":"Club""#, &param, bare_club("")), CAR), "the call states the type itself");
    assert!(!refuses(&league(r#""receiverUntyped":true"#, &param, bare_club("")), CAR));
    assert!(!refuses(&league(r#""boundLocally":true"#, &param, bare_club("")), CAR));
}

#[test]
fn a_namesake_is_refused_only_for_what_its_type_says() {
    let mut other = league("", &takes("club", "Club", ""), bare_club(""));
    other.files.push(("cup.kt", one_class(with_kick_off("Club", 1, ""))));
    assert!(!refuses(&other, ("cup.kt", "Club.kickOff")), "it may be a part of the type");
}

#[test]
fn a_value_that_the_members_of_a_library_gave_refuses_every_method() {
    let car = |params: &str| one_class(class("Car", [1, 9], &[function("kickOff", [2, 3], params)], ""));
    let asked = |declared: &str, params: &str| {
        let has = format!(r#""receiverDeclared":{{"path":"","library":[{declared}]}}"#);
        refuses(&League::of([caller(["club.kickOff", &has, "", "", ""]), ("car.kt", car(params))]), CAR)
    };
    assert!(asked(r#""Builder","Process""#, ""));
    assert!(!asked("", ""));
    assert!(!asked(r#""Car","Process""#, ""), "a class of the project may be the one that is read");
    assert!(!asked(r#""Process""#, &takes("self", "Process", "")), "the function takes the value");
    assert!(asked(r#""Process""#, &takes("self", "String", "")));
}

#[test]
fn a_value_that_an_unknown_name_opens_is_of_no_class() {
    let asked = |params: &str, from: &str| {
        let local = list("localTypes", &[named("club", "", &format!(r#""entered":true,"from":"{from}""#))]);
        refuses(&league("", &fields(&[&local, params]), bare_club("")), CAR)
    };
    let untyped = r#""params":[{"name":"client"}]"#;
    assert!(asked(untyped, "client.Session.open()"));
    assert!(!asked(&takes("client", "Club", ""), "client.Session.open()"), "the parameter has a type");
    assert!(!asked("", "client.Session.open()"), "nothing says what the name is");
    assert!(!asked(untyped, "client.open"), "no method gives it");
}

#[test]
fn a_local_and_an_import_are_foreign_where_nothing_of_the_project_answers() {
    let asked = |method: &str, name: &str| {
        let kit = imports(&[import("kit", r#""specifiers":["kit"]"#)]);
        League::of([caller(["club.kickOff", "", method, "", &kit])]).states(r#""has":{"resolveImport":true}"#).ask(|cx| {
            let site = cx.site(CALLER, "Match.start", 5);
            let caller = cx.find_enclosing_callable(site, site.symbol).unwrap().unwrap();
            cx.foreign_or_untyped(site, caller, cx.name(name), 0).map_err(|_| "stopped")
        })
    };
    let local = |name: &str, from: &str| named(name, "", &format!(r#""from":"{from}""#));
    let params = r#""params":[{"name":"client"}]"#;
    let opened = fields(&[params, &list("localTypes", &[local("club", "client.open()"), local("car", "4 + 1"), local("cup", "cup.next()")])]);
    assert_eq!(asked(&opened, "club"), Ok(true));
    assert_eq!([asked(&opened, "car"), asked(&opened, "cup")], [Ok(false), Ok(false)]);
    assert_eq!(asked(r#""boundNames":["kit"]"#, "kit"), Ok(false));
    assert_eq!(asked("", "stadium"), Ok(false));
}

#[test]
fn the_maker_of_an_entered_value_is_its_path_without_the_method() {
    use crate::rules::declared::refusals::maker_of_entered;
    assert_eq!(maker_of_entered("client.Session.open()"), Some("client.Session"));
    assert_eq!(maker_of_entered("client.v2.Session.open()"), Some("client.v2.Session"));
    assert_eq!([maker_of_entered("open()"), maker_of_entered("client.open()"), maker_of_entered("client.Session.open(1)")], [None; 3]);
}

#[test]
fn a_type_of_the_language_is_told_by_its_last_name() {
    let asked = |has: &str, method: &str, in_class: &str, more: &str| {
        let files = [caller(["club.kickOff", has, method, in_class, more])];
        League { loaded: r#""builtinTypes":["String","string_view"]"#, ..League::of(files) }.ask(|cx| {
            let library = cx.receiver_declared_library(cx.site(CALLER, "Match.start", 5), cx.name("club")).unwrap();
            library.map(|library| cx.run.texts.get(library).to_owned())
        })
    };
    let typed = |written: &str| asked("", &takes("club", written, ""), "", "");
    assert_eq!(typed("String").as_deref(), Some("String"));
    assert_eq!(typed("const sports::string_view&").as_deref(), Some("string_view"));
    assert_eq!([typed("Club"), typed("any")], [None, None]);
    assert_eq!(asked("", "", &list("properties", &[named("club", "String", "")]), "").as_deref(), Some("String"));
    let local = |more: &str| list("localTypes", &[named("club", "String", more)]);
    assert_eq!(asked("", &local(""), "", "").as_deref(), Some("String"));
    assert_eq!(asked("", &local(r#""from":"open()""#), "", ""), None, "the type is a guess");
    let nearer = r#""receiverUntyped":true,"receiverType":"String""#;
    assert_eq!(asked(nearer, &takes("club", "Club", ""), "", "").as_deref(), Some("String"));
    let alias = r#""typeAliases":[{"name":"String","type":"Club","line":30}]"#;
    assert_eq!(asked("", &takes("club", "String", ""), "", alias), None, "the project has another type of the name");
}

#[test]
fn the_words_that_qualify_a_type_are_no_part_of_its_name() {
    use crate::rules::declared::declared_library::without_qualifiers;
    assert_eq!(without_qualifiers("static constexpr const kit::Club *&"), "kit::Club");
    assert_eq!(without_qualifiers("typename kit::Club<Car>::type"), "kit::Club");
    assert_eq!(without_qualifiers("struct constant?"), "constant");
}

#[test]
fn a_generic_type_is_its_name_and_its_arguments() {
    let parsed = |written: &str| {
        League::of([kicks_off("")]).ask(|cx| {
            let of = |text: Text| cx.run.texts.get(text).to_owned();
            cx.parse_generic_type(written).unwrap().map(|(name, args)| (of(name), args.into_iter().map(of).collect::<Vec<_>>()))
        })
    };
    let is = |name: &str, args: &[&str]| Some((name.to_owned(), args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>()));
    assert_eq!(parsed(" league.Squad<Player, Map<Car, Kit>>? "), is("Squad", &["Player", "Map<Car, Kit>"]));
    assert_eq!(parsed("Club"), is("Club", &[]));
    assert_eq!([parsed("Squad<Player"), parsed("Squad<Player, >"), parsed("[Player]"), parsed("")], [None, None, None, None]);
}

#[test]
fn a_field_of_the_name_may_hold_the_class() {
    let held = list("properties", &[named("coach", "league.Player<Car>?", ""), named("captain", "", "")]);
    League::of([caller(["club.kickOff", "", "", &held, ""])]).ask(|cx| {
        let holds = |name: &str, target: &str| cx.field_named_holds(cx.name(name), cx.name(target)).unwrap();
        assert!(holds("coach", "Player") && holds("coach", "cup.Player"));
        assert!(!holds("coach", "Car") && !holds("captain", "Player") && !holds("coach", ""));
    });
}

#[test]
fn a_member_is_told_by_its_line() {
    let two = class("Club", [1, 9], &[method("kickOff", 2), method("kickOff", 5)], "");
    League::of([kicks_off(""), ("club.kt", one_class(two))]).ask(|cx| {
        let at = |symbol: &str, line| {
            let member = cx.member_declared_at(cx.file_of("club.kt"), cx.name(symbol), line).unwrap();
            member.map(|member| member.of(cx.run.model()).line)
        };
        assert_eq!([at("Club.kickOff", 5), at("Club.kickOff", 2)], [Some(5), Some(2)]);
        assert_eq!([at("Club.kickOff", 3), at("Club.park", 2), at("Car.kickOff", 2), at("kickOff", 2)], [None; 4]);
    });
}
