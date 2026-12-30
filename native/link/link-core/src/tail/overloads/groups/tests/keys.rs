//! The keys that arguments and parameters are held against each other by, and what a link names.

use super::*;
use crate::basics::arg_fit::Ranking;
use crate::tail::overloads::{Param, VariadicTail};
use crate::tests::{call, class, classes, fields, function, functions, list, method, param, params, typed};
use link_api::{CallHooks, Text};
use model::{Language, SymbolLinkStrategy};

const CLUB: &str = "src/club.go";
const GO: Language = Language::Go;

/// `int`, `long` and `string` are values, `char*` is a string and a reference is what it refers to.
const FOLDS: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| match written.trim_start_matches("const ").trim_end_matches('&') {
            "char*" => "string".into(),
            key => crate::basics::names::last_step(crate::basics::names::before_generics(key)).to_owned().into(),
        }),
        refuses_argument: Some(|kind, written, _| (kind == "null" && written == "int?").then_some(false)),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

const KEYS: &str = r#""calls":{"has":{"overloadTypeKey":true,"refusesArgument":true}}"#;

fn asked<T>(loaded: &str, files: &[(&str, &str)], ask: impl FnOnce(&Picking) -> T) -> T {
    picking(Given { hooks: &FOLDS, loaded, files, ..Given::default() }, ask)
}

