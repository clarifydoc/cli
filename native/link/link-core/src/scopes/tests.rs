use super::*;
use crate::tests::{with_run, Given};
use crate::Stop;
use model::Model;

const NO_RULE: &str = "";

fn lines(cx: Cx, functions: impl IntoIterator<Item = Id<FunctionInfo>>) -> Vec<u32> {
    functions.into_iter().map(|function| function.of(cx.run.model()).line).collect()
}

/// `path` with these functions; each is its name, its span and whatever else it states.
fn functions(rows: &[(&str, [u32; 2], &str)]) -> String {
    let row = |(name, [line, end], more): &(&str, [u32; 2], &str)| {
        let calls = if more.contains("\"calls\"") { "" } else { r#","calls":[]"# };
        format!(r#"{{"name":"{name}","line":{line},"endLine":{end},"params":[]{calls}{}{more}}}"#, if more.is_empty() { "" } else { "," })
    };
    format!("[{}]", rows.iter().map(row).collect::<Vec<_>>().join(","))
}

fn calls(rows: &[(&str, u32, &str)]) -> String {
    let row = |(name, line, more): &(&str, u32, &str)| {
        let kind = if more.contains("\"kind\"") { "" } else { r#","kind":"internal""# };
        format!(r#"{{"name":"{name}","target":null,"line":{line}{kind}{}{more}}}"#, if more.is_empty() { "" } else { "," })
    };
    format!(r#""calls":[{}]"#, rows.iter().map(row).collect::<Vec<_>>().join(","))
}

fn with_file(holds: &str, test: impl FnOnce(Cx)) {
    with_run(Given { files: &[("club.go", holds)], stated: NO_RULE }, test);
}

fn with_functions(rows: &[(&str, [u32; 2], &str)], test: impl FnOnce(Cx)) {
    with_file(&format!(r#""functions":{}"#, functions(rows)), test);
}

/// The functions with a class `Club`, whose methods they are given as well.
fn with_methods(rows: &[(&str, [u32; 2], &str)], methods: &[(&str, [u32; 2], &str)], test: impl FnOnce(Cx)) {
    let class = format!(r#"{{"name":"Club","extends":null,"implements":[],"methods":{},"line":1,"endLine":90}}"#, functions(methods));
    with_file(&format!(r#""functions":{},"classes":[{class}]"#, functions(rows)), test);
}

fn span(line: u32, column: u32, end_line: u32, end_column: u32) -> String {
    format!(r#"{{"line":{line},"column":{column},"endLine":{end_line},"endColumn":{end_column}}}"#)
}

fn meant(cx: Cx, caller: &str, line: u32) -> Res<Option<(u32, bool)>> {
    let nested = cx.nested_definition(cx.site("club.go", caller, line))?;
    Ok(nested.map(|nested| (nested.function.of(cx.run.model()).line, nested.stated)))
}

fn stop(line: u32) -> Stop {
    Stop::Outside(("symbol-linker", line))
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
    let class = |name: &str, methods: &[(&str, [u32; 2], &str)]| {
        format!(r#"{{"name":"{name}","extends":null,"implements":[],"methods":{},"line":1,"endLine":90}}"#, functions(methods))
    };
    let first = class("Club", &[("play", [20, 21], ""), ("play", [10, 11], "")]);
    let other = class("Garage", &[("play", [30, 31], "")]);
    let second = class("Club", &[("play", [5, 6], ""), ("train", [40, 41], ""), ("train", [38, 39], "")]);
    with_file(&format!(r#""classes":[{first},{other},{second}]"#), |cx| {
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
    let [inside, beside, outside] = [&[("helper", 5, "")][..], &[("helper", 9, "")], &[("helper", 31, ""), ("train", 32, "")]].map(calls);
    let rows = [("train", [1, 20], &inside[..]), ("helper", [2, 3], ""), ("warm", [8, 10], &beside), ("play", [30, 40], &outside), ("helper", [50, 51], "")];
    with_functions(&rows, |cx| {
        assert_eq!(meant(cx, "train", 5), Ok(Some((2, false))));
        assert_eq!(meant(cx, "warm", 9), Err(stop(9461)), "one beside the caller and one of the file");
        assert_eq!(meant(cx, "play", 31), Ok(Some((50, false))), "the inner one is another function's");
        assert_eq!(meant(cx, "play", 32), Ok(None), "no function of that name is inside one");
    });
    with_functions(&rows[..3], |cx| assert_eq!(meant(cx, "warm", 9), Ok(Some((2, false))), "it stands beside the caller"));
}

#[test]
fn the_caller_of_a_method_is_known_by_its_class() {
    let methods = [("play", [10, 30], &calls(&[("helper", 21, "")])[..]), ("play", [2, 5], "")];
    with_methods(&[("helper", [12, 13], ""), ("callback", [20, 22], "")], &methods, |cx| {
        assert_eq!(meant(cx, "Club.play", 21), Ok(Some((12, false))), "inside the caller, though a callback stands between");
        assert_eq!(meant(cx, "Garage.play", 21), Ok(Some((12, false))), "no caller of the name: around the innermost one that holds the call");
    });
}

#[test]
fn two_functions_of_one_name_in_reach_are_a_stop() {
    let call = calls(&[("helper", 9, "")]);
    with_functions(&[("train", [1, 20], &call[..]), ("helper", [2, 3], ""), ("helper", [5, 6], "")], |cx| assert_eq!(meant(cx, "train", 9), Err(stop(9454))));
    let deep = calls(&[("helper", 9, "")]);
    with_functions(&[("train", [1, 20], ""), ("warm", [8, 10], &deep[..]), ("helper", [2, 3], ""), ("helper", [5, 6], "")], |cx| {
        assert_eq!(meant(cx, "warm", 9), Err(stop(9461)))
    });
    with_functions(&[("train", [1, 20], ""), ("helper", [2, 3], ""), ("warm", [30, 31], &call.replace(":9", ":30"))], |cx| {
        assert_eq!(meant(cx, "warm", 30), Err(stop(9471)), "only another function's")
    });
}

#[test]
fn a_function_of_an_anonymous_one_is_seen_from_that_one_alone() {
    let (outer, inner) = (format!(r#""localTo":{}"#, span(2, 0, 20, 1)), format!(r#""localTo":{}"#, span(8, 0, 12, 1)));
    let more = |line: u32, kind: &str| calls(&[("helper", line, kind)]);
    let named = |line: u32, kind: &str, caller: [u32; 2]| {
        let mut meaning = None;
        with_functions(&[("helper", [9, 9], &inner), ("helper", [3, 4], &outer), ("train", caller, &more(line, kind))], |cx| {
            meaning = Some(meant(cx, "train", line))
        });
        meaning.unwrap()
    };
    assert_eq!(named(10, "", [10, 10]), Ok(Some((9, false))), "the later start is the inner scope, wherever it is listed");
    assert_eq!(named(15, "", [15, 15]), Ok(Some((3, false))));
    assert_eq!(named(30, "", [30, 30]), Err(stop(9419)), "out of both");
    assert_eq!(named(10, r#""boundLocally":true"#, [10, 10]), Ok(None));
    assert_eq!(named(10, r#""kind":"cross-file""#, [10, 10]), Ok(None));
}

#[test]
fn of_two_functions_of_one_scope_the_later_is_meant() {
    let around = format!(r#""localTo":{}"#, span(2, 0, 20, 1));
    let block = |line: u32| format!(r#"{around},"blockScope":{{"line":{line},"endLine":20}}"#);
    for (rows, expected) in [([&around, &around], 6), ([&block(5), &block(3)], 4), ([&block(3), &block(5)], 6)] {
        let rows = [("helper", [4, 4], &rows[0][..]), ("helper", [6, 6], rows[1]), ("train", [10, 10], &calls(&[("helper", 10, "")]))];
        with_functions(&rows, |cx| assert_eq!(meant(cx, "train", 10), Ok(Some((expected, false)))));
    }
}

#[test]
fn a_function_of_a_block_is_out_of_reach_outside_it() {
    let block = r#""blockScope":{"line":2,"endLine":6}"#;
    for (line, expected) in [(5, Ok(Some((3, false)))), (9, Err(stop(9419)))] {
        with_functions(&[("train", [1, 20], &calls(&[("helper", line, "")])), ("helper", [3, 4], block)], |cx| assert_eq!(meant(cx, "train", line), expected));
    }
}

#[test]
fn a_stated_declaration_is_the_first_function_written_in_its_span() {
    let stated = |from: [u32; 2]| calls(&[("helper", 30, &format!(r#""declaredAt":{}"#, span(from[0], 0, from[1], 99)))]);
    let named = |span: [u32; 2]| {
        let mut meaning = None;
        let rows = [("helper", [12, 13], ""), ("helper", [10, 11], ""), ("train", [30, 30], &stated(span)[..]), ("warm", [4, 5], ""), ("helper", [5, 5], "")];
        with_functions(&rows, |cx| meaning = Some(meant(cx, "train", 30)));
        meaning.unwrap()
    };
    assert_eq!(named([10, 14]), Ok(Some((10, true))), "the earlier one, though it is listed later");
    assert_eq!(named([5, 5]), Ok(Some((5, true))));
    assert_eq!(named([4, 5]), Err(stop(9373)), "what holds it is in the declaration too");
    assert_eq!(named([20, 21]), Err(stop(9371)));
    with_functions(&[("helper", [10, 11], ""), ("train", [30, 30], &stated([10, 11]))], |cx| assert_eq!(meant(cx, "train", 30), Err(stop(9365))));
}

#[test]
fn a_class_that_a_function_declares_is_a_stop_and_no_other_is() {
    let owned = |functions_given: &[(&str, [u32; 2], &str)], methods: &[(&str, [u32; 2], &str)]| {
        let class = format!(r#"{{"name":"Garage","extends":null,"implements":[],"methods":{},"line":5,"endLine":9}}"#, functions(methods));
        let mut answer = None;
        with_file(&format!(r#""functions":{},"classes":[{class}]"#, functions(functions_given)), |cx| {
            let site = cx.site("club.go", "train", 40);
            answer = Some((cx.local_class_definition(site), cx.local_class_definition(site)));
        });
        let (first, second) = answer.unwrap();
        assert_eq!(first, second, "the second answer comes from the cache");
        first
    };
    let call = ("train", [40, 40], &calls(&[("Garage", 40, "")])[..]);
    assert_eq!(owned(&[call], &[("park", [6, 7], "")]), Ok(()));
    assert_eq!(owned(&[call], &[("park", [4, 20], "")]), Ok(()), "a method of its own");
    assert_eq!(owned(&[call, ("Garage", [5, 9], "")], &[]), Ok(()), "the class itself, listed as a function");
    assert_eq!(owned(&[call, ("play", [4, 10], "")], &[]), Err(stop(9583)));
    assert_eq!(owned(&[call, ("play", [5, 10], "")], &[]), Err(stop(9583)));
}

#[test]
fn the_function_of_a_caller_is_the_one_of_its_name_or_the_method() {
    let call = |line: u32| calls(&[("helper", line, "")]);
    let rows = [("train", [1, 5], &call(2)[..]), ("warm", [6, 7], ""), ("warm", [8, 9], &call(9))];
    with_methods(&rows, &[("play", [20, 25], &calls(&[("helper", 21, ""), ("helper", 60, "")]))], |cx| {
        let of = |caller: &str, line: u32, symbol: &str| {
            let site = cx.site("club.go", caller, line);
            cx.find_enclosing_callable(site, cx.name(symbol)).map(|function| lines(cx, function))
        };
        assert_eq!(of("train", 2, "train"), Ok(vec![1]));
        assert_eq!(of("Club.play", 21, "Club.play"), Ok(vec![20]));
        assert_eq!(of("train", 2, "Club.play"), Ok(vec![20]), "another one than the caller has no line");
        assert_eq!(of("train", 2, "warm"), Ok(vec![6]), "the first");
        assert_eq!(of("warm", 9, "warm"), Err(stop(16140)));
        assert_eq!(of("Club.play", 60, "Club.play"), Err(stop(16152)));
        assert_eq!(of("train", 2, "Club.train"), Ok(vec![]));
        assert_eq!(of("train", 2, ".play"), Ok(vec![]));
        let holding = |caller: &str, line: u32| cx.callable_holding(cx.site("club.go", caller, line)).map(|function| lines(cx, function));
        assert_eq!([holding("train", 2), holding("warm", 9), holding("<setup>", 2)], [Ok(vec![1]), Err(stop(16049)), Ok(vec![])]);
    });
}

#[test]
fn a_line_sees_the_locals_of_its_blocks() {
    let whole = r#"{"name":"car","type":"Car"}"#;
    let block = r#"{"name":"car","type":"Van","line":4,"endLine":6}"#;
    let open = r#"{"name":"club","type":"Club","line":5}"#;
    let seen = |locals: &[&str], line: Option<u32>| {
        let mut types = Vec::new();
        with_functions(&[("train", [1, 9], &format!(r#""localTypes":[{}]"#, locals.join(",")))], |cx| {
            let function = cx.functions_named(cx.file_of("club.go"), cx.name("train")).next().unwrap();
            assert_eq!(cx.has_block_locals(function), locals.len() > 1);
            types = cx.locals_visible_at(function, line).map(|local| cx.run.text(local.r#type).to_owned()).collect();
        });
        types
    };
    assert_eq!(seen(&[whole], Some(5)), ["Car"]);
    assert_eq!(seen(&[whole, block, open], Some(3)), ["Car"]);
    assert_eq!(seen(&[whole, block, open], Some(4)), ["Van"], "the inner declaration is the name here");
    assert_eq!(seen(&[whole, block, open], Some(5)), ["Van", "Club"]);
    assert_eq!(seen(&[whole, block, open], Some(7)), ["Car", "Club"]);
    assert_eq!(seen(&[whole, block, open], None), ["Car", "Van", "Club"]);
}
