//! The calls that a link stands for.

use super::*;
use crate::tail::overloads::{CallSite, Choice};
use crate::tests::{call, class, classes, fields, function, functions, list, locals, method, params, typed, typed_with};

const CLUB: &str = "src/club.go";
const TIES: &str = r#""calls":{"uncountedCallsTie":true,"strictArity":true,"has":{}}"#;

/// The functions `play` and `rest` of the first file with these calls, and two that are called.
fn calling(play: &[String], rest: &[String]) -> String {
    functions(&[
        function("play", [1, 9], &list("calls", play)),
        function("rest", [11, 19], &list("calls", rest)),
        function("pass", [21, 21], &params(&[typed("to", "int")])),
        function("pass", [22, 22], &params(&[typed("to", "int"), typed("by", "int")])),
    ])
}

fn asked<T>(loaded: &str, holds: &str, ask: impl FnOnce(&Picking) -> T) -> T {
    picking(stating(loaded, &[(CLUB, holds)]), ask)
}

/// Each site as the columns of its calls: `4,9`.
fn columns(sites: &[std::rc::Rc<CallSite>]) -> Vec<String> {
    let shown = |column: &Option<u32>| column.map_or("?".to_owned(), |column| column.to_string());
    sites.iter().map(|site| site.columns.iter().map(shown).collect::<Vec<_>>().join(",")).collect()
}

