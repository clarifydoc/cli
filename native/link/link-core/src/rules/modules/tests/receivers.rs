//! What the head of a dotted name can stand for, and what a declared type names.

use super::with_a_package;
use crate::calls::guards::set;
use crate::calls::{calls_of, CallAt};
use crate::tests::{
    borrowed, call, class, classes, fields, function, functions, import, import_within, imports, list, renaming, with_run, Given, BY_PATH, PATH_HOOKS,
};
use crate::Cx;
use link_api::Text;
use model::recording::Caller;
use model::Language;

/// What makes a directory a package.
const BY_DIRECTORY: &str = r#""importsNameDirectories":true,"directoryScope":true"#;

fn with(files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    with_run(Given::of(&PATH_HOOKS, BY_PATH, files), ask);
}

fn sorted<'r>(cx: Cx<'r, '_>, names: &[Text]) -> Vec<&'r str> {
    let mut names: Vec<&str> = names.iter().map(|name| cx.run.texts.get(*name)).collect();
    names.sort_unstable();
    names
}

/// Whether `head` stands for the module of `kit.ts` in `a.ts`, which makes this import.
fn receives(source: &str, more: &str, head: &str) -> bool {
    let holds = imports(&[import(source, more)]);
    let mut is = false;
    with(
        &[("a.ts", &holds), ("kit.ts", ""), ("kits/index.ts", ""), ("kits/__init__.py", ""), ("mod.rs", ""), ("kits/reindex.ts", ""), ("other.ts", "")],
        |cx| {
            is = cx.module_receiver(cx.file_of("a.ts"), cx.name(head), cx.file_of("kit.ts")).unwrap();
        },
    );
    is
}

