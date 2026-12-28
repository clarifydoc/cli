//! What the project adds to the types of libraries, and which receivers have such a type.

use super::*;
use crate::calls::Place;
use crate::tests::{import, imports};
use link_api::{ElementUse, ImportedDirectory};

const NOTHING: [&str; 0] = [];
const EXTENSION: &str = r#""extension":true"#;

/// A file that adds `kickOff` to the type.
fn adds(name: &str, line: u32, more: &str) -> String {
    one_class(with_kick_off(name, line, &fields(&[EXTENSION, more])))
}

#[test]
fn a_part_of_a_type_of_a_library_answers_for_it() {
    let league = League::of([kicks_off(""), ("text.kt", adds("String", 1, ""))]);
    assert_eq!(league.on_type("String", None), ["text.kt String.kickOff:2 Injection"]);
    assert_eq!(league.on_type("Number", None), NOTHING);
    let two = League::of([kicks_off(""), ("text.kt", adds("String", 1, "")), ("more.kt", adds("String", 1, ""))]);
    assert_eq!(two.on_type("String", None), NOTHING, "two parts of one level decide nothing");
    let own = League::of([kicks_off(""), ("text.kt", adds("Club", 1, "")), ("club.kt", one_class(without_members("Club", 1, "")))]);
    own.ask(|cx| {
        let part = crate::TypeRef { name: cx.name("Club"), file: cx.file_of("text.kt") };
        assert_eq!(cx.library_type_part(part), Ok(false), "the project declares the type");
    });
    league.ask(|cx| assert_eq!(cx.library_type_part(crate::TypeRef { name: cx.name("String"), file: cx.file_of("text.kt") }), Ok(true)));
}

