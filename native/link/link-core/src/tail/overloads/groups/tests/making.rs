//! The groups as they are made of the definitions.

use super::*;
use crate::tail::overloads::groups::{Bound, Nested};
use crate::tail::overloads::overload::{Applied, Body, EnclosingSpan};
use crate::tests::{class, classes, fields, function, functions, list, method, param, params, typed};

const CLUB: &str = "src/club.go";
const HEADER: &str = "src/club.h";

fn one_file<T>(loaded: &str, holds: &[&str], ask: impl FnOnce(&Picking) -> T) -> T {
    picking(stating(loaded, &[(CLUB, &fields(holds))]), ask)
}

fn takes(name: &str, line: u32, of: &[&str]) -> String {
    let own: Vec<String> = of.iter().enumerate().map(|(at, of)| typed(&format!("p{at}"), of)).collect();
    function(name, [line, line], &params(&own))
}

/// A body whose declaration stands on the line of the header.
fn paired(name: &str, line: u32, of: &[&str], declared: u32, more: &str) -> String {
    let own: Vec<String> = of.iter().enumerate().map(|(at, of)| typed(&format!("p{at}"), of)).collect();
    let pair = format!(r#""pairedWith":{{"file":"{HEADER}","line":{declared}{more}}}"#);
    function(name, [line, line], &fields(&[&params(&own), &pair]))
}

#[test]
fn two_definitions_of_a_name_are_a_group_and_one_is_none() {
    let holds = [
        functions(&[method("pass", 1), takes("pass", 3, &["int"]), method("shoot", 5)]),
        classes(&[class("Club", [7, 12], &[method("play", 8), takes("play", 9, &["int"]), method("rest", 10)], "")]),
    ];
    let holds = holds.each_ref().map(String::as_str);
    let names = ["pass", "shoot", "Club.play", "Club.rest", "play"];
    let groups = |loaded: &str| one_file(loaded, &holds, |picking| names.map(|name| group(picking, CLUB, name).join(" ")));
    assert_eq!(groups(""), ["1 3", "", "8 9", "", ""]);
    // One is held against the count of a call where the language refuses a wrong one.
    assert_eq!(groups(r#""calls":{"strictArity":true,"has":{}}"#), ["1 3", "5", "8 9", "10", ""]);
    assert_eq!(groups(r#""calls":{"noOverloads":true,"has":{}}"#), [""; 5]);
    let labels = Given { stated: r#""bindingLabels":true"#, ..stating("", &[]) };
    let labelled = |given: Given| picking(given, |picking| names.map(|name| group(picking, CLUB, name).join(" ")));
    assert_eq!(labelled(Given { files: &[(CLUB, &fields(&holds))], ..labels }), ["1 3", "5", "8 9", "10", ""]);
    assert!(one_file("", &[], |picking| picking.groups.is_empty()));
}

#[test]
fn an_overload_says_how_many_arguments_it_takes_and_what_its_language_knows_of_it() {
    let receiver = param("of", r#""type":"Club","isReceiver":true"#);
    let open = param("rest", r#""type":"int","variadic":true"#);
    let optional = param("more", r#""type":"int","defaultValue":"0""#);
    let holds = functions(&[
        function("pass", [1, 1], &params(&[receiver, typed("to", "Player"), optional])),
        function("pass", [2, 2], &fields(&[&params(&[open]), r#""returnType":"Lap","declaredReturnType":"Goal""#])),
        function("pass", [3, 3], r#""getter":true"#),
        function("pass", [4, 4], r#""getter":true,"paramLists":2,"visibility":"package","typeParameterNames":["T"]"#),
    ]);
    let told = |loaded: &str| {
        one_file(loaded, &[&holds], |picking| {
            [1, 2, 3, 4].map(|line| {
                let of = picking.overload(overload(picking, "pass", line));
                (of.min, of.max, of.receiver, of.stated, of.variadic, of.lists, matches!(of.result, Applied::Result(_)))
            })
        })
    };
    let plain = [(1, 2, true, true, false, None, false), (0, u32::MAX, false, true, true, None, false)];
    let getters = [(0, 0, false, false, false, None, false), (0, 0, false, false, false, Some(2), false)];
    assert_eq!(told(""), [plain[0], plain[1], getters[0], getters[1]]);
    let applied = told(r#""calls":{"receiverNeverPassed":true,"resultApplication":{},"has":{}}"#);
    assert_eq!(applied[0], (1, 2, false, true, false, None, false));
    assert_eq!((applied[1].6, applied[2].5, applied[3].5), (true, Some(0), Some(2)));
    one_file(r#""calls":{"resultApplication":{},"has":{"valueForm":true}}"#, &[&holds], |picking| {
        let of = |line| picking.overload(overload(picking, "pass", line));
        assert_eq!((of(1).result, of(2).result), (Applied::Unstated, Applied::Result(picking.cx.name("Goal"))));
        assert_eq!((of(4).own_type_parameters.len(), of(4).package_only, of(1).package_only), (1, true, false));
    });
}

#[test]
fn a_function_inside_another_is_that_scopes_own() {
    let holds = functions(&[
        function("pass", [1, 9], ""),
        function("pass", [2, 2], &fields(&[r#""column":4"#, &params(&[typed("to", "int")])])),
        function("play", [11, 11], r#""column":7,"localTo":{"line":11,"endLine":12,"column":1,"endColumn":2}"#),
    ]);
    one_file(r#""calls":{"strictArity":true,"has":{}}"#, &[&holds], |picking| {
        let (cx, groups) = (picking.cx, &picking.groups);
        let file = cx.file_of(CLUB);
        let bound = |name: &str, line, bound| groups.scope_bound.contains(&(file, cx.name(name), line, bound));
        assert_eq!([group(picking, CLUB, "pass"), group(picking, CLUB, "play")], [["1"], ["11"]]);
        assert_eq!(groups.same_line_nested.get(&(file, cx.name("pass"), 2)), Some(&vec![Nested { min: 1, max: 1, receiver: false }]));
        assert_eq!([Bound::Line, Bound::At(4), Bound::SomeColumn].map(|of| bound("pass", 2, of)), [false, true, true]);
        assert_eq!([Bound::Line, Bound::At(7), Bound::SomeColumn, Bound::At(4)].map(|of| bound("play", 11, of)), [true, true, true, false]);
        assert!(!bound("pass", 1, Bound::Line) && !bound("pass", 1, Bound::SomeColumn));
    });
}

#[test]
fn a_method_inside_another_is_no_choice_of_a_call_outside_it() {
    let methods = [function("play", [2, 9], ""), function("rest", [3, 4], "")];
    let holds = classes(&[class("Club", [1, 20], &methods, "")]);
    let within = |loaded: &str| {
        one_file(loaded, &[&holds], |picking| {
            let cx = picking.cx;
            let group = picking.group(cx.file_of(CLUB), cx.name("Club.rest"))?;
            let of = picking.overload(group[0]);
            Some((of.enclosed, of.within))
        })
    };
    assert_eq!(within(""), None);
    let around = EnclosingSpan { line: 2, end_line: 9, column: None, end_column: None };
    assert_eq!(within(r#""calls":{"enclosedMethodsAreLocal":true,"has":{}}"#), Some((true, Some(around))));
}

#[test]
fn the_bodies_of_one_declaration_are_one_overload_of_the_file_that_declares_it() {
    // The header declares `pass(int)` and `pass(Club)`. The first has a body for each of two systems.
    let source = functions(&[paired("pass", 11, &["int"], 3, ""), paired("pass", 21, &["int"], 3, ""), paired("pass", 31, &["Club"], 3, "")]);
    let files = [(CLUB, source.as_str()), (HEADER, "")];
    picking(stating("", &files), |picking| {
        let cx = picking.cx;
        assert_eq!(group(picking, HEADER, "pass"), ["3", "+2:3"]);
        assert_eq!(group(picking, CLUB, "pass"), ["11", "21", "31"]);
        let of = picking.group(cx.file_of(HEADER), cx.name("pass")).unwrap();
        let body = |line| Body { file: cx.file_of(CLUB), line, symbol: None };
        let told = [0, 1].map(|at: usize| (picking.overload(of[at]).defined, picking.overload(of[at]).twins.clone()));
        assert_eq!(told, [(Some(body(11)), vec![body(21)]), (Some(body(31)), vec![])]);
        assert!(picking.overload(of[0]).declared_at.is_none());
    });
    // One that the file defines itself holds the others.
    let own = functions(&[paired("pass", 9, &["int"], 3, ""), takes("pass", 12, &["Club"])]);
    picking(stating("", &[(CLUB, &source), (HEADER, &own)]), |picking| {
        let cx = picking.cx;
        assert_eq!(group(picking, HEADER, "pass"), ["3", "9", "12"]);
        let of = picking.group(cx.file_of(HEADER), cx.name("pass")).unwrap();
        assert_eq!(picking.overload(of[1]).twins.iter().map(|body| body.line).collect::<Vec<_>>(), [11, 21]);
    });
    // A pointer is told by its whole text, and one alone has no body there that a link rests on.
    let written = [r#""type":"int","typeAsWritten":"int*""#, r#""type":"int","typeAsWritten":"int&""#, r#""type":"""#];
    let pointers = [0, 1, 2].map(|at: usize| {
        let (pair, line) = (format!(r#""pairedWith":{{"file":"{HEADER}","line":3}}"#), 5 + at as u32);
        function("pass", [line, line], &fields(&[&params(&[param("to", written[at])]), &pair]))
    });
    picking(stating("", &[(CLUB, &functions(&pointers)), (HEADER, "")]), |picking| assert_eq!(group(picking, HEADER, "pass"), ["3", "+2:3", "+4:3"]));
    let lone = functions(&[paired("pass", 11, &["int"], 3, "")]);
    let files = [(CLUB, lone.as_str()), (HEADER, "")];
    let strict = stating(r#""calls":{"strictArity":true,"has":{}}"#, &files);
    picking(strict, |picking| assert_eq!([group(picking, HEADER, "pass"), group(picking, CLUB, "pass")], [vec![], vec!["11"]]));
}

#[test]
fn a_function_that_defines_a_member_is_an_overload_of_its_class() {
    let source = functions(&[paired("Club_play", 4, &["int"], 7, r#","member":"Club.play""#), paired("Club_play", 5, &[], 8, r#","member":"Club.play""#)]);
    let header = classes(&[
        class("Club", [1, 2], &[], r#""extension":true"#),
        class("Club", [3, 9], &[], r#""typeParameterNames":["T"]"#),
        class("Cup", [11, 19], &[], r#""typeParameterNames":["K"]"#),
    ]);
    picking(stating("", &[(CLUB, &source), (HEADER, &header)]), |picking| {
        let cx = picking.cx;
        assert_eq!(group(picking, HEADER, "Club.play"), ["7", "8"]);
        assert_eq!([group(picking, HEADER, "Club_play"), group(picking, CLUB, "Club_play")], [vec![], vec!["4", "5"]]);
        let first = picking.overload(picking.group(cx.file_of(HEADER), cx.name("Club.play")).unwrap()[0]);
        assert_eq!(first.defined, Some(Body { file: cx.file_of(CLUB), line: 4, symbol: Some(cx.name("Club_play")) }));
        assert!(first.type_parameters.as_ref().unwrap().has_text(&cx.run.texts, "T"));
    });
}

#[test]
fn a_member_without_a_body_is_an_overload_past_the_line_that_it_shares() {
    let own = [takes("Club", 2, &["int"]), takes("Club", 4, &["Club"])];
    let declared = [takes("Club", 2, &["Club"]), takes("Club", 5, &["Player"]), function("Club", [6, 6], r#""templated":true"#)];
    let holds = classes(&[class("Club", [1, 9], &own, &list("declaredMembers", &declared))]);
    let copies = |loaded: &str| {
        one_file(loaded, &[&holds], |picking| {
            let cx = picking.cx;
            let of = picking.group(cx.file_of(CLUB), cx.name("Club.Club")).unwrap();
            assert_eq!(group(picking, CLUB, "Club.Club"), ["2", "4", "+2:2", "5"]);
            assert_eq!(picking.constructors_of(cx.file_of(CLUB), cx.name("Club")), Some(cx.name("Club.Club")));
            of.iter().map(|of| picking.overload(*of)).map(|of| (of.bodyless, of.copies)).collect::<Vec<_>>()
        })
    };
    assert_eq!(copies(r#""calls":{"has":{"overloadTypeKey":true}}"#), [(false, false), (false, false), (true, true), (true, false)]);
    assert_eq!(copies("").iter().filter(|(_, copies)| *copies).count(), 0);
}

/// The group that a link onto `Club.play` of the first file chooses in, where the class is declared elsewhere.
fn whole(files: &[(&str, &str)]) -> Option<Vec<String>> {
    picking(stating("", files), |picking| {
        let cx = picking.cx;
        let whole = picking.groups.whole_class.get((cx.file_of(CLUB), cx.name("Club.play")))?;
        assert_eq!(whole.file, cx.file_of(HEADER));
        let known = |of: &OverloadId| picking.overload(*of).defined.map(|body| body.line);
        Some(whole.list.iter().map(|of| format!("{} {:?}", line_of(picking, *of), known(of))).collect())
    })
}

#[test]
fn a_part_of_a_class_chooses_among_what_the_whole_class_declares() {
    let part = |methods: &[String]| classes(&[class("Club", [1, 90], methods, r#""extension":true"#)]);
    let other = |line| part(&[paired("play", line, &["Player"], 5, "")]);
    let header = classes(&[class("Club", [1, 9], &[takes("play", 6, &["Lap"])], "")]);
    let own = part(&[paired("play", 11, &["int"], 4, ""), takes("play", 13, &["Goal"])]);
    let all = whole(&[(CLUB, &own), (HEADER, &header), ("src/cup.go", &other(31))]);
    assert_eq!(all, Some(["4 Some(11)", "6 None", "5 Some(31)", "+1:13 Some(13)"].map(str::to_owned).to_vec()));
    // The part holds them all already, or no declaration tells the class.
    assert_eq!(whole(&[(CLUB, &part(&[paired("play", 11, &["int"], 4, "")])), (HEADER, "")]), None);
    assert_eq!(whole(&[(CLUB, &part(&[takes("play", 13, &["Goal"])])), (HEADER, &header)]), None);
    // Which of two classes of the name is meant is not known.
    let twins = classes(&[class("Club", [1, 9], &[takes("play", 6, &["Lap"])], ""), class("Club", [11, 19], &[], "")]);
    assert_eq!(whole(&[(CLUB, &own), (HEADER, &twins)]), None);
}

#[test]
fn the_one_constructor_is_kept_where_the_language_copies_a_value_without_one() {
    let holds =
        classes(&[class("Club", [1, 9], &[takes("Club", 2, &["int"])], ""), class("Cup", [11, 19], &[takes("Cup", 12, &[]), takes("Cup", 13, &["int"])], "")]);
    let kept = |loaded: &str| {
        one_file(loaded, &[&holds], |picking| {
            let cx = picking.cx;
            ["Club.Club", "Cup.Cup"].map(|name| picking.groups.lone_constructors.get((cx.file_of(CLUB), cx.name(name))).map(|list| list.len()))
        })
    };
    assert_eq!(kept(r#""calls":{"implicitCopies":true,"has":{}}"#), [Some(1), None]);
    assert_eq!(kept(""), [None, None]);
}

#[test]
fn what_an_interface_requires_and_an_extension_gives_a_body_is_one_member() {
    let labelled = |line, label: &str, of: &str| {
        function("play", [line, line], &params(&[param("to", &format!(r#""argumentLabel":"{label}","type":"Club","typeAsWritten":"{of}""#))]))
    };
    let interface = |kind: &str| {
        classes(&[
            class("Playing", [1, 5], &[labelled(2, "with", "Club <T>"), labelled(3, "by", "Club"), labelled(4, "with", "Cup")], &format!(r#""kind":"{kind}""#)),
            class("Playing", [7, 9], &[labelled(8, "with", "Club<T>")], r#""extension":true"#),
        ])
    };
    let lines = |kind: &str| one_file("", &[&interface(kind)], |picking| group(picking, CLUB, "Playing.play"));
    assert_eq!(lines("interface"), ["3", "4", "8"]);
    assert_eq!(lines("class"), ["2", "3", "4", "8"]);
}

#[test]
fn a_property_that_holds_a_function_is_called_without_labels() {
    let methods = [method("pick", 2), method("pick", 3), method("play", 4)];
    let holds = classes(&[class("Club", [1, 9], &methods, r#""properties":[{"name":"pick","callable":true},{"name":"play"}]"#)]);
    let labelled = |picking: &Picking| {
        ["Club.pick", "Club.play"].map(|name| {
            let group = picking.group(picking.cx.file_of(CLUB), picking.cx.name(name));
            group.map(|group| picking.overload(group[0]).labelled)
        })
    };
    let given = Given { stated: r#""bindingLabels":true"#, files: &[(CLUB, &holds)], ..stating("", &[]) };
    assert_eq!(picking(given, labelled), [Some(false), Some(true)]);
}

#[test]
fn the_methods_of_two_classes_of_a_name_are_told_by_the_lines_of_their_classes() {
    let built = |[line, end]: [u32; 2]| class("Builder", [line, end], &[method("add", line + 1)], "");
    let holds = fields(&[
        &functions(&[function("first", [10, 19], "")]),
        &classes(&[built([1, 9]), built([11, 15]), class("Club", [21, 29], &[method("add", 22), method("add", 23)], "")]),
    ]);
    one_file("", &[&holds], |picking| {
        let spans = |symbol: &str, line| {
            let of = picking.overload(overload(picking, symbol, line));
            (of.span, of.local)
        };
        assert_eq!(spans("Builder.add", 2), (Some((1, 9)), None));
        assert_eq!(spans("Builder.add", 12), (Some((11, 15)), Some((10, 19))));
        assert_eq!(spans("Club.add", 22), (None, None));
    });
}

#[test]
fn the_open_names_of_an_overload_are_its_own_and_those_of_the_classes_around_it() {
    let own = [function("add", [3, 3], r#""typeParameterNames":["K"]"#), method("add", 4)];
    let holds = classes(&[
        class("League", [1, 30], &[], r#""typeParameters":["L"]"#),
        class("League.Cup", [2, 9], &own, r#""typeParameterNames":["T"]"#),
        class("Club", [41, 49], &[method("add", 42), method("add", 43)], ""),
    ]);
    let names = |loaded: &str| {
        one_file(loaded, &[&holds], |picking| {
            [("League.Cup.add", 3), ("League.Cup.add", 4), ("Club.add", 42)].map(|(symbol, line)| {
                let of = picking.overload(overload(picking, symbol, line));
                let open =
                    ["T", "K", "L"].into_iter().filter(|name| of.type_parameters.as_ref().is_some_and(|open| open.has_text(&picking.cx.run.texts, name)));
                (open.collect::<String>(), of.type_parameters.is_some(), of.class_parameters.is_some())
            })
        })
    };
    let told = |open: &str, any, by_place| (open.to_owned(), any, by_place);
    assert_eq!(names(""), [told("TKL", true, false), told("TL", true, false), told("", false, false)]);
    // A language that ranks binds the names of a class by their places.
    assert_eq!(names(r#""calls":{"conversionRanks":true,"has":{}}"#), [told("K", true, true), told("", false, true), told("", false, false)]);
}