fn alias(name: &str, of: &str, line: u32) -> String {
    format!(r#"{{"name":"{name}","type":"{of}","line":{line}}}"#)
}

/// The key of each type as it is written in the first file.
fn keys<const N: usize>(loaded: &str, files: &[(&str, &str)], written: [&str; N]) -> [String; N] {
    asked(loaded, files, |picking| written.map(|written| key(picking, written)))
}

fn key(picking: &Picking, written: &str) -> String {
    let cx = picking.cx;
    let file = cx.run.files()[0].file_path;
    let ranked = Ranking::of(cx.run.call_facts(GO));
    cx.run.texts.get(picking.key_in(GO, file, cx.name(written), ranked, None).unwrap()).to_owned()
}

#[test]
fn a_type_is_known_by_what_its_aliases_stand_for() {
    let aliases = [
        alias("Offset", "long", 2),
        alias("Lap", "Offset", 3),
        alias("Name", "char*", 4),
        alias("Goal", "Post", 5),
        alias("Post", "Goal", 6),
        alias("Kit", "Shirt", 7),
        alias("Club", "int", 8),
        alias("Inner", "int", 21),
        alias("A", "B", 9),
        alias("B", "C", 9),
        alias("C", "D", 9),
        alias("D", "E", 9),
        alias("E", "int", 9),
        alias("League::Rank", "int", 10),
        alias("Self", "Self", 11),
    ];
    let holds = fields(&[&list("typeAliases", &aliases), &classes(&[class("Club", [20, 29], &[], "")])]);
    let files = [(CLUB, holds.as_str())];
    macro_rules! of {
        ($written:expr) => {
            keys(KEYS, &files, $written)
        };
    }
    assert_eq!(of!(["int", "Offset", "const Lap&", "Name"]), ["int", "long", "long", "string"]);
    // Two that name each other, one of a type that nothing declares, and one that a class of the name hides, stand for nothing.
    assert_eq!(of!(["Goal", "Kit", "Club", "Self"]), ["Goal", "Kit", "Club", "Self"]);
    // An alias inside a class is that class's own, and more than four are not followed.
    assert_eq!(of!(["Inner", "B", "A", "Rank"]), ["Inner", "int", "A", "int"]);
    // A pointer keeps its stars, but for one to a class. What the alias makes of it is spelled as the language does.
    assert_eq!(of!(["Offset*", "Offset**", "Club*", "Club**", "Kit*"]), ["long*", "long**", "Club", "Club**", "Kit*"]);
    // Written through a class it is another alias, through a namespace the same.
    assert_eq!(of!(["Club::Offset", "const Club.Offset&", "league::Offset", "a:Offset"]), ["Offset", "Offset", "long", "a:Offset"]);
    // Without any alias the key stays as it is.
    assert_eq!(keys(KEYS, &[(CLUB, "")], ["Offset", "Club*", "int*"]), ["Offset", "Club*", "int*"]);
}

#[test]
fn the_alias_of_the_file_goes_before_the_others_which_must_agree() {
    let one = |name: &str, of: &str| list("typeAliases", &[alias(name, of, 1)]);
    let [own, long, int, chain] = [one("Lap", "int"), one("Lap", "long"), one("Lap", "int"), one("Cup", "Lap")];
    let lap = |files: &[(&str, &str)]| keys(KEYS, files, ["Lap", "Cup"]);
    assert_eq!(lap(&[(CLUB, &own), ("b.go", &long)]), ["int", "Cup"]);
    assert_eq!(lap(&[(CLUB, ""), ("b.go", &long), ("c.go", &int)]), ["Lap", "Cup"]);
    assert_eq!(lap(&[(CLUB, ""), ("b.go", &int), ("c.go", &int)]), ["int", "Cup"]);
    // The alias under an alias is looked for from the file of the first.
    let both = list("typeAliases", &[alias("Cup", "Lap", 1), alias("Lap", "int", 2)]);
    assert_eq!(lap(&[(CLUB, ""), ("b.go", &both), ("c.go", &long)]), ["Lap", "int"]);
    assert_eq!(lap(&[(CLUB, &chain), ("b.go", &int), ("c.go", &long)]), ["Lap", "Cup"]);
}

#[test]
fn a_language_adds_the_keys_that_it_converts_among_themselves() {
    let holds = list("typeAliases", &[alias("Lap", "qint", 1)]);
    let stated = r#""calls":{"conversionRanks":true,"convertsAmong":["qint"],"has":{"overloadTypeKey":true}}"#;
    assert_eq!(keys(stated, &[(CLUB, &holds)], ["Lap"]), ["qint"]);
    assert_eq!(keys(KEYS, &[(CLUB, &holds)], ["Lap"]), ["Lap"]);
}

#[test]
fn the_type_of_another_type_is_no_class_of_its_last_name() {
    let holds = fields(&[&list("typeAliases", &[alias("Lap", "int", 1)]), &classes(&[class("Tag", [2, 3], &[], ""), class("Cup::Tag", [5, 6], &[], "")])]);
    let unknown = r#""calls":{"undeclaredTypesUnknown":true,"has":{"overloadTypeKey":true}}"#;
    let written = ["Ticket.Tag", "Cup.Tag", "Tag", "a.b.Tag<X.Y>", "Ticket.Lap", "Ticket::Tag"];
    assert_eq!(keys(unknown, &[(CLUB, &holds)], written), ["Ticket.Tag", "Tag", "Tag", "a.b.Tag", "int", "Tag"]);
    assert_eq!(keys(KEYS, &[(CLUB, &holds)], written), ["Tag", "Tag", "Tag", "Tag", "int", "Tag"]);
    // The marks around the name are no part of it.
    let marked = ["const Ticket.Tag", "Ticket.Tag&", "const Ticket.Tag&", "const Cup.Tag&"];
    assert_eq!(keys(unknown, &[(CLUB, &holds)], marked), ["Ticket.Tag", "Ticket.Tag", "Ticket.Tag", "Tag"]);
}

#[test]
fn a_variable_of_an_alias_that_stands_for_nothing_known_is_known_by_its_spelling() {
    let holds = fields(&[
        &list("typeAliases", &[alias("Kit", "Shirt", 1), alias("Lap", "int", 2), alias("Club", "Shirt", 3)]),
        &classes(&[class("Club", [20, 29], &[], "")]),
        &functions(&[function("play", [5, 9], &list("localAliases", &[r#"{"name":"Own","line":6}"#]))]),
    ]);
    asked(KEYS, &[(CLUB, &holds)], |picking| {
        let (cx, file) = (picking.cx, picking.cx.file_of(CLUB));
        let caller = &cx.run.files()[0].functions.of(cx.run.model())[0];
        let of = |written: &str, caller| cx.run.texts.get(picking.key_in(GO, file, cx.name(written), Ranking::default(), caller).unwrap());
        assert!(!picking.is_alias("Kit"));
        assert_eq!(["Kit", "Lap", "Club", "Own", "Cup"].map(|written| of(written, Some(caller))), ["~Kit", "int", "Club", "~Own", "Cup"]);
        assert_eq!(of("Kit", None), "Kit");
        // The names are read by the first question for a key.
        assert_eq!(["Kit", "Own"].map(|name| picking.is_alias(name)), [true, false]);
    });
}

#[test]
fn a_pass_over_groups_that_another_made_knows_no_alias_before_its_own_first_key() {
    let holds = list("typeAliases", &[alias("Kit", "Shirt", 1)]);
    with_run(stating(KEYS, &[(CLUB, &fields(&[&holds]))]), |cx| {
        let (mut links, groups) = (Links::default(), ProjectGroups::default());
        for _ in 0..2 {
            let picking = Picking::new(cx, &mut links, &groups, false).unwrap();
            assert!(!picking.is_alias("Kit"));
            picking.key_in(GO, cx.file_of(CLUB), cx.name("Kit"), Ranking::default(), None).unwrap();
            assert!(picking.is_alias("Kit"));
        }
    });
}

/// Three functions `pass` with these parameters.
fn passing(first: &[String], second: &[String]) -> String {
    functions(&[
        function("pass", [1, 1], &params(first)),
        function("pass", [2, 2], &fields(&[&params(second), r#""typeParameterNames":["T"]"#])),
        method("pass", 3),
    ])
}

#[test]
fn a_null_says_nothing_of_a_value_that_takes_one() {
    let holds = passing(&[typed("to", "int?"), typed("by", "int"), typed("for", "Club")], &[]);
    let folds = r#""calls":{"has":{"overloadTypeKey":true,"refusesArgument":true}}"#;
    asked(folds, &[(CLUB, &holds)], |picking| {
        let cx = picking.cx;
        let of = overload(picking, "pass", 1);
        let key = |at: usize, kind: Option<&str>, written: &str| {
            let param = picking.overload(of).params[at];
            picking.key_for(of, param, kind.map(|kind| cx.name(kind)), GO, cx.name(written)).unwrap().map(|key| cx.run.texts.get(key))
        };
        assert_eq!([key(0, Some("null"), "int"), key(0, Some("int"), "int"), key(0, None, "int")], [None, Some("int"), Some("int")]);
        // It is the declared type that says so, whatever the type is held as.
        assert_eq!([key(1, Some("null"), "int"), key(2, Some("null"), "Club"), key(0, Some("null"), "Club")], [Some("int"), Some("Club"), Some("Club")]);
    });
}

fn signature<'m>(picking: &Picking<'_, '_, 'm>, params: &[Param<'m>], language: Option<Language>) -> String {
    let signature = picking.signature_of(picking.cx.file_of(CLUB), params, language, Ranking::default()).unwrap();
    signature.iter().map(|key| picking.cx.run.texts.get(*key)).collect::<Vec<_>>().join(",")
}

#[test]
fn a_signature_is_the_keys_of_the_parameters() {
    let holds = fields(&[&passing(&[typed("to", "Lap"), param("by", ""), typed("of", "")], &[]), &list("typeAliases", &[alias("Lap", "int", 9)])]);
    asked(KEYS, &[(CLUB, &holds)], |picking| {
        let own = &picking.overload(overload(picking, "pass", 1)).params;
        let of = |language| signature(picking, own, language);
        assert_eq!([of(Some(GO)), of(None), signature(picking, &[], None)], ["int,?,?", "Lap,?,?", ""]);
        assert_eq!(signature(picking, &[Param::Instance(picking.cx.name("Club"))], Some(GO)), "Club");
    });
}

#[test]
fn the_rest_of_the_arguments_is_held_against_an_element_or_the_array() {
    let rest = |of: &str| param("rest", &format!(r#""type":"{of}","variadic":true"#));
    let tail = |of: &str| {
        asked(KEYS, &[(CLUB, &passing(&[typed("to", "int")], &[rest(of)]))], |picking| {
            let shown = |key: Text| picking.cx.run.texts.get(key).to_owned();
            match picking.variadic_tail(overload(picking, "pass", 2), GO).unwrap() {
                VariadicTail::Of { element, array } => Some((shown(element), array.map(shown))),
                VariadicTail::Unknown { array: None } => None,
                VariadicTail::Unknown { .. } | VariadicTail::Untyped => panic!("a type or none"),
            }
        })
    };
    let of = |element: &str, array: &str| Some((element.to_owned(), Some(array.to_owned())));
    assert_eq!([tail("Club..."), tail("Club[]"), tail("int")], [of("Club", "Club[]"), of("Club", "Club[]"), of("int", "int[]")]);
    assert_eq!([tail("T..."), tail(""), tail("...")], [None, None, None]);
    asked(KEYS, &[(CLUB, &passing(&[typed("to", "int")], &[]))], |picking| {
        assert_eq!(picking.variadic_tail(overload(picking, "pass", 1), GO).unwrap(), VariadicTail::Unknown { array: None });
    });
}

#[test]
fn a_link_names_its_target_by_the_last_name_of_the_call() {
    let holds = fields(&[
        &functions(&[function("play", [1, 9], &list("calls", &[call("pass", 5, "")])), method("pass", 11), method("pass", 12)]),
        &classes(&[class("Club", [21, 29], &[method("Club", 22)], "")]),
    ]);
    let given = Given { stated: r#""constructorCalls":["Create"]"#, ..stating("", &[]) };
    picking(Given { files: &[(CLUB, &holds)], ..given }, |picking| {
        let cx = picking.cx;
        let names = |called: &str, target: &str, strategy, leaf: &str| {
            let link = link_on(picking, 5, called);
            let target = cx.name(target);
            picking.change(link, |link| (link.target_symbol, link.strategy) = (target, strategy));
            picking.names_target(link, leaf)
        };
        let direct = SymbolLinkStrategy::Direct;
        assert_eq!([names("cup.pass", "Club.pass", direct, "pass"), names("cup.pass", "Club.shoot", direct, "pass")], [true, false]);
        assert_eq!([SymbolLinkStrategy::Inheritance, direct].map(|by| names("super", "Club.play", by, "super")), [true, false]);
        assert_eq!([names("Club.Create", "Club.Club", direct, "Create"), names("Club.Make", "Club.Club", direct, "Make")], [true, false]);
        assert_eq!([names("Club.Create", "Club.rest", direct, "Create"), names("Create", "play", direct, "Create")], [false, false]);
    });
    use crate::tail::overloads::groups::keys::leaf_of;
    assert_eq!(["new  League.Club<Cup.Kit>", "a::b", "newClub", "Club", "new"].map(leaf_of), ["Club", "b", "newClub", "Club", "new"]);
}