fn at(column: u32, count: u32, more: &str) -> String {
    call("pass", 5, &fields(&[&format!(r#""column":{column},"argCount":{count}"#), more]))
}

#[test]
fn calls_of_a_function_that_pass_the_same_are_one_site() {
    let other = r#""argKinds":["int"]"#;
    let play = [at(4, 1, ""), at(9, 1, ""), at(14, 1, other), at(19, 2, "")];
    asked("", &calling(&play, &[]), |picking| {
        let sites_of = |call| columns(&picking.sites_of_link(link_of(picking, 0, call)).unwrap());
        let file = picking.cx.file_of(CLUB);
        let at_line = |line, name: &str| columns(&picking.sites_at(file, line, picking.cx.name(name)).unwrap());
        assert_eq!(at_line(5, "pass"), ["4,9", "14", "19"]);
        assert!(at_line(6, "pass").is_empty() && at_line(5, "shoot").is_empty());
        assert_eq!([0, 1, 2, 3].map(sites_of), [["4,9"], ["4,9"], ["14"], ["19"]]);
        // A link that knows no call stands for all of its line.
        assert_eq!(columns(&picking.sites_of_link(link_on(picking, 5, "pass")).unwrap()), ["4,9", "14", "19"]);
        assert_eq!(columns(&picking.sites_of_link(link_on(picking, 7, "pass")).unwrap()), Vec::<String>::new());
        assert_eq!(*picking.columns_at(file, 5, picking.cx.name("pass")).unwrap(), [4, 9, 14, 19]);
        assert!(picking.columns_at(file, 6, picking.cx.name("pass")).unwrap().is_empty());
    });
}

#[test]
fn what_a_call_passes_is_all_that_it_states_of_its_arguments() {
    let kinds = |kinds: &str| format!(r#""argKinds":[{kinds}]"#);
    let from = |more: &str| format!(r#""argFrom":[{{"at":0{more}}}]"#);
    let apart = [
        [String::new(), kinds("")],
        [kinds(r#""int""#), kinds(r#""long""#)],
        [from(""), from(r#","element":true"#)],
        [from(r#","argTypes":["int"]"#), from(r#","argTypes":["long"]"#)],
        [r#""argLabels":["to"]"#.into(), r#""argLabels":["by"]"#.into()],
        [r#""trailingClosure":true"#.into(), String::new()],
        [r#""templateArgs":["int"]"#.into(), r#""templateArgs":["long"]"#.into()],
        [r#""reboundArgs":[0]"#.into(), r#""reboundArgs":[1]"#.into()],
        [r#""argLists":2"#.into(), String::new()],
        [r#""passesContext":true"#.into(), String::new()],
    ];
    let sites = |[one, other]: [&str; 2]| {
        asked("", &calling(&[at(4, 1, one), at(9, 1, other)], &[]), |picking| {
            picking.sites_at(picking.cx.file_of(CLUB), 5, picking.cx.name("pass")).unwrap().len()
        })
    };
    for [one, other] in &apart {
        assert_eq!([sites([one, other]), sites([one, one]), sites([other, other])], [2, 1, 1], "{one} and {other}");
    }
    // The kinds are held against each other as one text.
    assert_eq!(sites([&kinds(r#""(int,int)","int""#), &kinds(r#""(int","int),int""#)]), 1);
}

#[test]
fn a_call_that_another_function_makes_too_has_a_site_of_its_own() {
    // The second function is read out of the first, on the same line.
    asked("", &calling(&[at(4, 1, "")], &[at(6, 1, "")]), |picking| {
        assert_eq!(columns(&picking.sites_at(picking.cx.file_of(CLUB), 5, picking.cx.name("pass")).unwrap()), ["4"]);
        let own = picking.sites_of_link(link_of(picking, 1, 0)).unwrap();
        assert_eq!((columns(&own), own.len()), (vec!["6".to_owned()], 1));
    });
}

#[test]
fn a_call_without_a_count_stands_with_the_counted_one_at_its_column() {
    let uncounted = |column: u32, more: &str| call("pass", 5, &fields(&[&format!(r#""column":{column}"#), more]));
    let play = [at(4, 1, ""), at(9, 2, ""), uncounted(9, ""), uncounted(14, ""), uncounted(15, r#""read":true"#), uncounted(16, r#""handed":{}"#)];
    let sites = |loaded: &str| {
        asked(loaded, &calling(&play, &[]), |picking| [2, 3, 4, 5].map(|call| columns(&picking.sites_of_link(link_of(picking, 0, call)).unwrap()).join(" ")))
    };
    assert_eq!(sites(""), ["9", "4 9", "4 9", ""]);
    // It may mean any overload, where the language says so: nothing is counted for it. The read of a member is no such call.
    assert_eq!(sites(TIES), ["9", "", "4 9", ""]);
}

#[test]
fn a_count_that_was_read_off_the_text_gives_way_to_the_exact_one_at_its_column() {
    let near = r#""argCountApproximate":true"#;
    let play = [at(4, 1, ""), at(9, 2, "")];
    asked("", &calling(&play, &[at(9, 1, near), at(14, 3, near)]), |picking| {
        let sites_of = |call| columns(&picking.sites_of_link(link_of(picking, 1, call)).unwrap());
        assert_eq!([sites_of(0), sites_of(1)], [["9"], ["14"]]);
        assert_eq!(picking.sites_of_link(link_of(picking, 1, 0)).unwrap()[0].function, picking.cx.run.files()[0].functions.ids().next().unwrap());
    });
}

/// A link onto a call of the first file whose source is the route.
fn of_route(picking: &Picking, function: u32, call: u32, route: &str) -> LinkId {
    let link = link_of(picking, function, call);
    let symbol = picking.cx.name(route);
    picking.change(link, |link| link.source_symbol = symbol);
    link
}

#[test]
fn a_second_reading_of_a_call_is_found_by_its_column_or_by_what_it_passes() {
    let bare = |count: u32| call("pass", 5, &format!(r#""argCount":{count}"#));
    let play = [at(4, 1, ""), at(9, 2, ""), bare(2), bare(3), call("pass", 5, "")];
    let route = "route:GET /clubs";
    asked("", &calling(&play, &[]), |picking| {
        let sites_of = |call| columns(&picking.sites_of_link(of_route(picking, 0, call, route)).unwrap());
        // The one without a column passes what the call at column 9 passes, and is no site beside it.
        assert_eq!([sites_of(0), sites_of(1), sites_of(2)], [vec!["4"], vec!["9,?"], vec!["9,?"]]);
        assert_eq!([sites_of(3), sites_of(4)], [vec!["?"], vec!["4", "9,?", "?"]]);
    });
}

#[test]
fn a_reference_is_known_with_what_runs_it() {
    let handed = |column: u32| call("pass", 5, &format!(r#""column":{column},"handed":{{}}"#));
    let play = [handed(4), handed(9), at(14, 1, ""), call("pass", 6, "")];
    let of_locals = locals(&[typed("cup", "Cup"), typed_with("lap", "Lap", r#""line":7,"endLine":8"#)]);
    let holds = functions(&[function("play", [1, 9], &fields(&[&list("calls", &play), &of_locals])), method("pass", 21), method("pass", 22)]);
    asked("", &holds, |picking| {
        let of = |link| columns(&picking.references_at(link).unwrap());
        assert_eq!([of(link_of(picking, 0, 0)), of(link_of(picking, 0, 1)), of(link_of(picking, 0, 2))], [vec!["4"], vec!["9"], vec![]]);
        assert_eq!([of(link_on(picking, 5, "pass")), of(link_of(picking, 0, 3))], [vec!["4", "9"], vec![]]);
        assert_eq!(of(of_route(picking, 0, 0, "route:GET /clubs")), ["4", "9"]);
        let first = &picking.references_at(link_of(picking, 0, 0)).unwrap()[0];
        assert_eq!((first.locals.len(), first.reading != 0, first.whole.is_none()), (1, true, true));
    });
}

#[test]
fn a_call_sees_the_locals_of_its_blocks_and_knows_the_others() {
    let own = locals(&[typed("cup", "Cup"), typed_with("lap", "Lap", r#""line":4,"endLine":6"#), typed_with("goal", "Goal", r#""line":7,"endLine":8"#)]);
    let play = [at(4, 1, ""), at(9, 1, r#""argKinds":["int"]"#), call("pass", 2, r#""argCount":1"#)];
    let unseen = locals(&[typed("cup", "Cup")]);
    let holds = functions(&[
        function("play", [1, 9], &fields(&[&list("calls", &play), &own])),
        function("rest", [11, 19], &fields(&[&list("calls", &[call("pass", 12, r#""argCount":1"#)]), &unseen])),
        method("pass", 21),
        method("pass", 22),
    ]);
    asked("", &holds, |picking| {
        let model = picking.cx.run.model();
        let site = |line| picking.sites_at(picking.cx.file_of(CLUB), line, picking.cx.name("pass")).unwrap()[0].clone();
        let seen = |line| site(line).locals.iter().map(|seen| picking.cx.run.text(seen.local.name).to_owned()).collect::<Vec<_>>();
        assert_eq!([seen(5), seen(2), seen(12)], [vec!["cup", "lap"], vec!["cup"], vec!["cup"]]);
        assert_eq!(site(5).whole.as_ref().map(|all| all.len()), Some(3));
        assert_eq!((site(12).whole.is_none(), site(12).reading, site(12).arg_count(model)), (true, 0, Some(1)));
        // Each copy of the caller is another reading of it.
        let two = picking.sites_at(picking.cx.file_of(CLUB), 5, picking.cx.name("pass")).unwrap();
        assert!(two.len() == 2 && two[0].reading != two[1].reading && two[0].number != two[1].number);
    });
}

#[test]
fn the_written_scope_of_a_line_is_the_one_that_all_of_its_calls_write() {
    let scoped = |line: u32, column: u32, scope: &str| call("pass", line, &fields(&[&format!(r#""column":{column},"argCount":1"#), scope]));
    let global = r#""globalScope":true"#;
    let play = [
        scoped(4, 1, r#""namespaceQualified":"cup""#),
        scoped(4, 9, r#""namespaceQualified":"cup""#),
        scoped(5, 1, ""),
        scoped(5, 9, global),
        scoped(5, 14, ""),
        scoped(6, 1, r#""read":true"#),
        scoped(7, 1, r#""receiverType":"Club""#),
        scoped(7, 9, r#""receiverType":"Cup""#),
    ];
    asked("", &calling(&play, &[]), |picking| {
        let model = picking.cx.run.model();
        let of = |link| picking.call_with_scope(link).unwrap().map(|call| call.of(model).column.map(model::Num::get).unwrap());
        assert_eq!([4, 5, 6, 7, 8].map(|line| of(link_on(picking, line, "pass"))), [Some(1), None, None, None, None]);
        // The link that knows its call asks no other.
        assert_eq!([1, 3, 5].map(|call| of(link_of(picking, 0, call))), [Some(9), Some(9), Some(1)]);
        assert_eq!(of(of_route(picking, 0, 3, "route:GET /clubs")), None);
    });
}

#[test]
fn a_call_whose_arguments_cannot_be_counted_ties_all_overloads() {
    let near = |line: u32, count: u32| call("pass", line, &format!(r#""argCount":{count},"argCountApproximate":true"#));
    let play = [call("pass", 4, ""), near(5, 2), near(6, 7), at(4, 7, ""), call("pass", 7, r#""read":true"#)];
    let tie = |loaded: &str, only: Option<usize>| {
        asked(loaded, &calling(&play, &[]), |picking| {
            let group = picking.group(picking.cx.file_of(CLUB), picking.cx.name("pass")).unwrap();
            let list = &group[..only.unwrap_or(group.len())];
            [4, 5, 6, 7, 8].map(|line| match picking.uncounted_tie(list, link_on(picking, line, "pass")).unwrap() {
                Some(Choice::Tie { lines, .. }) => lines.len(),
                Some(_) => panic!("a tie"),
                None => 0,
            })
        })
    };
    // On line 5 one call is counted exactly, which no overload takes: what it means is another question.
    assert_eq!(tie(TIES, None), [2, 0, 2, 0, 0]);
    assert_eq!(tie(TIES, Some(1)), [0; 5]);
    assert_eq!(tie("", None), [0; 5]);
}

#[test]
fn a_call_of_a_route_is_typed_by_what_the_route_binds() {
    let own = locals(&[typed("cup", "Cup"), typed("lap", "Lap")]);
    let route =
        |line: u32, of: &str| format!(r#"{{"httpMethod":"GET","path":"/clubs","kind":"api","handler":null,"line":{line},{}}}"#, locals(&[typed("cup", of)]));
    let holds = fields(&[
        &functions(&[function("play", [1, 9], &fields(&[&list("calls", &[at(4, 1, "")]), &own])), method("pass", 21), method("pass", 22)]),
        &list("routes", &[route(3, "Goal"), route(4, "Player"), route(2, "Club"), route(6, "Lap")]),
    ]);
    asked("", &holds, |picking| {
        let texts = &picking.cx.run.texts;
        let typed = |route: &str| {
            let link = of_route(picking, 0, 0, route);
            let site = picking.sites_of_link(link).unwrap()[0].clone();
            let of = picking.route_site(&site, link).unwrap();
            let types = of.locals.iter().map(|seen| picking.cx.run.text(seen.local.r#type).to_owned()).collect::<Vec<_>>();
            (types.join(" "), of.typing.map(|typing| texts.get(typing).to_owned()), of.number != site.number, of.reading != site.reading)
        };
        assert_eq!(typed("route:GET /clubs"), ("Player Lap".into(), Some("play".into()), true, true));
        assert_eq!(typed("route:GET /cups"), ("Cup Lap".into(), None, false, false));
        assert_eq!(typed("play"), ("Cup Lap".into(), None, false, false));
    });
    // Outside every function the route types nothing.
    let alone = fields(&[
        &functions(&[function("play", [5, 9], &list("calls", &[at(4, 1, "")])), method("pass", 21), method("pass", 22)]),
        &list("routes", &[route(5, "Goal")]),
    ]);
    asked("", &alone, |picking| {
        let link = of_route(picking, 0, 0, "route:GET /clubs");
        let site = picking.sites_of_link(link).unwrap()[0].clone();
        assert_eq!(picking.route_site(&site, link).unwrap().number, site.number);
    });
}

#[test]
fn the_calls_of_a_method_are_those_of_its_class() {
    let holds = fields(&[
        &functions(&[method("pass", 21), method("pass", 22)]),
        &classes(&[class("Club", [1, 9], &[function("play", [2, 8], &list("calls", &[at(4, 1, "")]))], "")]),
    ]);
    asked("", &holds, |picking| {
        let sites = picking.sites_at(picking.cx.file_of(CLUB), 5, picking.cx.name("pass")).unwrap();
        assert_eq!(sites[0].class.map(|class| picking.cx.run.class_name(class)), Some(picking.cx.name("Club")));
    });
}
