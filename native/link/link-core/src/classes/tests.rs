use super::*;
use crate::tests::{calls, class, definition, function, import, imports, list, renaming, with_run, with_tables, Given};
use crate::TwinSide;
use js_regex::js_regex;
use link_api::Run;

const NO_RULE: &str = "";
const FILE: &str = "club.go";

fn holding(functions: &[String], classes: &[String]) -> String {
    [list("functions", functions), list("classes", classes)].join(",")
}

fn with_stated<T>(stated: &str, functions: &[String], classes: &[String], test: impl FnOnce(Cx, FileId) -> T) -> T {
    with_run(Given { files: &[(FILE, &holding(functions, classes))], stated, ..Given::default() }, |cx| test(cx, cx.file_of(FILE)))
}

fn with_file<T>(functions: &[String], classes: &[String], test: impl FnOnce(Cx, FileId) -> T) -> T {
    with_stated(NO_RULE, functions, classes, test)
}

/// The line of the definition of a name.
fn line_of(def: Res<Option<&SymbolDef>>) -> Res<Option<u32>> {
    Ok(def?.map(|def| def.line))
}

/// The class the caller of the one call on line 5 stands in.
fn caller_of(functions: &[String], classes: &[String], caller: &str) -> Res<Option<String>> {
    with_file(functions, classes, |cx, _| Ok(cx.caller_class(cx.site(FILE, caller, 5))?.map(|class| cx.run.texts.get(class).to_string())))
}