#[test]
fn a_class_reaches_what_is_added_to_its_base_in_a_library() {
    let club = one_class(without_members("Club", 1, r#""extends":"Screen""#));
    let league = League::of([kicks_off(""), ("club.kt", club), ("screen.kt", adds("Screen", 1, ""))]);
    assert_eq!(league.on_type("Club", Some("club.kt")), ["screen.kt Screen.kickOff:2 Injection on Club"]);
}

#[test]
fn a_supertype_of_a_type_of_a_library_answers_behind_it() {
    const HOOKS: Hooks = Hooks { library_supertypes: Some(|name| (name == "String").then(|| vec!["Text", "Values"])), ..Hooks::NONE };
    let league = |files: Vec<(&'static str, String)>| League { hooks: &HOOKS, loaded: r#""hasLoaded":{"librarySupertypes":true}"#, files, ..League::of([]) };
    let (values, text) = (("values.kt", adds("Values", 1, "")), ("text.kt", adds("Text", 11, "")));
    assert_eq!(league(vec![kicks_off(""), values.clone()]).on_type("String", None), ["values.kt Values.kickOff:2 Injection"]);
    assert_eq!(league(vec![kicks_off(""), values, text]).on_type("String", None), ["text.kt Text.kickOff:12 Injection"], "the nearest");
}

#[test]
fn a_part_with_type_arguments_keeps_what_the_project_declares() {
    let part = |supertypes: &str| adds("String", 1, &format!(r#""implements":[{supertypes}]"#));
    let badge = one_class(with_kick_off("Badge", 1, r#""kind":"interface""#));
    let asked = |supertypes: &str| League::of([kicks_off(""), ("text.kt", part(supertypes)), ("badge.kt", badge.clone())]).on_type("String", None).len();
    assert_eq!(asked(r#""Equal<Car>""#), 0, "the library has such implementations too");
    assert_eq!(asked(r#""Equal<Car>","Badge""#), 1);
    assert_eq!(asked(r#""Badge<Car>""#), 1);
}

#[test]
fn a_part_needs_its_interface_in_scope() {
    let badge = one_class(with_kick_off("Badge", 1, r#""kind":"interface""#));
    let asked = |import: &str| {
        let (path, holds) = kicks_off("");
        let part = adds("String", 1, r#""implements":["Badge"]"#);
        League::of([(path, fields(&[&holds, import])), ("text.kt", part), ("badge.kt", badge.clone())])
            .states(r#""libraryPartsNeedInterfaceInScope":true"#)
            .on_type("String", None)
            .len()
    };
    assert_eq!(asked(""), 0);
    assert_eq!(asked(&imports(&[import("badge", r#""specifiers":["Badge"]"#)])), 1);
    assert_eq!(asked(&imports(&[import("badge", r#""specifiers":["Kit"]"#)])), 0);
}

#[test]
fn a_private_member_and_one_that_the_call_does_not_fit_are_no_answer() {
    let asked = |more: &str, count: &str| {
        let part = one_class(class("String", [1, 9], &[function("kickOff", [2, 3], more)], EXTENSION));
        League::of([caller(["name.kickOff", count, "", "", ""]), ("text.kt", part)]).ask(|cx| {
            let site = cx.site(CALLER, "Match.start", 5);
            let fit = crate::Fit::of_call(cx.run, site.call);
            let of = |file: &str| cx.library_type_member(cx.file_of(file), cx.name("String"), cx.name("kickOff"), Some(&fit)).unwrap().is_some();
            [of(CALLER), of("text.kt")]
        })
    };
    assert_eq!(asked("", r#""argCount":0"#), [true; 2]);
    assert_eq!(asked(r#""visibility":"private""#, r#""argCount":0"#), [false, true]);
    let one = takes("minute", "Number", "");
    assert_eq!([asked(&one, r#""argCount":1"#), asked(&one, r#""argCount":3"#)], [[true; 2], [false; 2]]);
}

/// The type of a library that the name `club` has in the method, whose class and file have these fields.
fn library_type(method: &str, in_class: &str, stated: Option<&str>) -> Option<String> {
    League::of([caller(["club.kickOff", "", method, in_class, ""])]).ask(|cx| {
        let site = cx.site(CALLER, "Match.start", 5);
        let receiver = cx.call_receiver(site, cx.run.language_of(site.file)).unwrap().unwrap();
        let library = cx.library_receiver_type_of(Place::of(cx.run, site), &receiver, stated.map(|stated| cx.name(stated)));
        library.unwrap().map(|library| cx.run.texts.get(library).to_owned())
    })
}

#[test]
fn the_type_of_a_receiver_is_what_is_written_on_its_name() {
    let of_param = |written: &str| library_type(&takes("club", written, ""), "", None);
    assert_eq!(of_param("String").as_deref(), Some("String"));
    assert_eq!(of_param("sports.Text").as_deref(), Some("Text"), "a type is extended under its own name");
    assert_eq!([of_param("any"), of_param("List<Club>"), of_param("3d")], [None, None, None]);
    assert_eq!(library_type(&takes("club", "String", r#""typeAsWritten":"Number""#), "", None).as_deref(), Some("Number"));
    assert_eq!(library_type("", &list("properties", &[named("club", "String", "")]), None).as_deref(), Some("String"));
    assert_eq!(library_type(&takes("club", "String", ""), "", Some("Number")).as_deref(), Some("Number"), "a nearer binding says another");
}

#[test]
fn every_local_of_the_name_states_the_same_type() {
    let of_locals = |locals: &[String]| library_type(&fields(&[&list("localTypes", locals), &takes("club", "Number", "")]), "", None);
    let text = named("club", "String", "");
    assert_eq!(of_locals(&[text.clone(), text.clone()]).as_deref(), Some("String"));
    assert_eq!(of_locals(&[text.clone(), named("club", "Number", "")]), None);
    assert_eq!(of_locals(&[named("club", "String", r#""soft":true"#)]), None, "the author did not write it");
    assert_eq!(of_locals(&[named("club", "String", r#""fromIndex":0"#)]), None);
}

const ELEMENTS: Hooks = Hooks {
    collection_element_of: Some(|written, _: Option<ElementUse>| {
        let inner = written.strip_suffix('>')?.split_once('<')?.1;
        Some(inner.into())
    }),
    ..Hooks::NONE
};

const ELEMENTS_STATED: &str = r#""has":{"collectionElementOf":true}"#;
const COLLECTIONS: &str = r#""builtinTypes":["Iterable","List"]"#;

/// The functions of a file that add `kickOff` to these collections, each on its own line from 1 on.
fn on_collections(collections: &[&str]) -> String {
    let on = |(at, written): (usize, &&str)| function("kickOff", [at as u32 + 1; 2], &takes("clubs", written, IS_RECEIVER));
    list("functions", &collections.iter().enumerate().map(on).collect::<Vec<_>>())
}

#[test]
fn an_extension_on_a_collection_answers_for_its_element() {
    let asked = |has: &str, method: &str, in_class: &str, collections: &[&str]| {
        let files = [caller(["club.kickOff", has, method, in_class, ""]), ("more.kt", on_collections(collections))];
        League { hooks: &ELEMENTS, stated: ELEMENTS_STATED, loaded: COLLECTIONS, ..League::of(files) }.ask(|cx| {
            let site = cx.site(CALLER, "Match.start", 5);
            let leaf = cx.name("kickOff");
            let nearer = has.contains("receiverFrom");
            told(cx, if nearer { cx.nearer_extension_link(site, leaf) } else { cx.resolve_through_declared_type(site, &cx.dotted_parts(site.name), leaf) })
        })
    };
    let param = takes("club", "List<Club>", "");
    assert_eq!(asked("", &param, "", &["List<Car>", "List<Club>"]), ["more.kt kickOff:2 Injection"]);
    assert_eq!(asked("", &param, "", &["Iterable<Club>", "List<Club>"]), ["more.kt kickOff:2 Injection"], "that on its own collection");
    assert_eq!(asked("", &param, "", &["Iterable<Club>"]), ["more.kt kickOff:1 Injection"]);
    assert_eq!(asked("", "", &list("properties", &[named("club", "List<Club>", "")]), &["List<Club>"]), ["more.kt kickOff:1 Injection"]);
    let nearer = r#""receiverUntyped":true,"receiverFrom":{"from":"","type":"List<Club>"}"#;
    assert_eq!(asked(nearer, "", "", &["List<Club>"]), ["more.kt kickOff:1 Injection"]);
}

#[test]
fn a_nearer_binding_states_the_type_or_that_of_what_it_is_taken_from() {
    let asked = |has: &str| {
        let files = [caller(["club.kickOff", has, &takes("squad", " List<Club> ", ""), "", ""])];
        League { hooks: &ELEMENTS, stated: ELEMENTS_STATED, loaded: COLLECTIONS, ..League::of(files) }.ask(|cx| {
            let site = cx.site(CALLER, "Match.start", 5);
            let said = |written: Option<Text>| written.map_or("none", |written| cx.run.texts.get(written)).to_owned();
            (cx.nearer_written_type(site, cx.run.language_of(site.file)).map(said), said(cx.nearer_type_of(site)))
        })
    };
    let is = |written: &str, nearer: &str| (Ok(written.to_owned()), nearer.to_owned());
    assert_eq!(asked(r#""receiverType":"Club""#), is("Club", "Club"));
    assert_eq!(asked(r#""receiverFrom":{"from":"clubs","type":"Club"}"#), is("Club", "Club"));
    assert_eq!(asked(r#""receiverFrom":{"from":"clubs","type":"Club","awaited":true}"#), is("none", "none"));
    assert_eq!(asked(r#""receiverFrom":{"from":"clubs","type":"List<Club>","element":true}"#), is("Club", "none"));
    assert_eq!(asked(r#""receiverFrom":{"from":"clubs.first","element":true}"#), is("none", "none"));
    assert_eq!(asked(r#""receiverFrom":{"from":"clubs","element":true}"#), is("none", "none"));
    assert_eq!(asked(r#""receiverFrom":{"from":"squad"}"#), is(" List<Club> ", "none"));
    assert_eq!(asked(r#""receiverFrom":{"from":"squad","element":true}"#), is("Club", "none"));
}

const PACKAGES: &str = r#""importsNameDirectories":true,"directoryScope":true,"packageEcosystems":["npm"],"has":{"packageDirectory":true}"#;
const NO_DIRECTORY: Hooks = Hooks { package_directory: Some(|_, _, _, _| ImportedDirectory::Outside), ..Hooks::NONE };

#[test]
fn a_value_of_a_type_from_a_package_of_a_library_is_no_class_of_the_project() {
    let builder = function("newSquad", [20, 22], r#""returnType":"kit.Squad","calls":[{"name":"squad","line":21,"kind":"internal","construction":"literal"}]"#);
    let asked = |method: &str, target: Option<&str>| {
        let more = fields(&[&imports(&[import("example.com/kit", r#""specifiers":["kit"]"#)]), &list("functions", std::slice::from_ref(&builder))]);
        League { hooks: &NO_DIRECTORY, ..League::of([caller(["club.kickOff", "", method, "", &more])]) }.states(PACKAGES).ask(|cx| {
            let site = cx.site(CALLER, "Match.start", 5);
            cx.receiver_from_library(site, target.map(|target| cx.name(target)))
        })
    };
    let typed = |written: &str| takes("club", written, "");
    assert_eq!(asked(&typed("*kit.Squad"), None), Ok(true));
    assert_eq!(asked(&typed("[]kit.Squad"), None), Ok(true), "the elements of a collection");
    assert_eq!(asked(&typed("Squad"), None), Ok(false));
    assert_eq!(asked(&typed("kit.Option[Club]"), Some("Club")), Ok(false), "its arguments name the class");
    assert_eq!(asked(&typed("kit.Option[league.Club]"), Some("Club")), Ok(true), "a class of another package has the name");
    assert_eq!(asked(&typed("kit.Squad"), Some("squad")), Ok(false), "a function here builds the class under this type");
    let locals = |types: &[&str]| list("localTypes", &types.iter().map(|written| named("club", written, "")).collect::<Vec<_>>());
    assert_eq!(asked(&locals(&["kit.Squad", "kit.Car"]), None), Ok(true));
    assert_eq!(asked(&locals(&["kit.Squad", "Car"]), None), Ok(false), "the call may stand in the block of the other");
    let made = |from: &str| list("localTypes", &[named("club", "", &format!(r#""from":"{from}""#))]);
    assert_eq!([asked(&made("kit.Open()"), None), asked(&made(""), None)], [Ok(true), Ok(false)]);
}

const FIELDS: Hooks = Hooks { library_property_type: Some(|name, field| (name == "Screen" && field == "view").then_some("View")), ..Hooks::NONE };

#[test]
fn a_class_has_the_properties_of_its_base_in_a_library() {
    let asked = |club: String, field: &str| {
        let club = fields(&[&one_class(club), r#""frontEnd":{"parser":"tree-sitter","grammar":"league"}"#]);
        let files = [kicks_off(""), ("club.kt", club)];
        League { hooks: &FIELDS, loaded: r#""hasLoaded":{"libraryPropertyType":true}"#, ..League::of(files) }.ask(|cx| {
            let field = cx.library_field_type((cx.name("Club"), Some(cx.file_of("club.kt"))), cx.name(field)).unwrap();
            field.map(|field| cx.run.texts.get(field.text).to_owned())
        })
    };
    let club = |more: &str| without_members("Club", 1, &fields(&[r#""extends":"Screen""#, more]));
    assert_eq!(asked(club(""), "view").as_deref(), Some("View"));
    assert_eq!(asked(club(""), "coach"), None);
    assert_eq!(asked(club(&list("properties", &[named("view", "Table", "")])), "view"), None, "the class declares it itself");
    assert_eq!(asked(without_members("Club", 1, ""), "view"), None);
}

#[test]
fn a_path_through_a_namespace_that_nothing_opens_is_foreign() {
    let club = one_class(without_members("Club", 1, r#""namespace":"league""#));
    let asked = |written: &str| {
        let has = format!(r#""receiverType":"{written}""#);
        League::of([caller(["club.kickOff", &has, "", "", ""]), ("club.kt", club.clone())])
            .ask(|cx| cx.written_through_foreign_namespace(cx.site(CALLER, "Match.start", 5), cx.name("Club")))
    };
    assert_eq!(asked("kit::Club"), Ok(true));
    assert_eq!([asked("Club"), asked("kit::Car"), asked("")], [Ok(false), Ok(false), Ok(false)]);
    assert_eq!(asked("Club::Club"), Ok(false), "a class of the project owns it");
}

/// What answers `kickOff` on a property of a value that a binding around the call types.
fn on_property(called: &str, from: &str, files: &[(&'static str, String)]) -> Vec<String> {
    let read = r#""frontEnd":{"parser":"tree-sitter","grammar":"league"}"#;
    let mut all = vec![caller([called, &format!(r#""receiverFrom":{{"from":"","type":"{from}"}}"#), "", "", read])];
    all.extend_from_slice(files);
    League { hooks: &FIELDS, loaded: r#""hasLoaded":{"libraryPropertyType":true}"#, files: all, ..League::of([]) }.declared()
}

#[test]
fn a_property_of_a_bound_value_has_what_the_project_adds_to_its_library_type() {
    let club = |more: &str| ("club.kt", one_class(without_members("Club", 1, more)));
    let name = list("properties", &[named("name", "String", "")]);
    let files = [club(&name), ("text.kt", adds("String", 1, ""))];
    assert_eq!(on_property("club.name.kickOff", "Club", &files), ["text.kt String.kickOff:2 Injection"]);
    assert_eq!(on_property("club.badge.kickOff", "Club", &files), NOTHING);
    assert_eq!(on_property("club.name().kickOff", "Club", &files), NOTHING, "a call is no property");
    let match_of = ("round.kt", one_class(without_members("Round", 1, &list("properties", &[named("club", "Club", "")]))));
    let [club, text] = files;
    assert_eq!(on_property("round.club.name.kickOff", "Round", &[match_of, club, text]), ["text.kt String.kickOff:2 Injection"]);
}

#[test]
fn a_property_of_a_bound_value_of_a_library_has_the_type_that_the_library_gives_it() {
    let files = [("view.kt", adds("View", 1, ""))];
    assert_eq!(on_property("screen.view.kickOff", "Screen", &files), ["view.kt View.kickOff:2 Injection"]);
    assert_eq!(on_property("screen.title.kickOff", "Screen", &files), NOTHING);
    assert_eq!(on_property("screen.view.layer.kickOff", "Screen", &files), NOTHING, "only one step is known");
}
