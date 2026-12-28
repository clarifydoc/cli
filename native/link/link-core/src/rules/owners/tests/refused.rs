//! A bare call and the members of classes that its caller is not in.

use crate::rules::{paths_down_to, OtherMember};
use crate::tests::{call, class, classes, fields, function, list, param, with_run, Given};
use crate::Cx;

const WHOLE: &str = r#""frontEnd":{"parser":"tree-sitter","grammar":"cpp"}"#;
const HIDES: &str = r#""bareCallsHideReceivers":true"#;
const ONE: &str = r#""argCount":1"#;

/// `play` of `Garage` at line 5, which calls `load`, beside a `Van` that has the member.
#[derive(Clone, Copy)]
struct World<'s> {
    call: &'s str,
    caller: &'s str,
    garage: &'s str,
    /// The member of `Van` at line 22, with what it states.
    load: &'s str,
    rest: &'s [String],
    read: &'s str,
}

const WORLD: World = World { call: ONE, caller: "", garage: "", load: "", rest: &[], read: WHOLE };

impl World<'_> {
    fn ask<T>(self, ask: impl for<'r, 'm> FnOnce(Cx<'r, 'm>) -> T) -> T {
        let play = function("play", [4, 6], &fields(&[self.caller, &list("calls", &[call("load", 5, self.call)])]));
        let load = function("load", [22, 23], &fields(&[&list("params", &[param("crate", "")]), self.load]));
        let rows = [&[class("Garage", [1, 9], &[play], self.garage), class("Van", [21, 29], &[load], "")], self.rest].concat();
        let file = fields(&[self.read, &classes(&rows)]);
        with_run(Given { language: "cpp", stated: HIDES, files: &[("a.cpp", &file)], ..Given::default() }, ask)
    }

    /// Whether the call names no member of `Van`.
    fn refused(self) -> bool {
        self.ask(|cx| {
            let (file, name) = (cx.file_of("a.cpp"), cx.name("load"));
            cx.names_no_member_of(cx.site("a.cpp", "Garage.play", 5), Some(cx.name("Garage")), cx.holders_of(file, name), name).unwrap()
        })
    }
}

#[test]
fn the_paths_around_a_class_come_from_the_outermost_one_on() {
    let of = |class: &str| paths_down_to(class).map(str::to_owned).collect::<Vec<_>>();
    assert_eq!(of("Car"), ["Car"]);
    assert_eq!(of("Car::Engine::Valve"), ["Car", "Car::Engine", "Car::Engine::Valve"]);
}

