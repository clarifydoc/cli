mod handed;

use super::*;
use crate::calls::guards::set;
use crate::tests::{call, calls, class, fields, function, lines, list, with_run, Given};
use crate::{CallAt, Told};
use model::Model;

/// The name, the span and what else it states.
type Row<'a> = (&'a str, [u32; 2], &'a str);

fn functions(rows: &[Row]) -> Vec<String> {
    rows.iter().map(|(name, span, more)| function(name, *span, more)).collect()
}

fn with_file<T>(functions: &[String], classes: &[String], test: impl FnOnce(Cx) -> T) -> T {
    let holds = [list("functions", functions), list("classes", classes)].join(",");
    with_run(Given { files: &[("club.go", &holds)], ..Given::default() }, test)
}

fn with_functions<T>(rows: &[Row], test: impl FnOnce(Cx) -> T) -> T {
    with_file(&functions(rows), &[], test)
}

/// The functions with a class `Club`, whose methods they are given as well.
fn with_methods(rows: &[Row], methods: &[Row], test: impl FnOnce(Cx)) {
    with_file(&functions(rows), &[class("Club", [1, 90], &functions(methods), "")], test);
}

fn span(line: u32, column: u32, end_line: u32, end_column: u32) -> String {
    format!(r#"{{"line":{line},"column":{column},"endLine":{end_line},"endColumn":{end_column}}}"#)
}

/// The line of the function, how sure it is, and whether the plugin said it.
type Meant = Res<Told<(u32, Confidence, bool)>>;

fn meant(cx: Cx, caller: &str, line: u32) -> Meant {
    Ok(match cx.nested_definition(cx.site("club.go", caller, line))? {
        Told::Is(nested) => Told::Is((nested.function.of(cx.run.model()).line, nested.confidence, nested.stated)),
        Told::Nothing => Told::Nothing,
        Told::Unsaid => Told::Unsaid,
    })
}

const fn read(line: u32) -> Meant {
    Ok(Told::Is((line, Confidence::Extracted, false)))
}

const fn stated(line: u32) -> Meant {
    Ok(Told::Is((line, Confidence::Extracted, true)))
}

const fn handed(line: u32) -> Meant {
    Ok(Told::Is((line, Confidence::Inferred, false)))
}

const UNSAID: Meant = Ok(Told::Unsaid);
const NONE: Meant = Ok(Told::Nothing);

#[test]
fn a_line_stands_in_the_shortest_function_around_it() {
    let methods = functions;
    let functions = functions(&[("play", [1, 30], ""), ("rest", [10, 14], ""), ("wash", [10, 14], "")]);
    let club = class("Club", [40, 90], &methods(&[("sing", [50, 60], ""), ("cheer", [52, 54], "")]), "");
    with_file(&functions, &[club], |cx| {
        let at = |line| cx.callable_at_line(cx.file_of("club.go"), line).map(|name| cx.run.texts.get(name).to_owned());
        assert_eq!([at(5), at(30), at(31), at(1)], [Some("play".into()), Some("play".into()), None, None], "its first line is outside");
        assert_eq!(at(12).as_deref(), Some("rest"), "the first of two that are as short");
        assert_eq!([at(51), at(53)].map(Option::unwrap), ["Club.sing", "Club.cheer"]);
    });
}

#[test]
fn the_functions_of_a_name_come_in_the_order_of_the_file() {
    with_functions(&[("train", [9, 10], ""), ("play", [6, 7], ""), ("train", [3, 4], "")], |cx| {
        let of = |name: &str| lines(cx, cx.functions_named(cx.file_of("club.go"), cx.name(name)));
        assert_eq!([of("train"), of("play"), of("Garage.park")], [vec![9, 3], vec![6], vec![]]);
    });
}

#[test]
fn a_name_is_the_first_method_of_it_that_a_class_of_the_name_writes() {
    let class = |name: &str, methods: &[Row]| class(name, [1, 90], &functions(methods), "");
    let first = class("Club", &[("play", [20, 21], ""), ("play", [10, 11], "")]);
    let other = class("Garage", &[("play", [30, 31], "")]);
    let second = class("Club", &[("play", [5, 6], ""), ("train", [40, 41], ""), ("train", [38, 39], "")]);
    with_file(&[], &[first, other, second], |cx| {
        let of = |class: &str, name: &str| lines(cx, cx.class_method_named(cx.file_of("club.go"), cx.name(class), cx.name(name)));
        assert_eq!([of("Club", "play"), of("Club", "train"), of("Garage", "play"), of("Garage", "train")], [vec![20], vec![40], vec![30], vec![]]);
    });
}

#[test]
fn the_nesting_goes_by_start_and_end_and_on_a_shared_line_by_column() {
    let at = |from: u32, to: u32| format!(r#""column":{from},"endColumn":{to}"#);
    let (one, two, inner) = (at(0, 10), at(12, 40), at(20, 30));
    let rows = [
        ("inner", [5, 6], ""),
        ("outer", [2, 9], ""),
        ("a", [20, 20], &one[..]),
        ("b", [20, 20], &two),
        ("c", [20, 20], &inner),
        ("<setup>", [1, 99], ""),
        ("bent", [8, 7], ""),
    ];
    with_methods(&rows, &[("play", [3, 7], "")], |cx| {
        let scopes = cx.nested_scopes_of(cx.file_of("club.go")).unwrap();
        let name = |at: u32| cx.run.text(scopes.nodes[at as usize].function.of(cx.run.model()).name);
        let nodes: Vec<_> = (0..).zip(&scopes.nodes).map(|(at, node)| (name(at), node.parent.map(name), node.depth)).collect();
        let expected = [("inner", Some("play"), 2), ("outer", None, 0), ("a", None, 0), ("b", None, 0), ("c", Some("b"), 1), ("play", Some("outer"), 1)];
        assert_eq!(nodes, expected);
        assert_eq!([scopes.by_name.of(cx.name("play")).len(), scopes.by_name.of(cx.name("<setup>")).len()], [0, 0]);
    });
    let twins = [("first", [1, 4], ""), ("second", [1, 4], "")];
    with_functions(&twins, |cx| {
        let nodes = &cx.nested_scopes_of(cx.file_of("club.go")).unwrap().nodes;
        assert_eq!([nodes[0].parent, nodes[1].parent], [None, Some(0)], "the one listed first is the outer one");
    });
}

#[test]
fn a_file_where_nothing_nests_has_no_scopes_but_a_nesting() {
    let rows = [("train", [1, 2], ""), ("play", [3, 4], "")];
    with_functions(&rows, |cx| {
        let file = cx.file_of("club.go");
        assert!(cx.nested_scopes_of(file).is_none());
        assert_eq!(cx.nesting(file).nodes.len(), 2);
    });
    let local = format!(r#""localTo":{}"#, span(3, 0, 5, 0));
    for more in [local.as_str(), r#""iifeLocal":true"#] {
        with_functions(&[rows[0], ("play", [3, 4], more)], |cx| assert!(cx.nested_scopes_of(cx.file_of("club.go")).is_some()));
    }
}

/// The nodes that hold a line are found through the sorted children, and are what a walk over all of them finds.
#[test]
fn the_nodes_around_a_line_come_in_the_order_of_the_file() {
    let rows = [("d", [12, 13], ""), ("a", [1, 30], ""), ("c", [11, 15], ""), ("b", [2, 9], ""), ("e", [10, 20], ""), ("f", [40, 41], ""), ("g", [16, 16], "")];
    with_methods(&rows, &[("play", [35, 50], ""), ("train", [3, 8], "")], |cx| {
        let (model, scopes) = (cx.run.model(), cx.nested_scopes_of(cx.file_of("club.go")).unwrap());
        assert_eq!(scopes.spanning_nodes(model, 12), [0, 1, 2, 4]);
        for line in 0..60 {
            let holds = |at: &u32| {
                let function = scopes.nodes[*at as usize].function.of(model);
                function.line <= line && line <= function.end_line
            };
            assert_eq!(scopes.spanning_nodes(model, line), (0..scopes.nodes.len() as u32).filter(holds).collect::<Vec<_>>(), "line {line}");
        }
    });
}

#[test]
fn a_span_holds_a_place_between_its_columns_or_by_its_line_alone() {
    let mut model = Model::default();
    let span = model::read(&mut model, &span(3, 4, 5, 6)).unwrap();
    let holds = |line, column| callable_nesting::span_holds(&span, line, column);
    assert_eq!(
        [(2, Some(9)), (3, Some(3)), (3, Some(4)), (4, Some(0)), (5, Some(5)), (5, Some(6)), (6, None)].map(|(line, column)| holds(line, column)),
        [false, false, true, true, true, false, false]
    );
    assert!(holds(3, None) && holds(5, None));
}

#[test]
fn a_bare_name_means_the_function_inside_the_caller_or_beside_it() {
    let [inside, beside, outside] = [calls("helper", 5, ""), calls("helper", 9, ""), list("calls", &[call("helper", 31, ""), call("train", 32, "")])];
    let rows = [("train", [1, 20], &inside[..]), ("helper", [2, 3], ""), ("warm", [8, 10], &beside), ("play", [30, 40], &outside), ("helper", [50, 51], "")];
    with_functions(&rows, |cx| {
        assert_eq!(meant(cx, "train", 5), read(2));
        assert_eq!(meant(cx, "warm", 9), read(2), "one beside the caller and one of the file");
        assert_eq!(meant(cx, "play", 31), read(50), "the inner one is another function's");
        assert_eq!(meant(cx, "play", 32), UNSAID, "no function of that name is inside one");
    });
    with_functions(&rows[..3], |cx| assert_eq!(meant(cx, "warm", 9), read(2), "it stands beside the caller"));
}

#[test]
fn the_caller_of_a_method_is_known_by_its_class() {
    let methods = [("play", [10, 30], &calls("helper", 21, "")[..]), ("play", [2, 5], "")];
    with_methods(&[("helper", [12, 13], ""), ("callback", [20, 22], "")], &methods, |cx| {
        assert_eq!(meant(cx, "Club.play", 21), read(12), "inside the caller, though a callback stands between");
        assert_eq!(meant(cx, "Garage.play", 21), read(12), "no caller of the name: around the innermost one that holds the call");
    });
}

#[test]
fn of_two_functions_of_one_name_the_nearer_is_meant() {
    let call = calls("helper", 9, "");
    with_functions(&[("train", [1, 20], &call[..]), ("helper", [2, 3], ""), ("helper", [5, 6], "")], |cx| assert_eq!(meant(cx, "train", 9), read(2)));
    let deep = calls("helper", 9, "");
    with_functions(&[("train", [1, 20], ""), ("warm", [8, 10], &deep[..]), ("helper", [2, 3], ""), ("helper", [5, 6], "")], |cx| {
        assert_eq!(meant(cx, "warm", 9), read(5))
    });
    with_functions(&[("train", [1, 20], ""), ("helper", [2, 3], ""), ("warm", [30, 31], &call.replace(":9", ":30"))], |cx| {
        assert_eq!(meant(cx, "warm", 30), NONE, "only another function's")
    });
}

#[test]
fn a_function_of_an_anonymous_one_is_seen_from_that_one_alone() {
    let (outer, inner) = (format!(r#""localTo":{}"#, span(2, 0, 20, 1)), format!(r#""localTo":{}"#, span(8, 0, 12, 1)));
    let more = |line: u32, kind: &str| calls("helper", line, kind);
    let named = |line: u32, kind: &str, caller: [u32; 2]| {
        with_functions(&[("helper", [9, 9], &inner), ("helper", [3, 4], &outer), ("train", caller, &more(line, kind))], |cx| meant(cx, "train", line))
    };
    assert_eq!(named(10, "", [10, 10]), read(9), "the later start is the inner scope, wherever it is listed");
    assert_eq!(named(15, "", [15, 15]), read(3));
    assert_eq!(named(30, "", [30, 30]), NONE, "out of both");
    assert_eq!(named(10, r#""boundLocally":true"#, [10, 10]), UNSAID);
    assert_eq!(named(10, r#""kind":"cross-file""#, [10, 10]), UNSAID);
}

#[test]
fn of_two_functions_of_one_scope_the_later_is_meant() {
    let around = format!(r#""localTo":{}"#, span(2, 0, 20, 1));
    let block = |line: u32| format!(r#"{around},"blockScope":{{"line":{line},"endLine":20}}"#);
    for (rows, expected) in [([&around, &around], 6), ([&block(5), &block(3)], 4), ([&block(3), &block(5)], 6)] {
        let rows = [("helper", [4, 4], &rows[0][..]), ("helper", [6, 6], rows[1]), ("train", [10, 10], &calls("helper", 10, ""))];
        with_functions(&rows, |cx| assert_eq!(meant(cx, "train", 10), read(expected)));
    }
}

#[test]
fn a_function_of_a_block_is_out_of_reach_outside_it() {
    let block = r#""blockScope":{"line":2,"endLine":6}"#;
    for (line, expected) in [(5, read(3)), (9, UNSAID)] {
        with_functions(&[("train", [1, 20], &calls("helper", line, "")), ("helper", [3, 4], block)], |cx| assert_eq!(meant(cx, "train", line), expected));
    }
}

#[test]
fn a_stated_declaration_is_the_first_function_written_in_its_span() {
    let at = |from: [u32; 2]| calls("helper", 30, &format!(r#""declaredAt":{}"#, span(from[0], 0, from[1], 99)));
    let named = |span: [u32; 2]| {
        let rows = [("helper", [12, 13], ""), ("helper", [10, 11], ""), ("train", [30, 30], &at(span)[..]), ("warm", [4, 5], ""), ("helper", [5, 5], "")];
        with_functions(&rows, |cx| meant(cx, "train", 30))
    };
    assert_eq!(named([10, 14]), stated(10), "the earlier one, though it is listed later");
    assert_eq!(named([5, 5]), stated(5));
    assert_eq!(named([4, 5]), read(10), "what holds it is in the declaration too: the scopes tell it");
    assert_eq!(named([20, 21]), read(10));
    with_functions(&[("helper", [10, 11], ""), ("train", [30, 30], &at([10, 11]))], |cx| assert_eq!(meant(cx, "train", 30), stated(10)));
}

#[test]
fn a_member_of_an_anonymous_instance_is_what_a_declaration_gives_the_name() {
    let around = format!(r#""localTo":{}"#, span(4, 0, 9, 1));
    let bound = calls("helper", 30, &format!(r#""declaredAt":{}"#, span(5, 0, 6, 99)));
    with_methods(&[("train", [30, 30], &bound)], &[("helper", [5, 6], &around)], |cx| assert_eq!(meant(cx, "train", 30), stated(5)));
}

#[test]
fn a_call_inside_one_of_several_is_that_ones_own_name() {
    let own = calls("helper", 12, "");
    let rows = [("train", [1, 40], ""), ("helper", [10, 14], &own[..]), ("helper", [20, 21], "")];
    with_functions(&rows, |cx| assert_eq!(meant(cx, "helper", 12), read(10)));
    let nearer = format!(r#""localTo":{}"#, span(11, 0, 13, 9));
    let rows = [("train", [1, 40], ""), ("helper", [10, 14], &own[..]), ("warm", [11, 13], ""), ("helper", [11, 11], &nearer)];
    with_functions(&rows, |cx| assert_eq!(meant(cx, "helper", 12), read(11), "a callback in it that declares the name again"));
}

#[test]
fn a_line_that_several_share_is_told_by_its_columns() {
    let at = |from: u32, to: u32, more: &str| format!(r#""column":{from},"endColumn":{to}{more}"#);
    let call = |column: u32| format!(",{}", calls("helper", 1, &format!(r#""column":{column}"#)));
    let (one, two) = (at(0, 40, &call(30)), at(50, 90, ""));
    let rows = [("train", [1, 1], &one[..]), ("helper", [1, 1], &at(5, 20, "")), ("warm", [1, 1], &two), ("helper", [1, 1], &at(55, 60, ""))];
    with_functions(&rows, |cx| {
        let nested = cx.nested_definition(cx.site("club.go", "train", 1)).unwrap();
        let Told::Is(nested) = nested else { panic!("nothing is found") };
        assert_eq!(nested.function.of(cx.run.model()).column(cx.run.model()).map(Num::get), Some(5));
    });
}

#[test]
fn the_one_inner_function_reaches_who_calls_its_declarer_or_a_template() {
    let from = |caller: &str, more: &str, inner: &str, outer: &str| {
        let rows = [("useClub", [1, 9], outer), ("helper", [2, 3], inner), (caller, [20, 29], more)];
        with_functions(&rows, |cx| meant(cx, caller, 22))
    };
    let two = list("calls", &[call("helper", 22, ""), call("useClub", 21, "")]);
    let (one, marked) = (calls("helper", 22, ""), calls("helper", 22, r#""fromTemplate":true"#));
    assert_eq!([from("train", &two, "", ""), from("train", &one, "", "")], [handed(2), NONE]);
    assert_eq!([from("<Kit@open@20>", &one, "", ""), from("<train>", &marked, "", "")], [handed(2), NONE]);
    let given = format!(r#"{one},"params":[{{"name":"{{ helper, kit }}"}}]"#);
    assert_eq!(from("train", &given, "", ""), NONE, "nobody who declares it calls the function");
    assert_eq!(from("train", &given, r#""onlyCalled":true"#, ""), NONE);
}

#[test]
fn a_method_that_declares_the_inner_function_is_called_with_its_class() {
    let from = |declarer: &str| {
        let calls = list("calls", &[call("helper", 72, ""), call(declarer, 71, "")]);
        with_file(
            &functions(&[("helper", [12, 13], ""), ("train", [70, 79], &calls)]),
            &[class("Club", [1, 60], &functions(&[("play", [10, 19], "")]), "")],
            |cx| meant(cx, "train", 72),
        )
    };
    assert_eq!([from("play"), from("Club.play")], [NONE, handed(12)]);
}

#[test]
fn a_variable_of_the_callers_own_holds_the_helper_that_a_callback_hands_on() {
    let around = format!(r#""localTo":{}"#, span(4, 0, 9, 1));
    let own = |more: &str| list("calls", &[call("helper", 15, r#""boundLocally":true"#), call("helper", 8, more)]);
    let named = |more: &str| {
        let (calls, inner) = (own(""), format!("{around},{}", calls("helper", 8, more)));
        with_functions(&[("train", [1, 20], &calls[..]), ("helper", [5, 6], &inner)], |cx| meant(cx, "train", 15))
    };
    assert_eq!([named(r#""passed":"argument""#), named("")], [handed(5), NONE]);
}

#[test]
fn a_name_of_an_anonymous_function_alone_leaves_a_class_of_the_name() {
    let around = format!(r#""localTo":{}"#, span(2, 0, 9, 1));
    let rows = [("Kit", [3, 4], &around[..]), ("train", [20, 30], &calls("Kit", 22, ""))];
    with_functions(&rows, |cx| assert_eq!(meant(cx, "train", 22), NONE));
    with_file(&functions(&rows), &[class("Kit", [40, 50], &[], "")], |cx| assert_eq!(meant(cx, "train", 22), UNSAID));
}

#[test]
fn the_class_that_a_function_declares_is_the_name_inside_it() {
    let at = |classes: &[[u32; 2]], rows: &[Row], kind: &str| {
        let classes: Vec<_> = classes.iter().map(|lines| class("Garage", *lines, &functions(&[("park", [lines[0] + 1, lines[0] + 2], "")]), "")).collect();
        let call = calls("Garage", 40, kind);
        with_file(&functions(&[rows, &[("train", [38, 45], &call)]].concat()), &classes, |cx| {
            let site = cx.site("club.go", "train", 40);
            let first = cx.local_class_definition(site);
            assert_eq!(first, cx.local_class_definition(site), "the second answer comes from the cache");
            match first.unwrap() {
                Told::Is(class) => Ok(class.of(cx.run.model()).line),
                Told::Nothing => Err("none"),
                Told::Unsaid => Err("unsaid"),
            }
        })
    };
    assert_eq!(at(&[[5, 9]], &[], ""), Err("unsaid"), "a class of the file and its own method");
    assert_eq!(at(&[[5, 9]], &[("Garage", [5, 9], "")], ""), Err("unsaid"), "the class itself, listed as a function");
    let play = ("play", [4, 10], "");
    assert_eq!(at(&[[5, 9]], &[play], ""), Err("none"), "that of another function");
    assert_eq!([at(&[[5, 9], [50, 55]], &[play], ""), at(&[[5, 9], [50, 55]], &[play], r#""kind":"cross-file""#)], [Ok(50), Err("unsaid")]);
    let around = [play, ("warm", [30, 50], "")];
    assert_eq!([at(&[[32, 34], [5, 9]], &around, ""), at(&[[39, 39], [32, 34]], &around, "")], [Ok(32), Ok(39)], "the innermost around the call");
}

#[test]
fn the_function_of_a_caller_is_the_one_of_its_name_or_the_method() {
    let [train, warm] = [&[2][..], &[9, 40]].map(|lines| list("calls", &lines.iter().map(|line| call("helper", *line, "")).collect::<Vec<_>>()));
    let rows = [("train", [1, 5], &train[..]), ("warm", [6, 7], ""), ("warm", [8, 9], &warm)];
    with_methods(&rows, &[("play", [20, 25], &list("calls", &[call("helper", 21, ""), call("helper", 60, "")]))], |cx| {
        let of = |caller: &str, line: u32, symbol: &str| {
            let site = cx.site("club.go", caller, line);
            cx.find_enclosing_callable(site, cx.name(symbol)).map(|function| lines(cx, function))
        };
        assert_eq!(of("train", 2, "train"), Ok(vec![1]));
        assert_eq!(of("Club.play", 21, "Club.play"), Ok(vec![20]));
        assert_eq!(of("train", 2, "Club.play"), Ok(vec![20]), "another one than the caller has no line");
        assert_eq!(of("train", 2, "warm"), Ok(vec![6]), "the first");
        assert_eq!(of("warm", 9, "warm"), Ok(vec![8]), "the one that holds the call");
        assert_eq!(of("warm", 40, "warm"), Ok(vec![6]), "none holds it");
        assert_eq!(of("Club.play", 60, "Club.play"), Ok(vec![20]), "one method of the name");
        assert_eq!(of("train", 2, "Club.train"), Ok(vec![]));
        assert_eq!(of("train", 2, ".play"), Ok(vec![]));
        let holding = |caller: &str, line: u32| cx.callable_holding(cx.site("club.go", caller, line)).map(|function| lines(cx, function));
        assert_eq!([holding("train", 2), holding("warm", 9), holding("<setup>", 2)], [Ok(vec![1]), Ok(vec![8]), Ok(vec![])]);
    });
}

#[test]
fn of_several_functions_of_a_name_the_innermost_around_the_call_is_the_caller() {
    let at = |column: u32, end: u32| fields(&[&format!(r#""column":{column}"#), &format!(r#""endColumn":{end}"#)]);
    let [one, other] = [at(0, 20), at(21, 40)];
    let rows = [("i", [3, 3], &other[..]), ("i", [3, 3], &one), ("i", [1, 2], ""), ("i", [5, 20], ""), ("i", [6, 8], "")];
    let calls = list("calls", &[r#"{"name":"helper","kind":"internal","line":3,"column":25}"#.to_string()]);
    with_methods(&[&rows[..], &[("train", [30, 31], &calls)]].concat(), &[("play", [40, 42], ""), ("play", [44, 46], "")], |cx| {
        let held = |line: u32, column: Option<u32>, symbol: &str| {
            let symbol = cx.name(symbol);
            let _at = set(&cx.caches.calls.call_at, Some(CallAt { file: cx.file_of("club.go"), symbol, line, column }));
            cx.enclosing_callable(cx.file_of("club.go"), symbol)
                .map(|function| function.map(|function| (function.of(cx.run.model()).line, function.of(cx.run.model()).column(cx.run.model()).map(Num::get))))
        };
        assert_eq!(held(3, Some(25), "i"), Ok(Some((3, Some(21)))));
        assert_eq!(held(3, Some(5), "i"), Ok(Some((3, Some(0)))));
        assert_eq!(held(3, Some(20), "i"), Ok(Some((3, Some(21)))), "between them no function holds it: the first of the list");
        assert_eq!(held(3, None, "i"), Ok(Some((3, Some(21)))), "the last that begins there");
        assert_eq!(held(7, None, "i"), Ok(Some((6, None))));
        assert_eq!(held(12, None, "i"), Ok(Some((5, None))), "around the one that ended");
        assert_eq!(held(45, None, "Club.play"), Ok(Some((44, None))), "an overload");
        assert_eq!(held(43, None, "Club.play"), Ok(Some((40, None))));
    });
}

#[test]
fn a_line_sees_the_locals_of_its_blocks() {
    let whole = r#"{"name":"car","type":"Car"}"#;
    let block = r#"{"name":"car","type":"Van","line":4,"endLine":6}"#;
    let open = r#"{"name":"club","type":"Club","line":5}"#;
    let seen = |locals: &[&str], line: Option<u32>| {
        with_functions(&[("train", [1, 9], &list("localTypes", locals))], |cx| {
            let function = cx.functions_named(cx.file_of("club.go"), cx.name("train")).next().unwrap();
            assert_eq!(cx.has_block_locals(function), locals.len() > 1);
            cx.locals_visible_at(function, line).map(|local| cx.run.text(local.r#type).to_owned()).collect::<Vec<_>>()
        })
    };
    assert_eq!(seen(&[whole], Some(5)), ["Car"]);
    assert_eq!(seen(&[whole, block, open], Some(3)), ["Car"]);
    assert_eq!(seen(&[whole, block, open], Some(4)), ["Van"], "the inner declaration is the name here");
    assert_eq!(seen(&[whole, block, open], Some(5)), ["Van", "Club"]);
    assert_eq!(seen(&[whole, block, open], Some(7)), ["Car", "Club"]);
    assert_eq!(seen(&[whole, block, open], None), ["Car", "Van", "Club"]);
}