#[test]
fn a_head_is_the_module_that_its_import_leads_to_or_that_a_barrel_stands_for() {
    let kit = r#""specifiers":["kit"]"#;
    assert!(receives("kit.ts", kit, "kit") && receives("kits/index.ts", kit, "kit"));
    assert!(receives("kits/__init__.py", kit, "kit") && receives("mod.rs", kit, "kit") && !receives("kits/reindex.ts", kit, "kit"));
    assert!(!receives("other.ts", kit, "kit") && !receives("kit.ts", kit, "cup") && !receives("lost.ts", kit, "kit"));
    assert!(receives("kit.ts", r#""specifiers":["league.kit"]"#, "league"), "the name begins with the head");
    assert!(!receives("kit.ts", r#""specifiers":["leagues.kit"]"#, "league"));
    assert!(receives("kit.ts", r#""specifiers":["Kit"],"aliases":{"kit":"Kit"}"#, "kit"));
    assert!(receives("kit.ts", "", "anything") && !receives("other.ts", "", "anything"), "an import that binds nothing");
    let header = r#""includeStem":"kit""#;
    assert!(receives("kit.ts", header, "kit") && !receives("kit.ts", header, "cup"), "an include is called like its header");
}

#[test]
fn an_import_of_a_package_stands_for_the_files_of_its_sub_project() {
    let holds = |source: &str| imports(&[import(source, r#""specifiers":["kit"]"#)]);
    let of = |source: &str| {
        let own = fields(&[r#""projectId":"app""#, &holds(source)]);
        let files = [("app/a.ts", own.as_str()), ("kit/kit.ts", r#""projectId":"kit""#)];
        let mut is = false;
        with_a_package("", &files, |cx| is = cx.module_receiver(cx.file_of("app/a.ts"), cx.name("kit"), cx.file_of("kit/kit.ts")).unwrap());
        is
    };
    assert_eq!([of("club-kit"), of("lost-kit")], [true, false]);
}

#[test]
fn where_a_directory_is_a_package_the_head_is_the_directory_of_the_target() {
    let of = |head: &str, target: &str| {
        let holds = imports(&[import("league/kits", r#""specifiers":["kits"]"#)]);
        let files = [("a.go", holds.as_str()), ("kits/b.go", ""), ("kits/home/c.go", ""), ("d.go", "")];
        with_run(Given { stated: BY_DIRECTORY, files: &files, ..Given::default() }, |cx| {
            cx.module_receiver(cx.file_of("a.go"), cx.name(head), cx.file_of(target)).unwrap()
        })
    };
    assert!(of("kits", "kits/b.go"));
    assert!(!of("kits", "kits/home/c.go") && !of("kits", "d.go") && !of("cup", "kits/b.go"));
}

#[test]
fn a_chain_goes_outside_through_a_call_that_nothing_of_the_project_is_called_like() {
    let property = |name: &str, written: &str| format!(r#""properties":[{{"name":"{name}","type":"{written}"}}]"#);
    let club = class("Club", [1, 9], &[function("Sign", [2, 2], "")], &property("OnGoal", "func(int)"));
    let kit = class("Kit", [20, 29], &[], &property("Size", "function"));
    let holds = fields(&[&functions(&["Kickoff"]), &classes(&[club, kit]), &imports(&[import("league/kits", r#""specifiers":["kits"]"#)])]);
    with_run(Given { files: &[("a.go", &holds)], ..Given::default() }, |cx| {
        let outside = |path: &str| {
            let segments: Vec<Text> = path.split('.').map(|segment| cx.name(segment)).collect();
            cx.calls_outside(&segments, cx.file_of("a.go")).unwrap()
        };
        for inside in ["match.Kickoff()", "match.Sign( a )", "match.OnGoal(1)", "match.size", "Start()", "match.(Goal)", "kits.Club(x).Sign()"] {
            assert!(!outside(inside), "{inside}");
        }
        assert!(outside("match.Whistle()") && outside("match.Size()"), "a field that holds no function");
        assert!(outside("match.Club(x)"), "a method of a value is no type");
        assert!(outside("kits.Kickoff().Club(x)"), "a type is converted to right behind the package only");
    });
}

#[test]
fn a_file_has_the_stems_of_what_it_imports() {
    let own = fields(&[r#""projectId":"app""#, &imports(&[import("app/scores.ts", ""), import("club-kit", ""), import("lost", "")])]);
    let files = [
        ("app/a.ts", own.as_str()),
        ("app/scores.ts", r#""projectId":"app""#),
        ("kit/home.shirt.ts", r#""projectId":"kit""#),
        ("kit/away.ts", r#""projectId":"kit""#),
    ];
    let of = |stated: &str| {
        let mut stems = String::new();
        with_a_package(stated, &files, |cx| stems = sorted(cx, cx.imported_stems_of(cx.file_of("app/a.ts")).unwrap()).join(" "));
        stems
    };
    assert_eq!(of(""), "away home.shirt scores");
    assert_eq!(of(BY_DIRECTORY), "away home.shirt", "the import of a package names no file");
}

#[test]
fn a_module_is_called_like_its_file_or_like_the_directory_that_the_file_is_the_entry_of() {
    with(&[("a.ts", ""), ("league/cup.ts", ""), ("league/kits/mod.ts", ""), ("league/squad/player.ts", ""), ("index.ts", "")], |cx| {
        let is = |name: &str| cx.names_module_file(cx.file_of("a.ts"), cx.name(name)).unwrap();
        assert_eq!(["a", "cup", "kits", "mod", "player", "index"].map(is), [true; 6]);
        assert_eq!(["league", "squad", "cup.ts", ""].map(is), [false; 4]);
    });
    let files = [("a.ts", r#""projectId":"app""#), ("kit.ts", r#""projectId":"kit""#)];
    with(&files, |cx| assert!(!cx.names_module_file(cx.file_of("a.ts"), cx.name("kit")).unwrap(), "of another sub-project"));
}

#[test]
fn the_calls_of_a_function_are_found_by_a_whole_name_or_by_what_stands_behind_the_first_point() {
    let made = ["kit.wash", "wash", "home.kit.wash", "cup.wash", ".wash"].map(|name| call(name, 1, ""));
    let holds = list("functions", &[function("play", [1, 9], &list("calls", &made)), function("rest", [10, 11], "")]);
    with(&[("a.ts", &holds)], |cx| {
        let of = |caller: u32, name: &str| {
            let calls = calls_of(cx.run, cx.run.analysis(cx.file_of("a.ts")), Caller::Function(caller)).unwrap();
            let found = cx.calls_written(calls, cx.name(name)).unwrap();
            found.iter().map(|call| cx.run.text(call.of(cx.run.model()).name).to_owned()).collect::<Vec<_>>()
        };
        assert_eq!(of(0, ".wash"), ["kit.wash", "cup.wash", ".wash"]);
        assert_eq!(of(0, ".kit.wash"), ["home.kit.wash"]);
        assert_eq!([of(0, "wash"), of(0, "dry"), of(1, ".wash")], [vec!["wash"], vec![], vec![]]);
    });
}

#[test]
fn a_type_that_is_written_by_its_path_names_the_class_that_stands_on_it() {
    let stated = [class("Car", [1, 9], &[], r#""namespace":"garage::town""#), class("Car.Door", [2, 3], &[], "")];
    let files = [("a.cpp", classes(&stated)), ("b.cpp", fields(&[r#""packageName":"league.cars""#, &classes(&[class("Car", [1, 9], &[], "")])]))];
    with_run(Given { language: "cpp", files: &borrowed(&files), ..Given::default() }, |cx| {
        let names = |declared: &str, file: &str, member: &str| cx.declared_names_owner(cx.name(declared), cx.file_of(file), cx.name(member)).unwrap();
        for declared in ["Car", "town::Car", "garage::town::Car", " garage . town . Car<int>", "::Car"] {
            assert!(names(declared, "a.cpp", "Car.park(int)"), "{declared}");
        }
        assert_eq!(["rival::Car", "Cart", "", "<int>", "x::garage::town::Car"].map(|declared| names(declared, "a.cpp", "Car.park")), [false; 5]);
        assert!(
            names("Door", "a.cpp", "Car.Door.open") && names("town::Car::Door", "a.cpp", "Car.Door.open") && !names("Boot::Door", "a.cpp", "Car.Door.open")
        );
        assert!(names("cars.Car", "b.cpp", "Car.park") && !names("cup.Car", "b.cpp", "Car.park"), "the package of the file");
        assert!(!names("Car", "a.cpp", "park") && !names("Car", "a.cpp", "park(a.Car)"), "a function has no owner");
    });
}

#[test]
fn a_value_may_have_the_member_of_a_class_that_its_type_reaches_by_name() {
    let base = |name: &str, line: u32, extends: &str, more: &str| class(name, [line, line], &[], &fields(&[&format!(r#""extends":"{extends}""#), more]));
    let rows = [
        base("Van", 1, "garage::Car", ""),
        class("Car", [2, 2], &[], r#""implements":["Vehicle<int>"]"#),
        class("Vehicle", [3, 3], &[], ""),
        base("Kart", 4, "", r#""opaqueBase":true"#),
        base("Loop", 5, "Loop", ""),
        base("Deep", 6, "Kart", ""),
    ];
    with_run(Given { language: "cpp", files: &[("a.cpp", &classes(&rows))], ..Given::default() }, |cx| {
        let may = |declared: &str, member: &str| cx.declared_may_hold(cx.name(declared), cx.name(member), cx.file_of("a.cpp"), Language::Cpp).unwrap();
        assert!(may("Van", "Car.park") && may("Van", "Vehicle.move") && may("Van", "league.Vehicle.move(int)"));
        assert!(may("Kart", "Bus.stop") && may("Deep", "Bus.stop"), "a base that no class stands for can have it");
        assert!(!may("Car", "Car.park"), "the declared class itself is judged by its path");
        assert!(!may("Vehicle", "Car.park") && !may("Loop", "Car.park") && !may("Lost", "Car.park") && !may("Van", "park"));
        assert!(!may("rival::Van", "Car.park"), "the path names no class of the project");
    });
}

#[test]
fn a_class_hands_the_access_on_to_what_its_operator_returns() {
    let forwards = |returns: &str, more: &str| {
        let handle = class("Handle", [1, 9], &[function("operator->", [2, 2], returns), function("get", [3, 3], r#""returnType":"Bus*""#)], more);
        let files = [("a.cpp", classes(&[handle, class("Car", [20, 29], &[], r#""namespace":"garage""#), class("Bus", [30, 39], &[], "")]))];
        let given = Given { language: "cpp", stated: r#""memberForwarders":["operator->"]"#, files: &borrowed(&files), ..Given::default() };
        with_run(given, |cx| {
            let found = cx.forwarded_classes(Language::Cpp, cx.file_of("a.cpp"), cx.name("Handle")).unwrap();
            assert!(cx.forwarded_classes(Language::Go, cx.file_of("a.cpp"), cx.name("Handle")).unwrap().is_empty(), "no such language in the run");
            found.iter().map(|class| cx.run.texts.get(class.name).to_owned()).collect::<Vec<_>>()
        })
    };
    assert_eq!(forwards(r#""returnType":"Car""#, ""), ["Car"]);
    assert_eq!(forwards(r#""returnType":"Bus","declaredReturnType":"Car""#, ""), ["Car"], "what is declared goes first");
    assert_eq!(forwards(r#""returnType":"Car""#, r#""typeParameters":["Car"]"#), [""; 0]);
    assert_eq!(forwards(r#""returnType":"Tram""#, ""), [""; 0]);
    assert_eq!(forwards("", ""), [""; 0]);
}

/// The call on line 5 of the first file is the one that is being linked.
fn on_line_5(cx: Cx) -> Option<CallAt> {
    Some(CallAt { file: cx.run.files()[0].file_path, symbol: Text::EMPTY, line: 5, column: None })
}

#[test]
fn a_module_that_the_function_renames_is_no_receiver_where_another_import_binds_its_name() {
    let of = |rows: &[String]| {
        let holds = imports(rows);
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &holds), ("kit.ts", ""), ("other.ts", "")]), |cx| {
            let _here = set(&cx.caches.calls.call_at, on_line_5(cx));
            ["kit.ts", "other.ts"].map(|target| cx.module_receiver(cx.file_of("a.ts"), cx.name("kit"), cx.file_of(target)).unwrap())
        })
    };
    let rows = [import("other.ts", r#""specifiers":["kit"]"#), renaming("kit.ts", "kit")];
    assert_eq!([of(&rows), of(&rows[1..])], [[false, true], [true, false]]);
}

#[test]
fn a_type_is_converted_to_behind_a_package_that_is_bound_at_the_line() {
    let of = |rows: &[String]| {
        let holds = fields(&[&classes(&[class("Club", [1, 9], &[], "")]), &imports(rows)]);
        with_run(Given { files: &[("a.go", &holds)], ..Given::default() }, |cx| {
            let _here = set(&cx.caches.calls.call_at, on_line_5(cx));
            cx.calls_outside(&["kits", "Club(x)"].map(|segment| cx.name(segment)), cx.file_of("a.go")).unwrap()
        })
    };
    let rows = [renaming("league/kits", "kits"), import_within([30, 40], "league/kits", r#""specifiers":["kits"]"#)];
    assert_eq!([of(&rows), of(&rows[..1])], [true, false], "the caller renames it");
}
