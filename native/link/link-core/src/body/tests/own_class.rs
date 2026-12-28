use super::*;
use crate::body::own_class::is_super;
use crate::tests::{functions, import, imports, BY_PATH, PATH_HOOKS};
use link_api::{CallHooks, Hooks};

const PATHS: Hooks = Hooks {
    calls: &CallHooks { super_start_class: Some(|head| head.strip_prefix("super(")?.split_once(',').map(|(class, _)| class)), ..CallHooks::NONE },
    ..Hooks::NONE
};
const START: &str = r#""hasLoaded":{},"calls":{"has":{"superStartClass":true}}"#;
const NESTS: &str = r#""nestedClassesAreMembers":{}"#;

/// What the step says of the one call on the line in the first file: the target with its line and the class that the link
/// says it is called on, `none` for no link, `on` where the next rule is asked.
fn step(given: Given, caller: &str, line: u32) -> Res<String> {
    with_run(given, |cx| step_in(cx, caller, line))
}

fn step_in(cx: Cx, caller: &str, line: u32) -> Res<String> {
    let site = cx.site(cx.run.path(cx.run.files()[0].file_path), caller, line);
    let ControlFlow::Continue(asked) = cx.asked(site)? else { panic!("the form of the name says it") };
    let owner_class = if asked.is_qualified || asked.bare_is_function { None } else { cx.caller_class(site) };
    let nothing = Found {
        file: site.file,
        def: None,
        strategy: SymbolLinkStrategy::Direct,
        exported: None,
        renamed_there: false,
        owner_class,
        other_refused: false,
        bound_name: None,
        bound_default: false,
        lacked: None,
    };
    let text = |text: Text| cx.run.texts.get(text).to_string();
    Ok(match cx.along_the_own_class(site, &asked, nothing)? {
        ControlFlow::Continue(_) => "on".to_string(),
        ControlFlow::Break(None) => "none".to_string(),
        ControlFlow::Break(Some(link)) => {
            let on = link.via_type.map(|class| format!(" on {}", text(class))).unwrap_or_default();
            format!("{}:{}{on}", text(link.target_symbol), link.target_line)
        }
    })
}

/// A class `Club` on the lines 1 to 9 whose `run` calls the name on line 3.
fn club(name: &str, more: &str) -> String {
    class("Club", [1, 9], &[function("run", [2, 4], &calls(name, 3, ""))], more)
}

fn one_file(stated: &str, holds: &[String]) -> String {
    step(Given { stated, files: &[(CLUB, &list("classes", holds))], ..Given::default() }, "Club.run", 3).unwrap()
}

fn holds(name: &str, lines: [u32; 2], methods: &[&str], more: &str) -> String {
    class(name, lines, &methods.iter().map(|method| function(method, [lines[0] + 1; 2], "")).collect::<Vec<_>>(), more)
}