#[test]
fn a_known_caller_names_no_member_of_a_class_apart() {
    assert!(WORLD.refused());
    assert!(!World { call: "", ..WORLD }.refused(), "its arguments were not counted");
    assert!(!World { read: "", ..WORLD }.refused(), "no parser read the file");
    assert!(!World { call: r#""argCount":1,"receiverCut":true"#, ..WORLD }.refused());
    assert!(!World { call: r#""argCount":1,"receiverType":"Van""#, ..WORLD }.refused());
    assert!(World { call: r#""argCount":1,"receiverType":"""#, ..WORLD }.refused(), "an empty type says nothing");
}

#[test]
fn a_friend_is_reached_by_its_bare_name() {
    assert!(!World { load: r#""friend":true"#, ..WORLD }.refused());
    assert!(!World { load: r#""isConstructor":true"#, ..WORLD }.refused());
    let constructs = |name: &str| World { rest: &[class(name, [31, 39], &[function("load", [32, 33], "")], "")], ..WORLD }.refused();
    assert_eq!([constructs("load"), constructs("Shed::load"), constructs("Shed::reload")], [false, false, true]);
}

#[test]
fn what_is_above_the_class_or_not_known_leaves_the_count_to_decide() {
    let two = r#""argCount":2"#;
    assert!(!World { garage: r#""extends":"Van""#, call: two, ..WORLD }.refused(), "it has the member itself");
    let unsure = [
        World { garage: r#""extends":"Lorry""#, ..WORLD },
        World { garage: r#""opaqueBase":true"#, ..WORLD },
        World { caller: r#""openOwner":true"#, ..WORLD },
        World { caller: r#""testCase":{"title":"plays","path":[],"kind":"case"}"#, ..WORLD },
    ];
    assert_eq!(unsure.map(World::refused), [false; 4], "the member takes one argument");
    assert_eq!(unsure.map(|world| World { call: two, ..world }.refused()), [true; 4], "it does not take two");
}

#[test]
fn the_classes_around_that_of_the_caller_count_too() {
    let of = |outer: &str| {
        let play = function("play", [4, 6], &list("calls", &[call("load", 5, ONE)]));
        let load = function("load", [22, 23], &list("params", &[param("crate", "")]));
        let rows = [class("Yard", [1, 19], &[], outer), class("Yard::Garage", [2, 9], &[play], ""), class("Van", [21, 29], &[load], "")];
        with_run(Given { language: "cpp", stated: HIDES, files: &[("a.cpp", &fields(&[WHOLE, &classes(&rows)]))], ..Given::default() }, |cx| {
            let (file, name) = (cx.file_of("a.cpp"), cx.name("load"));
            let site = cx.site("a.cpp", "Yard::Garage.play", 5);
            cx.names_no_member_of(site, Some(cx.name("Yard::Garage")), cx.holders_of(file, name), name).unwrap()
        })
    };
    assert_eq!([of(""), of(r#""extends":"Van""#), of(r#""extends":"Lorry""#)], [true, false, false]);
}

#[test]
fn a_free_function_is_known_and_a_member_of_an_unknown_class_is_not() {
    let of = |caller: &str, owner: Option<&str>| {
        let play = function(caller, [4, 6], &list("calls", &[call("load", 5, ONE)]));
        let load = function("load", [22, 23], &list("params", &[param("crate", "")]));
        let file = fields(&[WHOLE, &list("functions", &[play]), &classes(&[class("Van", [21, 29], &[load], "")])]);
        with_run(Given { language: "cpp", stated: HIDES, files: &[("a.cpp", &file)], ..Given::default() }, |cx| {
            let (file, name) = (cx.file_of("a.cpp"), cx.name("load"));
            cx.names_no_member_of(cx.site("a.cpp", caller, 5), owner.map(|owner| cx.name(owner)), cx.holders_of(file, name), name).unwrap()
        })
    };
    assert_eq!([of("play", Some("")), of("play", None), of("Shed.play", Some(""))], [true, false, false]);
}

#[test]
fn a_member_of_another_class_is_kept_guessed_or_dropped() {
    let of = |stated: &str, loaded: &str, van: [u32; 2], more: &str, owner: Option<&str>| {
        let play = function("play", [4, 6], &list("calls", &[call("load", 5, more)]));
        let load = function("load", [7, 7], &list("params", &[param("crate", "")]));
        let file = fields(&[WHOLE, &classes(&[class("Van", van, &[load], ""), class("Garage", [3, 9], &[play], "")])]);
        with_run(Given { language: "cpp", stated, loaded, files: &[("a.cpp", &file)], ..Given::default() }, |cx| {
            let van = owner.and_then(|owner| cx.class_of(crate::TypeRef { name: cx.name(owner), file: cx.file_of("a.cpp") }));
            cx.other_class_member(cx.site("a.cpp", "Garage.play", 5), Some(cx.name("Garage")), van, cx.name("load")).unwrap()
        })
    };
    let (around, beside, van) = ([1, 20], [7, 8], Some("Van"));
    assert_eq!(of("", "", around, ONE, van), OtherMember::Keep);
    assert_eq!(of("", "", beside, ONE, van), OtherMember::Drop { refused: false });
    assert_eq!(of("", r#""nestedClassesShareNothing":true"#, around, ONE, van), OtherMember::Drop { refused: false });
    assert_eq!(of(HIDES, "", beside, ONE, van), OtherMember::Drop { refused: true });
    assert_eq!(of(HIDES, "", beside, "", van), OtherMember::Guess, "its arguments were not counted");
    assert_eq!(of(HIDES, "", beside, ONE, None), OtherMember::Guess, "no class of the file holds it");
}
