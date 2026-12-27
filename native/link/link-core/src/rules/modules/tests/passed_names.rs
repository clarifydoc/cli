use crate::rules::modules::passed_names::{called_by_name, returned_as};
use crate::tests::{call, calls, class, classes, fields, function, import, list, stop, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Res;

#[test]
fn a_function_returns_a_name_under_a_key() {
    let kept = r#""passed":"return","returnedAs":"draw""#;
    let rows =
        [call("warm", 2, r#""passed":"argument","returnedAs":"draw""#), call("cool", 3, r#""passed":"return""#), call("play", 4, kept), call("rest", 5, kept)];
    let holds = list("functions", &[function("useCup", [1, 9], &list("calls", &rows))]);
    with_run(Given { files: &[("a.go", &holds)], ..Given::default() }, |cx| {
        let model = cx.run.model();
        let cup = &cx.run.analysis(cx.file_of("a.go")).functions.of(model)[0];
        let of = |key: &str| returned_as(model, cup, cx.name(key)).map(|call| call.line);
        assert_eq!([of("draw"), of("warm"), of("cool")], [Some(4), None, None], "the first that the function returns under it");
    });
}

#[test]
fn a_call_by_a_plain_name_has_no_argument_and_no_path() {
    let of = ["useCup()", "$cup2()", "_c()", "useCup", "useCup(1)", "league.useCup()", "2cup()", "()", "cup()()", "k\u{fc}che()"].map(called_by_name);
    assert_eq!(of, [Some("useCup"), Some("$cup2"), Some("_c"), None, None, None, None, None, None, None]);
}

/// What the name on line 5 of `play` in `a.go` hands on, where `b.go` holds that: `file symbol:line strategy relation`.
fn handed_on(stated: &str, play: &str, holds: &str) -> Res<Option<String>> {
    let stated = fields(&[BY_PATH, stated]);
    let files = [("a.go", play), ("b.go", holds)];
    with_run(Given { hooks: &PATH_HOOKS, stated: &stated, files: &files, ..Given::default() }, |cx| {
        let link = cx.passed_name_link(cx.site("a.go", "play", 5), 0)?;
        Ok(link.map(|link| {
            let target = (cx.run.path(link.target_file), cx.run.texts.get(link.target_symbol), link.target_line);
            assert_eq!((link.source_line, link.source_file), (5, cx.file_of("a.go")));
            format!("{} {}:{} {:?} {:?}", target.0, target.1, target.2, link.strategy, link.relation)
        }))
    })
}

fn said(link: &str) -> Res<Option<String>> {
    Ok(Some(link.to_owned()))
}

const HANDED_ON: &str = r#""passed":"argument""#;

/// `play` of `a.go`, which hands on `name`, beside what else the file holds.
fn playing(name: &str, more: &str, functions: &[String], held: &[String]) -> String {
    let play = [function("play", [1, 9], &calls(name, 5, &fields(&[HANDED_ON, more])))];
    fields(&[&list("functions", &[&play, functions].concat()), &classes(held)])
}

#[test]
fn a_name_hands_on_what_can_run() {
    let of = |stated: &str, functions: &[String], held: &[String]| handed_on(stated, &playing("warm", "", functions, held), "");
    assert_eq!(of("", &[function("warm", [11, 12], "")], &[]), said("a.go warm:11 Direct Passes"));
    assert_eq!(of("", &[], &[class("warm", [11, 12], &[], "")]), said("a.go warm:11 Direct Passes"), "a class is built by it");
    let no_class = r#""passedNameIsNoClass":true"#;
    assert_eq!(of(no_class, &[], &[class("warm", [11, 12], &[], "")]), stop(12197), "there the name is that of the type");
    assert_eq!(of(no_class, &[function("warm", [11, 12], "")], &[]), said("a.go warm:11 Direct Passes"));
}

/// `play` of `a.go`, which got `name` out of what `useClub` of `b.go` gave.
fn of_factory(name: &str, member: &str) -> String {
    let more = fields(&[r#""kind":"cross-file","target":"b.go","via":"useClub""#, member]);
    let imports = list("imports", &[import("b.go", r#""specifiers":["useClub"]"#)]);
    fields(&[&list("functions", &[function("play", [1, 9], &list("calls", &[call(name, 5, &fields(&[HANDED_ON, &more]))]))]), &imports])
}

/// `useClub` of `b.go` with these calls, and what else that file holds.
fn factory(rows: &[String], more: &str, functions: &[String]) -> String {
    let made = [function("useClub", [1, 9], &fields(&[&list("calls", rows), more]))];
    list("functions", &[&made, functions].concat())
}

const LATEST: &str = r#""member":"latest""#;

#[test]
fn a_name_out_of_a_factory_is_what_that_returns_under_it() {
    let returned = |name: &str, key: &str| call(name, 8, &format!(r#""passed":"return","returnedAs":"{key}""#));
    let load = [function("loadLatest", [11, 12], "")];
    let holds = factory(&[returned("loadLatest", "latest")], "", &load);
    assert_eq!(handed_on("", &of_factory("latest", LATEST), &holds), said("b.go loadLatest:11 FactoryVia Passes"));
    let other = factory(&[returned("loadLatest", "first")], "", &load);
    assert_eq!(handed_on("", &of_factory("latest", LATEST), &other), Ok(None), "a value is no function");
    assert_eq!(handed_on("", &of_factory("latest.page", LATEST), &holds), Ok(None), "nor is a member that is read of it");
    assert_eq!(handed_on("", &of_factory("club", ""), &holds), said("b.go useClub:1 FactoryVia Passes"), "all of the result");
    assert_eq!(handed_on("", &of_factory("club.latest", ""), &holds), Ok(None), "a part of it");
}

/// What `useClub` of `b.go` hands on as `latest` out of what it spreads, a local for each of these: its name and what it is given.
fn spread(locals: &[(&str, &str)], calls: &[String], functions: &[String]) -> Option<String> {
    let rows: Vec<_> = locals.iter().map(|(name, from)| format!(r#"{{"name":"{name}","type":"","line":2,"from":"{from}"}}"#)).collect();
    let names = r#""returnedSpreads":["crud","rest"]"#;
    let holds = factory(calls, &fields(&[names, &list("localTypes", &rows)]), functions);
    with_run(Given { files: &[("b.go", &holds)], ..Given::default() }, |cx| {
        let hit = cx.spread_member(cx.file_of("b.go"), cx.name("useClub"), cx.name("latest"), 0).unwrap()?;
        Some(format!("{}:{}", cx.run.texts.get(hit.symbol), hit.line))
    })
}

#[test]
fn a_factory_hands_on_what_another_one_gave_it() {
    let calls = [call("useCrud", 2, ""), call("useRest", 3, "")];
    let latest = function("latest", [22, 23], "");
    let crud = [function("useCrud", [21, 29], ""), latest.clone(), function("useRest", [41, 49], "")];
    let one = [("crud", "useCrud()")];
    assert_eq!(spread(&one, &calls, &crud), Some("latest:22".to_owned()), "a function inside of it");
    assert_eq!(spread(&[("crud", "useCrud(1)")], &calls, &crud), None, "a call that says more");
    assert_eq!(spread(&[one[0], one[0]], &calls, &crud), None, "it is given twice");
    assert_eq!(spread(&one, &[call("useCrud", 2, HANDED_ON)], &crud), None, "it is not called");
    assert_eq!(spread(&one, &calls, &[crud[0].clone(), function("latest", [32, 33], "")]), None, "one beside it");
    let returned = list("calls", &[call("load", 25, r#""passed":"return","returnedAs":"latest""#)]);
    let load = [function("useCrud", [21, 29], &returned), latest.clone(), function("load", [31, 32], ""), function("useRest", [41, 49], "")];
    assert_eq!(spread(&one, &calls, &load), Some("load:31".to_owned()), "what it returns under the name goes first");
    let both = [one[0], ("rest", "useRest()")];
    assert_eq!(spread(&both, &calls, &load), Some("load:31".to_owned()), "only one of them has it");
    let of_rest = [load[0].clone(), load[2].clone(), function("useRest", [41, 49], ""), function("latest", [42, 43], "")];
    assert_eq!(spread(&both, &calls, &of_rest), None, "both have it");
}

#[test]
fn what_it_was_given_may_be_spread_in_its_turn() {
    let crud = r#""returnedSpreads":["base"],"localTypes":[{"name":"base","type":"","line":22,"from":"useBase()"}]"#;
    let inner =
        [function("useCrud", [21, 29], &fields(&[crud, &calls("useBase", 22, "")])), function("useBase", [41, 49], ""), function("latest", [42, 43], "")];
    assert_eq!(spread(&[("crud", "useCrud()")], &[call("useCrud", 2, "")], &inner), Some("latest:42".to_owned()));
}
