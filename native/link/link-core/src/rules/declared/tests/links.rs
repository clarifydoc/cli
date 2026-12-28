//! The links from a type to its member.

use super::*;
use crate::tests::{import, importing, PATH_HOOKS};
use std::slice::from_ref;

const NOTHING: [&str; 0] = [];

#[test]
fn a_member_of_a_base_says_on_which_type_it_was_called() {
    let cup = classes(&[without_members("CupClub", 21, r#""extends":"Club""#), with_kick_off("Club", 1, "")]);
    let league = League::of([kicks_off(""), ("club.kt", one_class(with_kick_off("Club", 1, ""))), ("cup.kt", cup)]);
    assert_eq!(league.on_type("Club", Some("club.kt")), ["club.kt Club.kickOff:2 Injection"]);
    assert_eq!(league.on_type("CupClub", Some("cup.kt")), ["cup.kt Club.kickOff:2 Injection on CupClub"]);
    assert_eq!(league.on_type("Stadium", Some("club.kt")), NOTHING);
}

#[test]
fn a_query_of_a_class_answers_its_own_methods_first() {
    let extends = r#""mixins":[{"name":"Fans","kind":"extend"}]"#;
    let clubs = classes(&[with_kick_off("Club", 1, extends), with_kick_off("Fans", 21, "")]);
    let league = League::of([kicks_off(""), ("club.kt", clubs)]);
    let of_class = |class_side| league.on_point("Club", Some("club.kt"), |_, point| point.class_side = class_side);
    assert_eq!(of_class(true), ["club.kt Fans.kickOff:22 Injection on Club"]);
    assert_eq!(of_class(false), ["club.kt Club.kickOff:2 Injection"]);
}

const INTERFACE: &str = r#""kind":"interface""#;
const IMPLEMENTS: &str = r#""implements":["Club"]"#;

/// The interface `Club` and classes that implement it, each in its own file with what that file has beside.
fn clubs<'a>(implementations: &[(&'a str, &str, &str)]) -> League<'a> {
    let mut league = League::of([kicks_off(""), ("club.kt", one_class(with_kick_off("Club", 1, INTERFACE)))]);
    let file = |(path, name, more): &(&'a str, &str, &str)| (*path, fields(&[&one_class(with_kick_off(name, 1, IMPLEMENTS)), more]));
    league.files.extend(implementations.iter().map(file));
    league
}

const DECLARED: &str = "club.kt Club.kickOff:2 Injection";

#[test]
fn the_one_implementation_runs_and_the_interface_is_named_beside_it() {
    let one = clubs(&[("city.kt", "CityClub", "")]);
    assert_eq!(one.on_type("Club", Some("club.kt")), ["city.kt CityClub.kickOff:2 InterfaceRedirect", DECLARED]);
    let decorator = one.on_point("Club", Some("club.kt"), |cx, point| point.consumer = cx.name("CityClub"));
    assert_eq!(decorator, [DECLARED], "a decorator holds another one of its own interface");
    let two = clubs(&[("city.kt", "CityClub", ""), ("town.kt", "TownClub", "")]);
    assert_eq!(two.on_type("Club", Some("club.kt")), [DECLARED]);
}