#[test]
fn a_file_defines_a_name_as_it_is_written() {
    let functions = [function("play", [3, 4], "")];
    let miss = |stated: &str| {
        with_stated(stated, &functions, &[], |cx, file| {
            assert_eq!(line_of(cx.symbol_in(file, cx.name("play"))), Ok(Some(3)));
            line_of(cx.symbol_in(file, cx.name("Play")))
        })
    };
    assert_eq!(miss(NO_RULE), Ok(None));
    assert_eq!(miss(r#""caseInsensitiveCallables":true"#), Ok(Some(3)));
    assert_eq!(miss(r#""caseInsensitiveNames":true"#), Ok(Some(3)));
}

#[test]
fn a_name_by_the_key_of_a_twin_is_the_member_of_that_one() {
    let table = |line: u32| class("Table", [line, line + 1], &[function("row", [line + 1, line + 1], "")], "");
    with_file(&[], &[table(2), table(12)], |cx, file| {
        let of = |name: &str| line_of(cx.symbol_in(file, cx.name(name)));
        assert_eq!(of("Table@L12.row"), Ok(Some(13)));
        assert_eq!([of("Table@L14.row"), of("Table.row")], [Ok(None), Ok(Some(13))]);
    });
}

#[test]
fn a_factory_hands_back_the_one_function_it_holds() {
    let asked = |functions: &[String]| with_file(functions, &[], |cx, file| line_of(cx.factory_member_def(file, cx.name("useMatch"), cx.name("kickoff"))));
    let factory = |more: &str| function("useMatch", [1, 9], more);
    let inner = |name: &str, line: u32| function(name, [line, line], "");
    assert_eq!(asked(&[factory(""), inner("kickoff", 2)]), Ok(Some(2)));
    assert_eq!(asked(&[factory(""), inner("start", 2)]), Ok(None));
    assert_eq!(asked(&[factory(""), inner("kickoff", 2), inner("kickoff", 3)]), Ok(None), "two of the name");
    let under =
        |field: &str| format!(r#""{field}":[{{"key":"kickoff","kind":"inline","local":"stop"}},{{"key":"kickoff","kind":"function","local":"start"}}]"#);
    assert_eq!(asked(&[factory(&under("returnedMembers")), inner("start", 2)]), Ok(Some(2)));
    assert_eq!(asked(&[factory(&under("returnedListed")), inner("start", 2)]), Ok(Some(2)));
    assert_eq!(asked(&[factory(&under("returnedMembers")), inner("kickoff", 2)]), Ok(None), "the key names another");
    assert_eq!(asked(&[factory(""), inner("kickoff", 2), function("useMatch", [20, 21], "")]), Ok(None), "two factories");
    assert_eq!(asked(&[factory(""), function("run", [2, 5], ""), inner("kickoff", 3)]), Ok(None), "a function in between");
    assert_eq!(asked(&[factory(""), function("kickoff", [20, 21], "")]), Ok(None), "nothing nests");
}

#[test]
fn a_function_that_its_holder_gives_away_is_a_member() {
    let lap = |more: &str| {
        let functions = [function("engine", [1, 9], more), function("lap", [2, 3], ""), function("warm", [5, 6], "")];
        with_file(&functions, &[], |cx, file| [false, true].map(|imported| line_of(cx.member_symbol_in(file, cx.name("lap"), imported))))
    };
    let returned = |row: &str| lap(&format!(r#""returnedMembers":[{row}]"#));
    let (member, local) = ([Ok(Some(2)), Ok(None)], [Ok(None), Ok(None)]);
    assert_eq!(returned(r#"{"key":"lap","kind":"inline"}"#), member, "but nobody can import it");
    assert_eq!(returned(r#"{"key":"round","kind":"inline","local":"lap"}"#), local);
    assert_eq!(returned(r#"{"key":"round","kind":"function","local":"lap"}"#), member);
    assert_eq!(returned(r#"{"key":"lap","kind":"function"}"#), member);
    assert_eq!(returned(r#"{"key":"lap","kind":"function","local":"warm"}"#), local);
    assert_eq!(lap(r#""returnedListed":[{"key":"lap","kind":"inline"}]"#), member);
    let stored = |from: &str, to: &str| lap(&format!(r#""valueFlow":[{{"kind":"copy","line":7,"from":{{{from}}},"to":{{{to}}}}}]"#));
    let (own, on_self) = (r#""name":"lap""#, r#""name":"self","member":"lap""#);
    assert_eq!(stored(own, on_self), member);
    assert_eq!(stored(own, r#""name":"this","member":"lap""#), member);
    assert_eq!(stored(own, r#""name":"self","member":"round""#), local);
    assert_eq!(stored(own, r#""name":"car","member":"lap""#), local);
    assert_eq!(stored(r#""name":"lap","member":"fast""#, on_self), local);
    assert_eq!(stored(r#""name":"lap","module":true"#, on_self), local);
}

#[test]
fn a_hit_has_the_definition_of_its_line() {
    with_file(&[function("play", [3, 4], "")], &[], |cx, file| {
        let of = |name: &str, line: u32| line_of(cx.definition_of(Hit { file, symbol: cx.name(name), line }));
        assert_eq!([of("play", 3), of("play", 7), of("none", 3)], [Ok(Some(3)), Ok(Some(3)), Ok(None)]);
    });
    let held = |line: u32| class("Club", [line, line + 5], &[function("run", [line + 1, line + 2], "")], "");
    with_file(&[function("first", [1, 9], ""), function("second", [21, 29], "")], &[held(2), held(22)], |cx, file| {
        let of = |line: u32| line_of(cx.definition_of(Hit { file, symbol: cx.name("Club.run"), line }));
        assert_eq!([of(23), of(99)], [Ok(Some(23)); 2]);
        assert_eq!(of(3), Ok(Some(3)), "the class around the line has the member under its own key");
    });
}

#[test]
fn a_caller_stands_in_the_class_its_name_says() {
    let play = || function("play", [4, 6], &calls("run", 5, ""));
    let classes = [class("Club", [2, 9], &[play()], ""), class("Garage", [20, 30], &[], "")];
    let of = |caller: &str| caller_of(&[], &classes, caller);
    let club = || Ok(Some("Club".to_string()));
    assert_eq!(of("Garage.park"), Ok(Some("Garage".to_string())), "wherever the call stands");
    assert_eq!(of("Garage.park.wait"), Ok(Some("Garage".to_string())), "by its first part");
    assert_eq!([of("Match.play"), of("play"), of(".Garage")], [club(), club(), club()], "else by the line");
    assert_eq!(of("route:Garage.park"), club(), "a route is no path");
    let nested = [class("Club", [1, 9], &[play()], ""), class("Club.Kit", [2, 8], &[], "")];
    assert_eq!(caller_of(&[], &nested, "Club.Kit.wash"), Ok(Some("Club.Kit".to_string())), "the longer path first");
}

#[test]
fn a_caller_stands_in_the_innermost_class_around_the_call() {
    let run = [function("run", [4, 6], &calls("play", 5, ""))];
    let of = |classes: &[String]| caller_of(&run, classes, "run");
    assert_eq!(of(&[]), Ok(Some(String::new())), "in none");
    assert_eq!(of(&[class("Club", [1, 9], &[], ""), class("Kit", [3, 7], &[], "")]), Ok(Some("Kit".to_string())));
    assert_eq!(of(&[class("Club", [3, 7], &[], ""), class("Kit", [3, 7], &[], "")]), Ok(Some("Club".to_string())), "the first of two");
}

#[test]
fn a_function_that_extends_a_type_stands_in_that_type() {
    let param = |more: &str| format!(r#""params":[{{"name":"club","type":"Club"{more}}}],{}"#, calls("play", 5, ""));
    let of = |span: [u32; 2], more: &str| caller_of(&[function("extra", span, &param(more))], &[], "extra");
    let beside = caller_of(&[function("extra", [4, 6], &param(r#","isReceiver":true"#))], &[class("Club", [20, 30], &[], "")], "extra");
    assert_eq!(beside, Ok(Some("Club".to_string())));
    assert_eq!(of([4, 6], r#","isReceiver":true"#), Ok(None), "a type of another file");
    assert_eq!(of([4, 6], ""), Ok(Some(String::new())));
    assert_eq!(of([6, 7], r#","isReceiver":true"#), Ok(Some(String::new())), "the call stands in another");
}

#[test]
fn a_method_is_of_the_class_that_declares_it_on_its_line() {
    let play = |line: u32| function("play", [line, line], "");
    let classes = [class("Club", [1, 9], &[play(2), play(5)], ""), class("Club.Kit", [3, 8], &[play(5)], "")];
    with_file(&[], &classes, |cx, file| {
        let of = |name: &str, line: u32| cx.member_class_of(file, &definition(cx.name(name), line)).map(|class| cx.run.texts.get(class));
        assert_eq!([of("Club.play", 2), of("Club.play", 7), of("play", 2), of(".play", 2)], [Some("Club"), None, None, None]);
        assert_eq!([of("Club.Kit.play", 5), of("Club.Kit.play", 2)], [Some("Club.Kit"), Some("Club")], "the longer path first");
        assert_eq!(of("Garage.play", 2), None);
    });
}

#[test]
fn a_function_beside_a_class_of_its_name_builds_nothing() {
    let of = |name: &str, function_line: u32, class_line: u32, methods: &[String]| {
        let functions = [function(name, [function_line, function_line + 1], "")];
        with_file(&functions, &[class("Club", [class_line, class_line + 6], methods, "")], |cx, file| {
            cx.namesake_of_class(file, cx.functions_named(file, cx.name(name)).next().unwrap())
        })
    };
    assert_eq!(of("play", 3, 10, &[]), Ok(false), "no class has the name");
    assert_eq!(of("Club", 3, 10, &[]), Ok(true), "both are declared");
    assert_eq!(of("Club", 10, 10, &[]), Ok(false), "the function is the class");
    let built = function("constructor", [12, 13], "");
    assert_eq!(of("Club", 12, 10, std::slice::from_ref(&built)), Ok(false), "the function is its constructor");
    assert_eq!(of("Club", 3, 10, &[built]), Ok(true), "the constructor stands elsewhere");
}

#[test]
fn functions_and_classes_can_be_called() {
    with_file(&[function("play", [1, 2], "")], &[class("Club", [3, 5], &[function("train", [4, 4], "")], "")], |cx, file| {
        let of = |name: &str| cx.callable_at(file, cx.name(name));
        assert_eq!([of("play"), of("Club"), of("train"), of("Club.train")], [true, true, false, false]);
    });
}

#[test]
fn names_are_the_same_as_their_language_reads_them() {
    let same = |stated: &str, a: &str, b: &str| with_stated(stated, &[], &[], |cx, _| cx.same_name(Language::Go, cx.name(a), cx.name(b)));
    let ignores = r#""caseInsensitiveNames":true"#;
    assert_eq!([same(NO_RULE, "Play", "Play"), same(NO_RULE, "Play", "play")], [true, false]);
    assert_eq!([same(ignores, "Play", "pLAY"), same(ignores, "Play", "Plays"), same(ignores, "ΟΔΟΣ", "οδος")], [true, false, true]);
    assert!(!same(r#""caseInsensitiveCallables":true"#, "Play", "play"), "that is for callables alone");
}

const MEMBERS: &str = r#""nestedClassesAreMembers":{"ownHeads":[]}"#;

#[test]
fn a_nested_class_is_out_of_reach_where_it_is_a_member() {
    let classes = [
        class("Kit", [30, 31], &[], ""),
        class("Club", [1, 20], &[], ""),
        class("Badge", [15, 16], &[], ""),
        class("Badge", [2, 5], &[], ""),
        class("Kit", [7, 9], &[], ""),
    ];
    let other = [class("Badge", [1, 2], &[], ""), class("Match", [3, 4], &[], "")];
    let files: [(&str, &str); 2] = [(FILE, &holding(&[], &classes)), ("match.go", &holding(&[], &other))];
    with_run(Given { files: &files, stated: MEMBERS, ..Given::default() }, |cx| {
        let of = |path: &str, name: &str| cx.only_nested_in(cx.file_of(path), cx.name(name));
        assert_eq!([of(FILE, "Badge"), of(FILE, "Kit"), of(FILE, "Club"), of(FILE, "Car")], [true, false, false, false]);
        assert_eq!([of("match.go", "Badge"), of("match.go", "Kit")], [false, false], "another file nests it");
        let nesting = cx.class_nesting(cx.file_of(FILE));
        assert_eq!(nesting.around, [None, None, Some(1), Some(1), Some(1)]);
        let named = |name: &str| nesting.named.of(cx.name(name)).collect::<Vec<_>>();
        assert_eq!([named("Badge"), named("Kit")], [vec![3, 2], vec![4, 0]], "by line, not as the list has them");
    });
    with_run(Given { files: &files, ..Given::default() }, |cx| assert!(!cx.only_nested_in(cx.file_of(FILE), cx.name("Badge"))));
}

/// Two classes `Kit`, one of them in a function around the call on line 5.
fn with_twins<T>(stated: &str, test: impl FnOnce(Cx) -> T) -> T {
    let functions = [function("wash", [1, 9], &calls("Kit", 5, "")), function("dry", [20, 29], &calls("Kit", 25, ""))];
    let kit = |line: u32| class("Kit", [line, line + 1], &[function("fold", [line, line], "")], "");
    let once = holding(&[], &[class("Kit", [1, 2], &[], "")]);
    with_run(Given { files: &[(FILE, &holding(&functions, &[kit(2), kit(12)])), ("kit.go", &once)], stated, ..Given::default() }, test)
}

#[test]
fn a_bare_name_means_the_twin_that_its_scopes_reach() {
    let of = |stated: &str, line: u32, written: &str, path: &str| {
        with_twins(stated, |cx| {
            let class = TypeRef { name: cx.name("Kit"), file: cx.file_of(path) };
            let key = cx.lexical_twin_key((cx.file_of(FILE), line), cx.name(written), class, TwinSide::Class).unwrap();
            key.map(|key| cx.run.texts.get(key).to_string())
        })
    };
    let first = Some("Kit@L2".to_string());
    assert_eq!(of(NO_RULE, 5, "Kit", FILE), first, "the function around the call has it");
    assert_eq!(
        [of(NO_RULE, 25, "Kit", FILE), of(NO_RULE, 5, "Club.Kit", FILE), of(NO_RULE, 5, "Kit", "kit.go"), of(NO_RULE, 0, "Kit", FILE)],
        [const { None }; 4]
    );
    let by_owner = r#""twinClassesByOwner":true"#;
    assert_eq!(of(by_owner, 5, "Kit", FILE), first);
    assert_eq!([of(by_owner, 25, "Club.Kit", FILE), of(by_owner, 25, "Kit", "kit.go")], [const { None }; 2]);
}

#[test]
fn a_method_of_a_twin_is_known_by_its_line() {
    with_twins(NO_RULE, |cx| {
        let of = |path: &str, name: &str, line: u32| cx.member_of_twin(cx.file_of(path), &definition(cx.name(name), line));
        assert_eq!([of(FILE, "Kit.fold", 2), of(FILE, "Kit.fold", 12), of(FILE, "Kit@L12.fold", 12)], [true; 3]);
        assert_eq!([of(FILE, "Kit.fold", 7), of(FILE, "fold", 2), of(FILE, "wash.fold", 2), of("kit.go", "Kit.fold", 2)], [false; 4]);
    });
}

#[test]
fn the_keys_of_twins_go_as_the_pattern_takes_them() {
    let keys = js_regex!(r"@L\d+(?=\.|$)", "g");
    for symbol in
        ["", "Kit", "Kit@L12", "Kit@L12.fold", "Kit@L12x.fold", "Kit@L.fold", "@L1@L2", "Kit@L1@L2.fold", "@L1.@L2", "Kit@L1.Bag@L22.é", "@L", "Kit@L1\n"]
    {
        assert_eq!(twins::plain_symbol(symbol), keys.replace(symbol, ""), "{symbol:?}");
    }
}

/// Asks the class `Club` for its method `play`, on line 3.
fn played(stated: &str, more: &str, name: &str, side: MemberSide, class_level: bool) -> Res<Option<u32>> {
    with_stated(stated, &[], &[class("Club", [1, 9], &[function("play", [3, 4], "")], more)], |cx, file| {
        let (class, method) = name.rsplit_once('.').unwrap();
        let hit = cx.find_method_in_class(cx.name(class), file, cx.name(method), None, side, class_level)?;
        assert!(hit.is_none_or(|hit| (hit.file, cx.run.texts.get(hit.symbol)) == (file, name)));
        Ok(hit.map(|hit| hit.line))
    })
}

#[test]
fn a_class_has_the_methods_of_its_body() {
    let of = |stated: &str, more: &str, name: &str| played(stated, more, name, MemberSide::Instance, false);
    assert_eq!([of(NO_RULE, "", "Club.play"), of(NO_RULE, "", "Club.train"), of(NO_RULE, "", "Garage.play")], [Ok(Some(3)), Ok(None), Ok(None)]);
    assert_eq!(played(NO_RULE, "", "Club.play", MemberSide::Class, true), Ok(None), "the class object has it not");
    let (several, bases) = (r#""multipleInheritance":true"#, r#""implements":["Team","League"]"#);
    assert_eq!([of(several, bases, "Club.play"), of(several, "", "Club.play"), of(NO_RULE, bases, "Club.play")], [Ok(Some(3)); 3]);
    assert_eq!([of(NO_RULE, "", "League::Club.play"), of(NO_RULE, "", "league.Club.play")], [Ok(None); 2]);
    let paths = r#""ownerPathTypes":true"#;
    assert_eq!([of(paths, "", "League.Club.play"), of(paths, "", "league.Club.play")], [Ok(None); 2]);
}

/// The line of the member `play` of `Club` for an instance and for the class itself.
fn on_both_sides(stated: &str, functions: &[String], classes: &[String]) -> [Res<Option<u32>>; 2] {
    let side = |side| {
        with_stated(stated, functions, classes, |cx, file| {
            let hit = cx.find_method_in_class(cx.name("Club"), file, cx.name("play"), None, side, side == MemberSide::Class)?;
            Ok(hit.map(|hit| hit.line))
        })
    };
    [side(MemberSide::Instance), side(MemberSide::Class)]
}

fn play_on(line: u32, more: &str) -> [String; 1] {
    [function("play", [line, line + 1], more)]
}

#[test]
fn modules_come_before_the_class_and_behind_it() {
    let mixed = |rows: &[&str]| list("mixins", &rows.iter().map(|row| format!("{{{row}}}")).collect::<Vec<_>>());
    let of = |methods: &[String], rows: &[&str]| {
        let modules = [class("Timed", [20, 29], &play_on(21, ""), ""), class("Drill", [30, 39], &[function("run", [31, 32], "")], "")];
        let club = class("Club", [1, 9], methods, &mixed(rows));
        on_both_sides(NO_RULE, &[], &[&[club][..], &modules].concat())
    };
    let own = play_on(3, "");
    let (include, prepend, extend) = (r#""name":"Timed","kind":"include""#, r#""name":"Timed","kind":"prepend""#, r#""name":"Timed","kind":"extend""#);
    assert_eq!([of(&own, &[prepend]), of(&own, &[include])], [[Ok(Some(21)), Ok(None)], [Ok(Some(3)), Ok(None)]]);
    assert_eq!([of(&[], &[include]), of(&[], &[extend])], [[Ok(Some(21)), Ok(None)], [Ok(None), Ok(Some(21))]]);
    let drill = r#""name":"Drill","kind":"include""#;
    assert_eq!(of(&[], &[&format!(r#"{drill},"aliases":{{"play":"run"}}"#), include])[0], Ok(Some(21)), "the last written first");
    assert_eq!(of(&[], &[&format!(r#"{drill},"aliases":{{"play":"run"}}"#)])[0], Ok(Some(31)), "the class has renamed it");
    assert_eq!(of(&[], &[&format!(r#"{include},"excludes":["play"]"#)])[0], Ok(None), "the class has left it out");
    assert_eq!(of(&[], &[&format!(r#"{include},"injectedOnly":true"#)])[0], Ok(None), "the module has it for itself");
}

#[test]
fn an_included_module_extends_the_class_object() {
    let club = class("Club", [1, 9], &[], r#""mixins":[{"name":"Timed","kind":"include"}]"#);
    let timed = |more: &str| class("Timed", [20, 29], &[], more);
    let methods = class("ClassMethods", [30, 39], &play_on(31, ""), "");
    let of = |more: &str| on_both_sides(NO_RULE, &[], &[club.clone(), timed(more), methods.clone()]);
    assert_eq!(of(r#""includerExtends":["Referee","ClassMethods"]"#), [Ok(None), Ok(Some(31))]);
    assert_eq!(of(""), [Ok(None), Ok(None)]);
}

#[test]
fn a_property_that_holds_no_function_is_the_last_answer() {
    let asked = |base: &str, in_base: u32| {
        let mark = |run: &Run, tables: &mut crate::Tables| {
            for (name, line, flags) in [("Club.name", 2, SymbolDef::UNCALLABLE), ("Team.name", 22, in_base as u16)] {
                let name = run.texts.keep(name);
                tables.symbols.declare(run.file(FILE).unwrap(), name, SymbolDef::new(name, line, flags));
            }
        };
        let classes = [class("Club", [1, 9], &[], base), class("Team", [20, 29], &[], "")];
        with_tables(Given { files: &[(FILE, &holding(&[], &classes))], ..Given::default() }, mark, |cx| {
            let hit = cx.find_method_in_class(cx.name("Club"), cx.file_of(FILE), cx.name("name"), None, MemberSide::Instance, false);
            hit.map(|hit| hit.map(|hit| hit.line))
        })
    };
    let team = r#""extends":"Team""#;
    assert_eq!([asked("", 0), asked(team, 0), asked(team, SymbolDef::UNCALLABLE.into())], [Ok(Some(2)), Ok(Some(22)), Ok(Some(2))]);
}

#[test]
fn a_walk_goes_up_and_ends_where_classes_extend_each_other() {
    let of = |base: &str, methods: &[String]| {
        let classes = [class("Club", [1, 9], &[], r#""extends":"Team""#), class("Team", [20, 29], methods, base)];
        on_both_sides(NO_RULE, &[], &classes)
    };
    assert_eq!(of("", &play_on(21, "")), [Ok(Some(21)), Ok(None)]);
    assert_eq!(of(r#""extends":"Club""#, &[]), [Ok(None); 2]);
}

#[test]
fn a_walk_through_interfaces_asks_the_base_first() {
    let classes = |base: &[String]| {
        [
            class("Club", [1, 9], &[], r#""extends":"Team","implements":["Fans","Playable"]"#),
            class("Team", [20, 29], base, ""),
            class("Playable", [30, 39], &play_on(31, ""), r#""kind":"interface""#),
        ]
    };
    let of = |base: &[String], through_implements: bool| {
        with_file(&[], &classes(base), |cx, file| {
            let walk = ancestors::MemberWalk { through_implements, ..ancestors::MemberWalk::of(cx.name("play"), None, MemberSide::Instance, false) };
            let class = TypeRef { name: cx.name("Club"), file };
            cx.method_along_ancestors(class, walk, &mut ancestors::Seen::default()).map(|hit| hit.map(|hit| hit.line))
        })
    };
    assert_eq!([of(&[], true), of(&play_on(21, ""), true), of(&[], false)], [Ok(Some(31)), Ok(Some(21)), Ok(None)]);
}

#[test]
fn a_base_that_the_project_does_not_declare_is_unseen() {
    let of = |more: &str| {
        let team = class("Team", [20, 29], &[], r#""extends":"Club""#);
        let staff = class("Staff", [30, 39], &[], r#""extends":"Payroll""#);
        with_file(&[], &[class("Club", [1, 9], &[], more), team, staff], |cx, file| cx.unseen_ancestor(cx.name("Club"), file))
    };
    assert_eq!([of(""), of(r#""extends":"<Kit>""#)], [Ok(false), Ok(false)], "no base, and one without a name");
    assert_eq!([of(r#""extends":"league.Side<Kit>""#), of(r#""extends":"Staff""#)], [Ok(true), Ok(true)], "the base, and the base of that");
    assert_eq!(of(r#""extends":"Team""#), Ok(false), "a class that is its own ancestor");
    let mixed = |name: &str, more: &str| of(&format!(r#""mixins":[{{"name":"{name}",{more}}}]"#));
    assert_eq!([mixed("Timed", r#""kind":"include""#), mixed("Team", r#""kind":"include""#)], [Ok(true), Ok(false)]);
    assert_eq!([mixed("Timed", r#""kind":"extend""#), mixed("Timed", r#""kind":"include","injectedOnly":true"#)], [Ok(false), Ok(false)]);
    assert_eq!(with_file(&[], &[], |cx, file| cx.unseen_ancestor(cx.name("Match"), file)), Ok(false));
}

#[test]
fn a_class_level_key_is_one_that_somebody_kept() {
    with_file(&[], &[], |cx, _| {
        let (garage, park) = (cx.name("Garage"), cx.name("park"));
        assert_eq!(cx.class_level_key(garage, park), None);
        let kept = cx.name("Garage.self.park");
        assert_eq!(cx.class_level_key(garage, park), Some(kept));
        assert_eq!(cx.class_level_key(park, garage), None);
    });
}

#[test]
fn a_twin_is_named_by_the_import_that_binds_its_name() {
    let nested = |name: &str, line: u32| [class(name, [line, line + 8], &[], ""), class("Kit", [line + 1, line + 2], &[], "")];
    let clubs = [r#""packageName":"league""#.to_string(), list("classes", &[nested("Home", 1), nested("Away", 11)].concat())].join(",");
    let of = |rows: &[String]| {
        let given = Given { files: &[(FILE, &imports(rows)), ("league.go", &clubs)], stated: r#""twinClassesByOwner":true"#, ..Given::default() };
        with_run(given, |cx| {
            let (kit, file) = (cx.name("Kit"), cx.file_of("league.go"));
            let twin = cx.twin_as_written((cx.file_of(FILE), Some(5)), &[kit], TypeRef { name: kit, file }, TwinSide::Class, None).unwrap();
            twin.map(|class| cx.run.analysis(file).classes.of(cx.run.model())[class as usize].line)
        })
    };
    let rows = [import("league.Home", r#""specifiers":["Kit"]"#), renaming("league.Away", "Kit")];
    assert_eq!([of(&rows), of(&rows[1..])], [Some(2), Some(12)]);
}
