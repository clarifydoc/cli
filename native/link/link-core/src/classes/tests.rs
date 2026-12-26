use super::*;
use crate::tables::{Held, Rest};
use crate::tests::{definition, with_run, with_tables, Given};
use crate::Stop;
use js_regex::js_regex;

const NO_RULE: &str = "";
const FILE: &str = "club.go";

/// A function with its span and whatever else it states.
fn function(name: &str, [line, end]: [u32; 2], more: &str) -> String {
    let given = |field: &str, none: &str| if more.contains(&format!("\"{field}\":")) { String::new() } else { format!(r#","{field}":{none}"#) };
    let comma = if more.is_empty() { "" } else { "," };
    format!(r#"{{"name":"{name}","line":{line},"endLine":{end}{}{}{comma}{more}}}"#, given("params", "[]"), given("calls", "[]"))
}

fn class(name: &str, [line, end]: [u32; 2], methods: &[String], more: &str) -> String {
    let given = |field: &str, none: &str| if more.contains(&format!("\"{field}\":")) { String::new() } else { format!(r#","{field}":{none}"#) };
    let (comma, methods) = (if more.is_empty() { "" } else { "," }, methods.join(","));
    format!(r#"{{"name":"{name}","line":{line},"endLine":{end},"methods":[{methods}]{}{}{comma}{more}}}"#, given("extends", "null"), given("implements", "[]"))
}

fn call(name: &str, line: u32) -> String {
    format!(r#""calls":[{{"name":"{name}","target":null,"line":{line},"kind":"internal"}}]"#)
}

fn holding(functions: &[String], classes: &[String]) -> String {
    format!(r#""functions":[{}],"classes":[{}]"#, functions.join(","), classes.join(","))
}

fn with_stated(stated: &str, functions: &[String], classes: &[String], test: impl FnOnce(Cx, FileId)) {
    with_run(Given { files: &[(FILE, &holding(functions, classes))], stated }, |cx| test(cx, cx.file_of(FILE)));
}

fn with_file(functions: &[String], classes: &[String], test: impl FnOnce(Cx, FileId)) {
    with_stated(NO_RULE, functions, classes, test);
}

fn stop<T>(line: u32) -> Res<T> {
    Err(Stop::Outside(("symbol-linker", line)))
}

/// The line of the definition of a name.
fn line_of(def: Res<Option<&SymbolDef>>) -> Res<Option<u32>> {
    Ok(def?.map(|def| def.line))
}

/// The class the caller of the one call on line 5 stands in.
fn caller_of(functions: &[String], classes: &[String], caller: &str) -> Res<Option<String>> {
    let mut found = Ok(None);
    with_file(functions, classes, |cx, _| {
        found = cx.caller_class(cx.site(FILE, caller, 5)).map(|class| class.map(|class| cx.run.texts.get(class).to_string()));
    });
    found
}

#[test]
fn a_file_defines_a_name_as_it_is_written() {
    let functions = [function("play", [3, 4], "")];
    let miss = |stated: &str| {
        let mut found = None;
        with_stated(stated, &functions, &[], |cx, file| {
            assert_eq!(line_of(cx.symbol_in(file, cx.name("play"))), Ok(Some(3)));
            found = Some(line_of(cx.symbol_in(file, cx.name("Play"))));
        });
        found.unwrap()
    };
    assert_eq!(miss(NO_RULE), Ok(None));
    assert_eq!(miss(r#""caseInsensitiveCallables":true"#), stop(27343));
    assert_eq!(miss(r#""caseInsensitiveNames":true"#), stop(27343));
}

#[test]
fn a_name_by_the_key_of_a_twin_stops_where_it_is_defined() {
    let twin = |run: &Run, tables: &mut crate::Tables| {
        let (file, key) = (run.file(FILE).unwrap(), run.texts.keep("Table@L12.row"));
        tables.symbols.add(&run.texts, Held::Twin, file, key, (definition(run.texts.keep("Table.row"), 13), Rest::default()));
    };
    with_tables(Given { files: &[(FILE, &holding(&[], &[]))], stated: NO_RULE }, twin, |cx| {
        let of = |name: &str| line_of(cx.symbol_in(cx.file_of(FILE), cx.name(name)));
        assert_eq!(of("Table@L12.row"), stop(27341));
        assert_eq!([of("Table@L14.row"), of("Table.row")], [Ok(None), Ok(None)]);
    });
}

#[test]
fn a_function_inside_another_is_no_member() {
    let functions = [
        function("train", [1, 9], ""),
        function("warm", [2, 3], ""),
        function("cool", [4, 5], ""),
        function("cool", [20, 21], ""),
        function("start", [30, 31], r#""iifeLocal":true"#),
    ];
    with_file(&functions, &[], |cx, file| {
        for imported in [false, true] {
            let of = |name: &str| line_of(cx.member_symbol_in(file, cx.name(name), imported));
            assert_eq!([of("train"), of("warm")], [Ok(Some(1)), stop(27265)]);
            assert_eq!(of("cool"), Ok(Some(20)), "the definition is the one at the top");
            assert_eq!(of("start"), stop(27265));
            assert_eq!(of("none"), stop(27262));
        }
    });
    with_file(&[function("train", [1, 9], "")], &[], |cx, file| {
        assert_eq!(line_of(cx.member_symbol_in(file, cx.name("train"), true)), Ok(Some(1)), "a file where nothing nests");
    });
}

#[test]
fn a_factory_hands_back_the_one_function_it_holds() {
    let asked = |functions: &[String]| {
        let mut found = Ok(());
        with_file(functions, &[], |cx, file| found = cx.factory_member_def(file, cx.name("useMatch"), cx.name("kickoff")));
        found
    };
    let factory = |more: &str| function("useMatch", [1, 9], more);
    let inner = |name: &str, line: u32| function(name, [line, line], "");
    assert_eq!(asked(&[factory(""), inner("kickoff", 2)]), stop(27287));
    assert_eq!(asked(&[factory(""), inner("start", 2)]), Ok(()));
    assert_eq!(asked(&[factory(""), inner("kickoff", 2), inner("kickoff", 3)]), Ok(()), "two of the name");
    let under =
        |field: &str| format!(r#""{field}":[{{"key":"kickoff","kind":"inline","local":"stop"}},{{"key":"kickoff","kind":"function","local":"start"}}]"#);
    assert_eq!(asked(&[factory(&under("returnedMembers")), inner("start", 2)]), stop(27287));
    assert_eq!(asked(&[factory(&under("returnedListed")), inner("start", 2)]), stop(27287));
    assert_eq!(asked(&[factory(&under("returnedMembers")), inner("kickoff", 2)]), Ok(()), "the key names another");
    assert_eq!(asked(&[factory(""), inner("kickoff", 2), function("useMatch", [20, 21], "")]), Ok(()), "two factories");
    assert_eq!(asked(&[factory(""), function("run", [2, 5], ""), inner("kickoff", 3)]), Ok(()), "a function in between");
    assert_eq!(asked(&[factory(""), function("kickoff", [20, 21], "")]), Ok(()), "nothing nests");
}

#[test]
fn a_hit_has_the_definition_of_its_line() {
    with_file(&[function("play", [3, 4], "")], &[], |cx, file| {
        let of = |name: &str, line: u32| line_of(cx.definition_of(Hit { file, symbol: cx.name(name), line }));
        assert_eq!([of("play", 3), of("play", 7), of("none", 3)], [Ok(Some(3)), stop(27359), stop(27359)]);
    });
}

#[test]
fn a_caller_stands_in_the_class_its_name_says() {
    let play = || function("play", [4, 6], &call("run", 5));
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
    let run = [function("run", [4, 6], &call("play", 5))];
    let of = |classes: &[String]| caller_of(&run, classes, "run");
    assert_eq!(of(&[]), Ok(Some(String::new())), "in none");
    assert_eq!(of(&[class("Club", [1, 9], &[], ""), class("Kit", [3, 7], &[], "")]), Ok(Some("Kit".to_string())));
    assert_eq!(of(&[class("Club", [3, 7], &[], ""), class("Kit", [3, 7], &[], "")]), Ok(Some("Club".to_string())), "the first of two");
}

#[test]
fn a_function_that_extends_a_type_stops() {
    let param = |more: &str| format!(r#""params":[{{"name":"club","type":"Club"{more}}}],{}"#, call("play", 5));
    let of = |span: [u32; 2], more: &str| caller_of(&[function("extra", span, &param(more))], &[], "extra");
    assert_eq!(of([4, 6], r#","isReceiver":true"#), stop(8928));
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
fn a_function_that_bears_the_name_of_a_class_stops() {
    let functions = [function("Club", [1, 2], ""), function("play", [3, 4], "")];
    with_file(&functions, &[class("Club", [1, 2], &[], "")], |cx, file| {
        let of = |name: &str| cx.namesake_of_class(file, cx.functions_named(file, cx.name(name)).next().unwrap());
        assert_eq!([of("Club"), of("play")], [stop(6011), Ok(false)]);
    });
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
    let same = |stated: &str, a: &str, b: &str| {
        let mut found = false;
        with_stated(stated, &[], &[], |cx, _| found = cx.same_name(Language::Go, cx.name(a), cx.name(b)));
        found
    };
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
    with_run(Given { files: &files, stated: MEMBERS }, |cx| {
        let of = |path: &str, name: &str| cx.only_nested_in(cx.file_of(path), cx.name(name));
        assert_eq!([of(FILE, "Badge"), of(FILE, "Kit"), of(FILE, "Club"), of(FILE, "Car")], [Ok(true), Ok(false), Ok(false), Ok(false)]);
        assert_eq!([of("match.go", "Badge"), of("match.go", "Kit")], [Ok(false), Ok(false)], "another file nests it");
        let nesting = cx.class_nesting(cx.file_of(FILE));
        assert_eq!(nesting.around, [None, None, Some(1), Some(1), Some(1)]);
        let named = |name: &str| nesting.named.of(cx.name(name)).collect::<Vec<_>>();
        assert_eq!([named("Badge"), named("Kit")], [vec![3, 2], vec![4, 0]], "by line, not as the list has them");
    });
    with_run(Given { files: &files, stated: NO_RULE }, |cx| assert_eq!(cx.only_nested_in(cx.file_of(FILE), cx.name("Badge")), Ok(false)));
}

/// Two classes `Kit`, one of them in a function around the call on line 5.
fn with_twins(stated: &str, test: impl FnOnce(Cx)) {
    let functions = [function("wash", [1, 9], &call("Kit", 5)), function("dry", [20, 29], &call("Kit", 25))];
    let kit = |line: u32| class("Kit", [line, line + 1], &[function("fold", [line, line], "")], "");
    let once = holding(&[], &[class("Kit", [1, 2], &[], "")]);
    with_run(Given { files: &[(FILE, &holding(&functions, &[kit(2), kit(12)])), ("kit.go", &once)], stated }, test);
}

#[test]
fn a_call_of_a_class_that_is_declared_twice_stops() {
    let of = |stated: &str, line: u32, written: &str, path: &str| {
        let mut found = Ok(());
        with_twins(stated, |cx| found = cx.lexical_twin_key(cx.site(FILE, "wash", line), cx.name(written), cx.file_of(path), cx.name("Kit")));
        found
    };
    assert_eq!(of(NO_RULE, 5, "Kit", FILE), stop(8344));
    assert_eq!([of(NO_RULE, 25, "Kit", FILE), of(NO_RULE, 5, "Club.Kit", FILE), of(NO_RULE, 5, "Kit", "kit.go")], [Ok(()), Ok(()), Ok(())]);
    assert_eq!(of(r#""enclosingTypesFirst":true"#, 25, "Kit", FILE), stop(8346));
    assert_eq!(of(r#""has":{"lexicalConstants":true}"#, 25, "Kit", FILE), stop(8347));
    let by_owner = r#""twinClassesByOwner":true"#;
    assert_eq!(of(by_owner, 25, "Kit", FILE), Err(Stop::Outside(("twin-classes", 276))));
    assert_eq!([of(by_owner, 25, "Club.Kit", FILE), of(by_owner, 25, "Kit", "kit.go")], [Ok(()), Ok(())]);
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
    let mut found = Ok(None);
    let club = |line: u32| class("Club", [line, line + 8], &[function("play", [line + 2, line + 3], "")], more);
    with_stated(stated, &[], &[club(1)], |cx, file| {
        let (class, method) = name.rsplit_once('.').unwrap();
        found = cx.find_method_in_class(cx.name(class), file, cx.name(method), file, side, class_level).map(|hit| {
            hit.map(|hit| {
                assert_eq!((hit.file, cx.run.texts.get(hit.symbol)), (file, name));
                hit.line
            })
        });
    });
    found
}

#[test]
fn a_class_has_the_methods_of_its_body() {
    let of = |stated: &str, more: &str, name: &str| played(stated, more, name, MemberSide::Instance, false);
    assert_eq!([of(NO_RULE, "", "Club.play"), of(NO_RULE, "", "Club.train"), of(NO_RULE, "", "Garage.play")], [Ok(Some(3)), stop(26889), stop(26889)]);
    assert_eq!(played(NO_RULE, "", "Club.play", MemberSide::Class, true), stop(26883));
    let (several, bases) = (r#""multipleInheritance":true"#, r#""implements":["Team","League"]"#);
    assert_eq!([of(several, bases, "Club.play"), of(several, "", "Club.play"), of(NO_RULE, bases, "Club.play")], [stop(26765), Ok(Some(3)), Ok(Some(3))]);
    assert_eq!([of(NO_RULE, "", "League::Club.play"), of(NO_RULE, "", "league.Club.play")], [stop(23257), stop(26889)]);
    let paths = r#""ownerPathTypes":true"#;
    assert_eq!([of(paths, "", "League.Club.play"), of(paths, "", "league.Club.play")], [stop(23254), stop(26889)]);
}

#[test]
fn a_module_that_is_put_before_the_class_stops() {
    let mixed = |kinds: &[&str]| {
        let all: Vec<String> = kinds.iter().map(|kind| format!(r#"{{"name":"Timed","kind":"{kind}"}}"#)).collect();
        format!(r#""mixins":[{}]"#, all.join(","))
    };
    let of = |kinds: &[&str], side: MemberSide| played(NO_RULE, &mixed(kinds), "Club.play", side, false);
    assert_eq!(of(&["include", "prepend"], MemberSide::Instance), stop(26863));
    assert_eq!([of(&["include", "extend"], MemberSide::Instance), of(&["prepend"], MemberSide::Class)], [Ok(Some(3)), Ok(Some(3))]);
}

#[test]
fn a_property_that_holds_no_function_stops() {
    let property = |run: &Run, tables: &mut crate::Tables| {
        let name = run.texts.keep("Club.name");
        tables.symbols.declare(run.file(FILE).unwrap(), name, SymbolDef { name, line: 2, flags: SymbolDef::UNCALLABLE });
    };
    with_tables(Given { files: &[(FILE, &holding(&[], &[class("Club", [1, 9], &[], "")]))], stated: NO_RULE }, property, |cx| {
        let file = cx.file_of(FILE);
        assert_eq!(cx.find_method_in_class(cx.name("Club"), file, cx.name("name"), file, MemberSide::Instance, false), stop(26785));
    });
}

#[test]
fn a_class_with_a_base_stops() {
    let of = |more: &str, name: &str| {
        let mut found = Ok(true);
        with_file(&[], &[class("Club", [1, 9], &[], more)], |cx, file| found = cx.unseen_ancestor(cx.name(name), file));
        found
    };
    assert_eq!([of("", "Club"), of("", "Match"), of(r#""extends":"league.Team<Kit>""#, "Club")], [Ok(false), stop(15752), stop(15757)]);
    assert_eq!(of(r#""extends":"<Kit>""#, "Club"), Ok(false), "a base without a name");
    let mixed = |more: &str| of(&format!(r#""mixins":[{{"name":"Timed",{more}}}]"#), "Club");
    assert_eq!([mixed(r#""kind":"include""#), mixed(r#""kind":"extend""#)], [stop(15757), Ok(false)]);
    assert_eq!(mixed(r#""kind":"include","injectedOnly":true"#), Ok(false));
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