#[test]
fn an_interface_below_with_its_own_implementation_leaves_the_choice_open() {
    let mut league = clubs(&[("city.kt", "CityClub", "")]);
    league.files.push(("cup.kt", one_class(without_members("CupClub", 1, r#""kind":"interface","extends":"Club""#))));
    assert_eq!(league.on_type("Club", Some("club.kt")).len(), 2, "nothing implements the interface below");
    league.files.push(("town.kt", one_class(with_kick_off("TownClub", 1, r#""implements":["CupClub"]"#))));
    assert_eq!(league.on_type("Club", Some("club.kt")), [DECLARED]);
}

#[test]
fn an_abstract_implementation_runs_the_one_class_below_it_that_has_the_member() {
    let base = one_class(without_members("BaseClub", 1, IMPLEMENTS));
    let below = |name| one_class(with_kick_off(name, 1, r#""extends":"BaseClub""#));
    let mut league = clubs(&[]);
    league.files.extend([("base.kt", base), ("city.kt", below("CityClub"))]);
    assert_eq!(league.on_type("Club", Some("club.kt")), ["city.kt CityClub.kickOff:2 InterfaceRedirect", DECLARED]);
    league.files.push(("town.kt", below("TownClub")));
    assert_eq!(league.on_type("Club", Some("club.kt")), [DECLARED], "two classes below have it");
}

#[test]
fn a_value_of_an_abstract_class_is_of_the_one_class_below_it_that_can_be_built() {
    let base = |more: &str| one_class(with_kick_off("Club", 1, &fields(&[r#""abstract":true"#, more])));
    let below = |name: &str, base: &str, more: &str| one_class(with_kick_off(name, 1, &fields(&[&format!(r#""extends":"{base}""#), more])));
    let of = |base: &String, more: &[(&'static str, String)]| {
        let league = League::of([kicks_off(""), ("club.kt", base.clone())]);
        League { files: [league.files, more.to_vec()].concat(), ..league }
    };
    let asks = |league: &League| league.on_type("Club", Some("club.kt"));
    let city = ("city.kt", below("CityClub", "Club", ""));
    let runs = ["city.kt CityClub.kickOff:2 InterfaceRedirect", DECLARED];
    let one = of(&base(""), std::slice::from_ref(&city));
    assert_eq!(asks(&one), runs);
    assert_eq!(one.on_point("Club", Some("club.kt"), |cx, point| point.consumer = cx.name("CityClub")), [DECLARED], "it holds another club");
    assert_eq!(asks(&of(&base(""), &[city.clone(), ("town.kt", below("TownClub", "Club", ""))])), [DECLARED]);
    let deep = [("town.kt", below("TownClub", "Club", r#""abstract":true"#)), ("east.kt", below("EastClub", "TownClub", ""))];
    assert_eq!(asks(&of(&base(""), &deep)), ["east.kt EastClub.kickOff:2 InterfaceRedirect", DECLARED], "one step further down");
    assert_eq!(asks(&of(&base(""), &[("club.test.kt", below("FakeClub", "Club", "")), city.clone()])), runs, "a double of a test");
    assert_eq!(asks(&of(&base(""), &[("city.kt", one_class(without_members("CityClub", 1, r#""extends":"Club""#)))])), [DECLARED], "what it inherits");
    let plain = one_class(with_kick_off("Club", 1, ""));
    assert_eq!(asks(&of(&plain, &[city])), [DECLARED], "a club may be just a club");
}

fn binding(implementation: &str, more: &str) -> String {
    let (service, line) = (r#""service":"Club""#, r#""line":1,"via":"module""#);
    crate::tests::object(&[service, &format!(r#""implementation":"{implementation}""#), line, more])
}

/// Where the call goes with these registrations, the file of a class by its name.
fn bound(bindings: &[String], change: impl FnOnce(Cx, &mut Point)) -> Vec<String> {
    let registrations = list("diBindings", bindings);
    clubs(&[("city.kt", "CityClub", &registrations), ("town.kt", "TownClub", "")]).on_point("Club", Some("club.kt"), change)
}

const CITY: [&str; 2] = ["city.kt CityClub.kickOff:2 DiBinding", DECLARED];
const TOWN: [&str; 2] = ["town.kt TownClub.kickOff:2 DiBinding", DECLARED];

#[test]
fn a_registration_decides_where_all_of_them_agree() {
    let (city, town) = (binding("CityClub", ""), |more| binding("TownClub", more));
    let plain = |bindings: &[String]| bound(bindings, |_, _| ());
    assert_eq!(plain(from_ref(&city)), CITY);
    assert_eq!(bound(from_ref(&city), |_, point| point.container = Some(false)), [DECLARED]);
    assert_eq!(plain(&[city.clone(), town("")]), [DECLARED]);
    assert_eq!(plain(&[city.clone(), town(r#""ifAbsent":true"#)]), CITY, "a default yields");
    assert_eq!(plain(&[city.clone(), town(r#""conditional":{"profiles":["cup"]}"#)]), CITY, "one under a condition yields");
    assert_eq!(plain(&[city.clone(), town(r#""primary":true"#)]), TOWN);
    assert_eq!(plain(&[city, town(r#""keyedOnly":true"#)]), CITY, "one that only its key finds is not asked for by its type");
}

#[test]
fn a_registration_is_told_by_its_key_its_consumer_or_the_name_of_the_member() {
    let bindings = [binding("CityClub", ""), binding("TownClub", r#""qualifier":"town","matchesMemberName":true"#)];
    assert_eq!(bound(&bindings, |cx, point| point.qualifier = Some(cx.name("town"))), TOWN);
    assert_eq!(bound(&bindings, |cx, point| point.member = cx.name("town")), TOWN);
    let bindings = [binding("CityClub", ""), binding("TownClub", r#""consumer":"Match""#)];
    assert_eq!(bound(&bindings, |_, _| ()), TOWN);
    assert_eq!(bound(&bindings, |cx, point| point.consumer = cx.name("Training")), CITY);
}

#[test]
fn a_container_gives_no_class_itself_and_follows_an_alias() {
    let from = |bindings: &[String]| {
        let (path, holds) = kicks_off("");
        let holds = fields(&[&holds, &list("diBindings", bindings)]);
        let mut league = clubs(&[("city.kt", "CityClub", ""), ("town.kt", "TownClub", "")]);
        league.files[0] = (path, holds);
        league.on_type("Club", Some("club.kt"))
    };
    assert_eq!(from(&[binding("Match", "")]), [DECLARED]);
    let alias = r#"{"service":"HomeClub","implementation":"TownClub","line":2,"via":"module"}"#.to_string();
    assert_eq!(from(&[binding("HomeClub", ""), alias]), TOWN);
}

/// Where a call goes on the interface `Club` or on `Club<T>` below it, with each of these classes registered for `Club`.
fn of_twins(asked: &str, implementations: &[(&'static str, &str, &str)]) -> Vec<String> {
    let generic = with_kick_off("Club", 21, &fields(&[INTERFACE, r#""typeParameters":["T"],"extends":"Club""#]));
    let clubs = classes(&[with_kick_off("Club", 1, INTERFACE), generic]);
    let bindings = list("diBindings", &implementations.iter().map(|(_, name, _)| binding(name, "")).collect::<Vec<_>>());
    let mut files = vec![kicks_off(""), ("club.kt", fields(&[&clubs, &bindings]))];
    files.extend(implementations.iter().map(|(path, name, more)| (*path, one_class(with_kick_off(name, 1, more)))));
    League { files, stated: r#""typeParameterCountNamesClass":true"#, ..League::of([]) }
        .on_point(asked, Some("club.kt"), |_, point| point.consumer = Text::EMPTY)
}

#[test]
fn a_twin_takes_the_registration_of_what_implements_it() {
    let (city, cup) = (("city.kt", "CityClub", IMPLEMENTS), ("cup.kt", "CupClub", r#""implements":["Club<Kit>"]"#));
    let runs = |hits: Vec<String>| hits.first().cloned().unwrap_or_default();
    let [runs_city, runs_cup] = ["city.kt CityClub.kickOff:2 DiBinding", "cup.kt CupClub.kickOff:2 DiBinding"];
    assert_eq!(runs(of_twins("Club@L21", &[city, cup])), runs_cup);
    assert_eq!(runs(of_twins("Club@L1", &[city, cup])), runs_city, "what is one of itself goes first");
    assert_eq!(runs(of_twins("Club@L1", &[cup])), runs_cup, "a `Club<Kit>` is a `Club` too");
    assert_ne!(runs(of_twins("Club@L21", &[city])), runs_city, "a `Club` is no `Club<Kit>`");
    let (east, west) = (("east.kt", "East", r#""extends":"West""#), ("west.kt", "West", r#""extends":"East""#));
    assert!(!runs(of_twins("Club@L21", &[east, west])).contains("DiBinding"), "a ring of bases");
}

#[test]
fn a_registered_function_gives_what_it_is_declared_to_return() {
    let builds = |returned: &str, project: &str| {
        let build = function("newClub", [1, 2], &format!(r#""returnType":"{returned}""#));
        fields(&[&list("functions", &[build]), &format!(r#""projectId":"{project}""#)])
    };
    let of = |more: &[(&'static str, String)]| {
        let (path, holds) = kicks_off("");
        let caller = (path, fields(&[&holds, &list("diBindings", &[binding("newClub", "")]), r#""projectId":"cup""#]));
        let clubs = clubs(&[("city.kt", "CityClub", r#""projectId":"cup""#), ("town.kt", "TownClub", r#""projectId":"cup""#)]);
        League { files: [vec![caller], clubs.files[1..].to_vec(), more.to_vec()].concat(), ..clubs }.on_type("Club", Some("club.kt"))
    };
    assert_eq!(of(&[("new.kt", builds("*CityClub", "cup"))]), CITY);
    assert_eq!(of(&[("new.kt", builds("CityClub", "cup")), ("old.kt", builds("CityClub", "cup"))]), [DECLARED], "one function alone");
    assert_eq!(of(&[("new.kt", builds("CityClub", "cup")), ("cup/new.kt", builds("TownClub", "cup"))]), CITY, "the one of the folder");
    assert_eq!(of(&[("cup/new.kt", builds("CityClub", "cup")), ("old/new.kt", builds("TownClub", "old"))]), CITY, "the one of the sub-project");
    assert_eq!(of(&[("cup/new.kt", builds("CityClub", "old"))]), [DECLARED]);
    assert_eq!([of(&[("new.kt", builds("Club", "cup"))]), of(&[("new.kt", builds("Stadium", "cup"))]), of(&[])], [[DECLARED]; 3], "no class to build");
}

#[test]
fn what_a_container_binds_to_a_type_outside_is_known_by_its_name() {
    let registrations = list("diBindings", &[binding("CityClub", "")]);
    let league = League::of([kicks_off(""), ("city.kt", fields(&[&one_class(with_kick_off("CityClub", 1, "")), &registrations]))]);
    assert_eq!(league.on_type("Club", None), ["city.kt CityClub.kickOff:2 DiBinding"]);
    assert_eq!(league.on_type("Stadium", None), NOTHING);
}

/// A function `kickOff` for a receiver of this type.
fn extension(receiver: &str, line: u32) -> String {
    function("kickOff", [line, line], &takes("club", receiver, IS_RECEIVER))
}

#[test]
fn an_extension_answers_for_the_type_and_for_what_it_is() {
    let cup = one_class(without_members("CupClub", 1, r#""extends":"Club""#));
    let club = one_class(without_members("Club", 1, ""));
    let mut league = League::of([kicks_off(""), ("club.kt", club), ("cup.kt", cup), ("more.kt", list("functions", &[extension("Club", 4)]))]);
    let answer = ["more.kt kickOff:4 Injection"];
    assert_eq!(league.on_type("Club", Some("club.kt")), answer);
    assert_eq!(league.on_type("CupClub", Some("cup.kt")), answer);
    assert_eq!(league.on_type("Club", None), answer);
    assert_eq!(league.on_type("Stadium", None), NOTHING);
    league.files.push(("other.kt", list("functions", &[extension("Club", 7)])));
    assert_eq!(league.on_type("Club", Some("club.kt")), NOTHING, "two of them decide nothing");
}

#[test]
fn an_extension_is_in_scope_where_it_is_imported_or_in_no_package() {
    let more = |package: &str| fields(&[&list("functions", &[extension("Club", 4)]), package]);
    let asked = |imports: &[&str], package: &str| {
        let (caller, holds) = kicks_off("");
        let files = [(caller, fields(&[&holds, &importing(imports)])), ("more.kt", more(package))];
        League { hooks: &PATH_HOOKS, stated: r#""has":{"importedFile":true},"extensionsNeedImport":true"#, ..League::of(files) }
            .ask(|cx| cx.extension_method_for(cx.file_of(CALLER), cx.name("Club"), None, cx.name("kickOff"), false).map(|hit| hit.map(|hit| hit.line)))
    };
    assert_eq!(asked(&["more.kt"], r#""packageName":"league""#), Ok(Some(4)));
    assert_eq!(asked(&[], ""), Ok(Some(4)));
    assert_eq!(asked(&[], r#""packageName":"league""#), Ok(None), "no class holds it");
}

#[test]
fn the_class_around_an_extension_is_named_by_its_whole_path() {
    let widen = function("kickOff", [4, 4], &takes("club", "Club", IS_RECEIVER));
    let holders = classes(&[class("Inner", [3, 5], &[widen], ""), class("Outer", [1, 9], &[], ""), class("Beside", [1, 2], &[], "")]);
    let holders = fields(&[&holders, r#""packageName":"League.Cup""#]);
    let asked = |import: &str, beside: &str| {
        let (caller, holds) = kicks_off("");
        let own = fields(&[&holds, &list("imports", &[import.to_owned()]), r#""projectId":"cup""#]);
        let rest = fields(&[&list("imports", &[beside.to_owned()]), r#""projectId":"cup""#]);
        League { stated: r#""extensionsNeedImport":true"#, ..League::of([(caller, own), ("more.kt", holders.clone()), ("rest.kt", rest)]) }
            .ask(|cx| cx.extension_method_for(cx.file_of(CALLER), cx.name("Club"), None, cx.name("kickOff"), false).map(|hit| hit.map(|hit| hit.line)))
    };
    let of_type = |module: &str| import("somewhere", &format!(r#""inScope":{{"module":"{module}"}}"#));
    let nothing = import("somewhere", "");
    for module in ["League.Cup.Outer.Inner", "global::League.Cup . Outer.Inner"] {
        assert_eq!(asked(&of_type(module), &nothing), Ok(Some(4)), "{module}");
    }
    for module in ["League.Cup.Inner", "League.Cup.Outer", "League.Cup.Beside.Outer.Inner"] {
        assert_eq!(asked(&of_type(module), &nothing), Ok(None), "{module}");
    }
    assert_eq!(asked(&nothing, &import("League.Cup.Outer.Inner", r#""projectWide":true"#)), Ok(Some(4)), "for the whole sub-project");
    assert_eq!(asked(&nothing, &import("League.Cup.Outer.Inner", "")), Ok(None));
}

#[test]
fn a_method_comes_from_the_nearest_interface_that_declares_it() {
    let club = one_class(without_members("CityClub", 1, r#""implements":["Club","Player"]"#));
    let refines = one_class(without_members("Club", 1, r#""kind":"interface","extends":"Side""#));
    let side = one_class(with_kick_off("Side", 1, INTERFACE));
    let league = |player: String| {
        let files = [kicks_off(""), ("city.kt", club.clone()), ("club.kt", refines.clone()), ("side.kt", side.clone()), ("player.kt", player)];
        League::of(files).on_type("CityClub", Some("city.kt"))
    };
    let player = |has: String| one_class(has);
    assert_eq!(league(player(without_members("Player", 1, INTERFACE))), ["side.kt Side.kickOff:2 Injection on CityClub"]);
    assert_eq!(league(player(with_kick_off("Player", 1, INTERFACE))), ["player.kt Player.kickOff:2 Injection on CityClub"]);
    assert_eq!(league(player(with_kick_off("Player", 1, ""))), ["side.kt Side.kickOff:2 Injection on CityClub"], "a class is no interface");
}

#[test]
fn a_property_of_the_type_is_what_a_read_of_the_name_means() {
    let property = r#""properties":[{"name":"kickOff"}]"#;
    let asked = |own: &str| {
        let city = one_class(without_members("CityClub", 1, &fields(&[r#""implements":["Club"]"#, own])));
        League::of([kicks_off(""), ("city.kt", city), ("club.kt", one_class(with_kick_off("Club", 1, &fields(&[INTERFACE, property]))))])
            .on_type("CityClub", Some("city.kt"))
    };
    assert_eq!(asked(property), NOTHING);
    assert_eq!(asked(""), ["club.kt Club.kickOff:2 Injection on CityClub"]);
}

#[test]
fn the_type_of_a_local_goes_before_that_of_a_parameter_and_a_field() {
    let clubs = classes(&[with_kick_off("Club", 1, ""), with_kick_off("Car", 21, ""), with_kick_off("Player", 41, "")]);
    let (local, param) = (list("localTypes", &[named("club", "Club", "")]), takes("club", "Car", ""));
    let field = list("properties", &[named("club", "Player", "")]);
    let asked = |method: &str, in_class: &str| League::of([caller(["club.kickOff", "", method, in_class, ""]), ("club.kt", clubs.clone())]).declared();
    assert_eq!(asked(&fields(&[&local, &param]), &field), ["club.kt Club.kickOff:2 Injection"]);
    assert_eq!(asked(&param, &field), ["club.kt Car.kickOff:22 Injection"]);
    assert_eq!(asked("", &field), ["club.kt Player.kickOff:42 Injection"]);
    assert_eq!(asked("", ""), NOTHING);
}

#[test]
fn a_name_that_is_bound_anew_has_not_the_type_of_the_function() {
    let club = one_class(with_kick_off("Club", 1, ""));
    let asked = |has: &str, method: &str| League::of([caller(["club.kickOff", has, method, "", ""]), ("club.kt", club.clone())]).declared();
    let param = takes("club", "Club", "");
    assert_eq!(asked("", &param), ["club.kt Club.kickOff:2 Injection"]);
    assert_eq!(asked(r#""receiverUntyped":true"#, &param), NOTHING);
    assert_eq!(asked(r#""boundLocally":true"#, &param), NOTHING, "a block hides the parameter");
    let local = list("localTypes", &[named("club", "Club", "")]);
    assert_eq!(asked(r#""boundLocally":true"#, &fields(&[&param, &local])).len(), 1, "the block states the type itself");
    assert_eq!(asked(r#""boundLocally":true"#, &local).len(), 1, "no parameter is hidden");
}

#[test]
fn a_type_that_the_call_states_goes_before_that_of_the_name() {
    let clubs = classes(&[with_kick_off("Club", 1, ""), with_kick_off("Car", 21, ""), without_members("Player", 41, "")]);
    let asked = |stated: &str| {
        let has = format!(r#""receiverType":"{stated}""#);
        League::of([caller(["club.kickOff", &has, &takes("club", "Club", ""), "", ""]), ("club.kt", clubs.clone())]).declared()
    };
    assert_eq!(asked("Car"), ["club.kt Car.kickOff:22 Injection"]);
    assert_eq!(asked("Player"), NOTHING);
    assert_eq!(asked("Player|Car"), ["club.kt Car.kickOff:22 Injection"], "one of several has it");
    assert_eq!(asked("Club|Car"), NOTHING, "two of them have it");
    assert_eq!(asked("Stadium|Car"), NOTHING, "one of them is no class of the project");
}

#[test]
fn branches_give_one_link_for_each_class_of_a_choice() {
    let of = |written: &str, method: &str| {
        let clubs = classes(&[with_kick_off("Club", 1, ""), with_kick_off("Car", 21, ""), without_members("Player", 41, "")]);
        let makers = ["Club", "Car"].map(|name| function(&format!("make{name}"), [60, 61], &format!(r#""returnType":"{name}""#)));
        let has = if method.is_empty() { takes("club", written, "") } else { method.to_owned() };
        League::of([caller(["club.kickOff", "", &has, "", &list("functions", &makers)]), ("club.kt", clubs)]).states(r#""candidateTypeUnions":true"#).declared()
    };
    let both = ["club.kt Club.kickOff:2 Injection", "club.kt Car.kickOff:22 Injection"];
    assert_eq!(of("Club | Car", ""), both);
    assert_eq!(of("Club | Player", ""), both[..1], "one that has not the member is passed over");
    let made = |more: &str| {
        let local = |name: &str| named("club", "", &fields(&[&format!(r#""from":"make{name}()""#), more]));
        of("", &list("localTypes", &[local("Club"), local("Car")]))
    };
    assert_eq!(made(r#""choice":1"#), both);
    assert_eq!(made(""), NOTHING, "two declarations are no choice");
}

#[test]
fn a_mark_on_the_receiver_is_not_the_members() {
    let asked = |stated, leaf: &str| {
        League::of([kicks_off("")]).states(stated).ask(|cx| {
            let member = cx.member_called(cx.run.language_of(cx.file_of(CALLER)), cx.name(leaf));
            cx.run.texts.get(member).to_owned()
        })
    };
    assert_eq!([asked("", " kickOff!"), asked("", "kickOff?")], ["kickOff"; 2]);
    assert_eq!(asked(r#""marksEndNames":true"#, " kickOff!"), "kickOff!");
}