#[test]
fn a_member_of_the_nearest_base_is_inherited() {
    let team = holds("Team", [20, 29], &["park"], r#""extends":"Side""#);
    let side = holds("Side", [30, 39], &["warm"], "");
    let of = |name: &str| one_file("", &[club(name, r#""extends":"Team""#), team.clone(), side.clone()]);
    assert_eq!([of("park"), of("this.park"), of("self.warm")], ["Team.park:21 on Club", "Team.park:21 on Club", "Side.warm:31 on Club"]);
    assert_eq!([of("super.park"), of("super().warm")], ["Team.park:21", "Side.warm:31"], "it is called on the base");
    assert_eq!([of("this.engine.park"), of("rival.park"), of("cool")], ["on", "on", "on"], "no member of the class is meant");
    assert_eq!(one_file("", &[club("park", r#""extends":"Rim""#), team, side]), "on", "a class of the file that is no base");
}

#[test]
fn what_the_language_has_no_bare_members_for_is_a_function() {
    let team = holds("Team", [20, 29], &["park"], "");
    let of = |name: &str| one_file(r#""explicitSelfMembers":true"#, &[club(name, r#""extends":"Team""#), team.clone()]);
    assert_eq!([of("park"), of("self.park")], ["on", "Team.park:21 on Club"]);
}

#[test]
fn a_member_of_another_class_beside_the_base_is_no_inherited_one() {
    // The bare name of the file is the member of the class that stands there last.
    let team = holds("Team", [20, 29], &["park"], "");
    let rival = holds("Rival", [30, 39], &["park", "cool"], "");
    let of = |name: &str| one_file("", &[club(name, r#""extends":"Team""#), team.clone(), rival.clone()]);
    assert_eq!([of("park"), of("cool")], ["Team.park:21 on Club", "on"]);
    let side = |more: &str| one_file("", &[club("cool", &format!(r#""extends":"Team"{more}"#)), team.clone(), rival.clone()]);
    assert_eq!(side(r#","implements":["league.Rival<Cup>"]"#), "Rival.cool:31 on Club", "a supertype that a class of the chain writes");
}

#[test]
fn super_outside_every_class_states_no_base() {
    let team = holds("Team", [20, 29], &["park"], "");
    let rival = holds("Rival", [30, 39], &[], r#""extends":"Team""#);
    let of = |name: &str| {
        let play = function("play", [1, 9], &calls(name, 3, ""));
        let file = holding(&[&play], &[&team, &rival], "");
        step(Given { files: &[(CLUB, &file)], ..Given::default() }, "play", 3).unwrap()
    };
    assert_eq!(of("super.park"), "on");
    assert_eq!([of("base.park"), of("this.park")], ["Team.park:21", "Team.park:21"], "another word may be a variable: any class of the file");
    assert_eq!(of("park"), "on", "a bare name is a member in a class alone");
}

#[test]
fn super_with_a_class_starts_above_that_class() {
    let team = holds("Team", [20, 29], &["park"], r#""extends":"Side""#);
    let side = holds("Side", [30, 39], &["park"], "");
    let of = |name: &str| {
        let file = list("classes", &[club(name, r#""extends":"Team""#), team.clone(), side.clone()]);
        let other = list("classes", &[holds("Cup", [1, 9], &[], r#""extends":"Trophy""#), holds("Trophy", [10, 19], &["park"], "")]);
        let given = Given { language: "python", hooks: &PATHS, loaded: START, files: &[("club.py", &file), ("cup.py", &other)], ..Given::default() };
        step(given, "Club.run", 3)
    };
    assert_eq!(of("super(Club, self).park").unwrap(), "Team.park:21");
    assert_eq!(of("super(Team, self).park").unwrap(), "Side.park:31");
    assert_eq!(of("super(Cup, self).park").unwrap(), "Trophy.park:11", "the one class of the name");
    assert_eq!(of("super(Rim, self).park").unwrap(), "none", "nothing declares it, and the base of the caller is not meant");
}

#[test]
fn super_builds_the_class_that_a_base_nests() {
    let team = holds("Team", [20, 29], &[], "");
    let kit = |more: &str| class("Kit", [22, 25], &[function("__init__", [23, 24], "")], more);
    let own = class("Kit", [5, 8], &[], "");
    let of = |name: &str| one_file(NESTS, &[club(name, r#""extends":"Team""#), team.clone(), kit(""), own.clone()]);
    assert_eq!(of("super().Kit"), "Kit:22", "never the one that the class itself nests");
}

#[test]
fn a_class_that_stands_beside_the_base_is_no_member() {
    let team = holds("Team", [20, 29], &["park"], "");
    let boot = holds("Boot", [30, 39], &[], "");
    let of = |stated: &str| one_file(stated, &[club("self.Boot", r#""extends":"Team""#), team.clone(), boot.clone()]);
    assert_eq!(of(""), "Boot:30 on Club");
    let nested = [club("self.Boot", r#""extends":"Team""#), team.clone(), boot.clone(), holds("Shoe", [40, 49], &[], ""), holds("Boot", [42, 44], &[], "")];
    assert_eq!(one_file(NESTS, &nested), "on", "a nested class is a member of its owner alone");
}

#[test]
fn a_part_whose_base_another_part_states_has_no_class_as_a_member() {
    let extension = club("Boot", r#""extension":true,"extends":"Team""#);
    let rest = [holds("Team", [20, 29], &["park"], ""), holds("Boot", [30, 39], &[], "")];
    assert_eq!(one_file("", &[&[extension][..], &rest].concat()), "on");
    assert_eq!(one_file("", &[&[club("Boot", r#""extends":"Team""#)][..], &rest].concat()), "Boot:30 on Club");
}

#[test]
fn of_two_classes_of_a_name_the_one_around_the_call_is_walked() {
    let team = holds("Team", [20, 24], &["park"], "");
    let side = holds("Side", [25, 29], &["park"], "");
    let method = |line: u32| function("run", [line, line + 1], &calls("this.park", line + 1, ""));
    let first = class("Club", [31, 39], &[method(32)], r#""extends":"Team""#);
    let second = class("Club", [51, 59], &[method(52)], r#""extends":"Side""#);
    let file = holding(&[&function("home", [30, 40], ""), &function("away", [50, 60], "")], &[&team, &side, &first, &second], "");
    let of = |line: u32| step(Given { files: &[(CLUB, &file)], ..Given::default() }, "Club.run", line).unwrap();
    assert_eq!([of(33), of(53)], ["Team.park:21 on Club", "Side.park:26 on Club"]);
}

#[test]
fn a_module_that_the_class_takes_in_gives_its_method() {
    let gym = holds("Gym", [20, 29], &["warm"], "");
    let of = |stated: &str, name: &str| one_file(stated, &[club(name, r#""implements":["Gym"]"#), gym.clone()]);
    assert_eq!([of("", "warm"), of("", "this.warm")], ["Gym.warm:21 on Club", "Gym.warm:21 on Club"]);
    assert_eq!(of(r#""explicitSelfMembers":true"#, "warm"), "on");
}

#[test]
fn super_is_told_by_its_word_with_or_without_arguments() {
    let told = |head: &&str| is_super(head);
    assert!(["super", "super()", "super(Club, self)", "parent", "base", "MyBase"].iter().all(told));
    assert!(!["", "superb", "super(Club", "super(\n)", "super()()x", "(super)", "Super"].iter().any(told));
}

#[test]
fn a_property_that_a_base_reads_runs_the_accessor_of_the_class() {
    let own = |methods: &[&str]| {
        let mut rows = vec![function("run", [2, 4], &calls("this.count", 3, ""))];
        rows.extend(methods.iter().map(|name| function(name, [6, 7], "")));
        class("Club", [1, 9], &rows, r#""extends":"Team""#)
    };
    let team = holds("Team", [20, 29], &["getCount"], "");
    let of = |methods: &[&str]| {
        // The base has the property under the name of its accessor.
        let reads = |run: &link_api::Run, tables: &mut crate::Tables| {
            let [property, accessor] = ["Team.count", "Team.getCount"].map(|name| run.texts.keep(name));
            tables.symbols.declare(run.files()[0].file_path, property, SymbolDef::new(accessor, 21, 0));
        };
        let file = list("classes", &[own(methods), team.clone()]);
        with_tables(Given { files: &[(CLUB, &file)], ..Given::default() }, reads, |cx| step_in(cx, "Club.run", 3)).unwrap()
    };
    assert_eq!([of(&["getCount"]), of(&[])], ["Club.getCount:6 on Club", "Team.getCount:21 on Club"]);
}

#[test]
fn a_member_that_an_import_brings_comes_behind_those_of_the_class() {
    let rules = holds("Rules", [1, 9], &["tally"], "");
    let within = |module: &str| imports(&[import(module, &format!(r#""inScope":{{"module":"{module}"}}"#))]);
    let of = |name: &str, base: &[String], module: &str, holds: &str| {
        let file = fields(&[&list("classes", &[&[club(name, r#""extends":"Team""#)], base].concat()), &within(module)]);
        let files = [("club.cs", file.as_str()), ("rules.cs", holds)];
        step(Given { language: "csharp", ..Given::of(&PATH_HOOKS, BY_PATH, &files) }, "Club.run", 3).unwrap()
    };
    let (members, free) = (list("classes", &[rules]), functions(&[function("tally", [2, 3], "")]));
    assert_eq!(of("tally", &[], "Rules", &members), "Rules.tally:2");
    assert_eq!(of("tally", &[holds("Team", [20, 29], &["tally"], "")], "Rules", &members), "Team.tally:21 on Club");
    assert_eq!(of("this.tally", &[], "Rules", &members), "on", "the import gives the bare name alone");
    assert_eq!(of("tally", &[], "rules.cs", &free), "on", "a whole module in scope is for the steps behind");
}

#[test]
fn what_takes_a_module_in_is_asked_last() {
    let of = |stated: &str, name: &str| {
        let takes = r#""implements":["Club"],"mixins":[{"name":"Club","kind":"include"}]"#;
        let file = list("classes", &[club(name, ""), holds("Team", [20, 29], &["tally"], takes)]);
        step(Given { stated, files: &[(CLUB, &file)], ..Given::default() }, "Club.run", 3).unwrap()
    };
    let calls = r#""mixinsCallIncluders":true"#;
    assert_eq!([of("", "tally"), of(calls, "this.engine.tally")], ["on", "on"]);
    assert_eq!([of(calls, "tally"), of(calls, "self.tally")], ["Team.tally:21", "Team.tally:21"]);
}
