//! The locals that a call with type arguments makes.

use crate::tests::{class, classes, fields, function, import, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use model::FileId;

/// `play` of the namespace `league` in `a.cpp` with a local of a type for each of `called`, and the numbers of arguments of its calls.
fn playing(class: &str, called: &[&str], more: &str) -> String {
    let local =
        |called: &&str| format!(r#"{{"name":"kit","type":"{class}"{}}}"#, if called.is_empty() { String::new() } else { format!(r#","calledAs":"{called}""#) });
    let rows: Vec<String> = called.iter().map(local).collect();
    function("play", [1, 9], &fields(&[r#""scopeNamespace":"league","isExported":true"#, &list("localTypes", &rows), more]))
}

fn call(name: &str, count: u32) -> String {
    format!(r#"{{"name":"{name}","line":5,"kind":"internal","argCount":{count}}}"#)
}

/// A function on the line, in the namespace; an empty one is none.
fn of(namespace: &str, name: &str, line: u32, more: &str) -> String {
    let namespace = if namespace.is_empty() { String::new() } else { format!(r#""namespace":"{namespace}""#) };
    function(name, [line, line + 1], &fields(&[r#""isExported":true"#, &namespace, more]))
}

fn holds(functions: &[String]) -> String {
    list("functions", functions)
}

fn asked<const N: usize>(own: String, others: [(&str, String); N], ask: impl FnOnce(Cx)) {
    let stated = fields(&[BY_PATH, r#""importsShareScope":true,"libraryNamespaces":["std"]"#]);
    let mut files = vec![("a.cpp", own.as_str())];
    files.extend(others.iter().map(|(path, holds)| (*path, holds.as_str())));
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &files, ..Given::default() }, ask);
}

fn caller(cx: Cx) -> FileId {
    cx.file_of("a.cpp")
}

/// For each local of `play` whether a call makes it.
fn made(cx: Cx) -> Vec<bool> {
    let (file, model) = (caller(cx), cx.run.model());
    let play = cx.run.analysis(file).functions.of(model)[0];
    play.local_types.unwrap().of(model).iter().map(|local| cx.called_template_local(file, cx.name("play"), local).unwrap()).collect()
}

/// The function that the call names, with its line and what it returns.
fn function_of(cx: Cx, called: &str) -> Option<String> {
    let found = cx.called_template_function(caller(cx), cx.name("play"), cx.run.texts.keep(called)).unwrap()?;
    let returns = cx.rest_of(found.def).return_type.flatten().map_or("", |written| cx.run.texts.get(written));
    Some(format!("{}:{} {returns}", cx.run.path(found.file), found.def.line))
}

#[test]
fn only_a_call_that_reaches_a_function_makes_a_local() {
    let own = |class: &str, called: &[&str]| holds(&[playing(class, called, "")]);
    let others = || {
        let functions =
            holds(&[of("league::codec", "read", 1, ""), of("club", "wash", 3, ""), of("", "fold", 5, ""), of("", "Kit.dry", 7, ""), of("std", "move", 9, "")]);
        let twice = holds(&[of("league", "wear", 1, "")]);
        [("b.cpp", functions), ("c.cpp", twice.clone()), ("d.cpp", twice), ("kit.cpp", classes(&[class("Kit", [1, 2], &[], "")]))]
    };
    let called = [
        "codec::read(cup)",
        "league :: codec\\t::read (cup)",
        "wash(cup)",
        "club::wash(cup",
        "wear(cup)",
        "league::wear(cup)",
        "fold()",
        "Kit.dry()",
        "dry()",
        "std::move(cup)",
    ];
    asked(own("Trophy<int>", &called), others(), |cx| assert_eq!(made(cx), [true, true, false, true, true, true, true, false, false, false]));
    asked(own("Trophy", &["", "read", "codec::read", "1read(cup)", "lost::read(cup)"]), others(), |cx| assert_eq!(made(cx), [false; 5]));
    asked(own("Kit<int>", &["fold()"]), others(), |cx| assert_eq!(made(cx), [false], "a class of the project is made"));
    asked(own("", &["fold()"]), others(), |cx| assert_eq!(made(cx), [false], "it states no type"));
}

#[test]
fn a_using_says_what_a_bare_name_means() {
    let using = |source: &str, names: &str| import(source, &format!(r#""specifiers":[{names}]"#));
    let own = |imported: &[String]| fields(&[&holds(&[playing("Trophy", &["wear(cup)", "fold()"], "")]), &list("imports", imported)]);
    let others = || {
        let twice = holds(&[of("club", "wear", 1, ""), of("", "fold", 5, "")]);
        [("b.cpp", twice.clone()), ("c.cpp", twice)]
    };
    asked(own(&[]), others(), |cx| assert_eq!(made(cx), [false, true]));
    asked(own(&[using("club", r#""club""#)]), others(), |cx| assert_eq!(made(cx), [true, true], "the namespace is open"));
    asked(own(&[using("lost::fold", r#""fold""#)]), others(), |cx| assert_eq!(made(cx), [false, false], "`fold` is the one that is brought and not found"));
}

#[test]
fn a_call_is_of_the_overload_that_takes_its_arguments() {
    let overload = |line, class: &str, params: &str| of("league", "pick", line, &format!(r#""returnType":"{class}","params":[{params}]"#));
    let two = || [("b.cpp", holds(&[overload(1, "Club", r#"{"name":"a"}"#), overload(4, "Garage", r#"{"name":"a"},{"name":"b"}"#)]))];
    let own = |rows: &[String]| holds(&[playing("Trophy", &["pick(1)"], &list("calls", rows))]);
    asked(own(&[call("pick", 1)]), two(), |cx| {
        assert_eq!([function_of(cx, "pick(1)"), function_of(cx, "league::pick(1)")], [Some("b.cpp:1 Club".into()), Some("b.cpp:1 Club".into())]);
        assert_eq!(function_of(cx, "pick(1, 2)"), Some("b.cpp:4 ".into()), "no call of the caller passes two");
        assert_eq!([function_of(cx, "lost(1)"), function_of(cx, "pick")], [None, None]);
    });
    asked(own(&[call("pick", 1), call("league.pick", 2).replace("\"line\"", r#""receiverType":"league","line""#)]), two(), |cx| {
        assert_eq!([function_of(cx, "pick(1, 2)"), function_of(cx, "pick(1)")], [Some("b.cpp:4 Garage".into()), Some("b.cpp:1 Club".into())]);
        assert_eq!(function_of(cx, "pick(1"), Some("b.cpp:4 ".into()), "the text does not show how many");
    });
    // The number decides between the files as well.
    let files = [("b.cpp", holds(&[overload(1, "Club", r#"{"name":"a"}"#)])), ("c.cpp", holds(&[overload(4, "Garage", r#"{"name":"a"},{"name":"b"}"#)]))];
    asked(own(&[call("pick", 2)]), files.clone(), |cx| assert_eq!(function_of(cx, "league::pick(1, 2)"), Some("c.cpp:4 Garage".into())));
    asked(own(&[]), files, |cx| assert_eq!(function_of(cx, "league::pick(1, 2)"), None, "the caller has no such call"));
}

#[test]
fn a_local_that_a_call_makes_is_read_from_the_call() {
    let view = |called: &[&str], reaches: &str| {
        let mut read = None;
        asked(holds(&[playing("Trophy", called, "")]), [("b.cpp", holds(&[of("league", reaches, 1, "")]))], |cx| {
            let file = caller(cx);
            let play = cx.run.analysis(file).functions.of(cx.run.model())[0];
            let made = cx.called_template_view(file, cx.name("play"), &play).unwrap();
            read = made.map(|made| made.iter().map(|call| call.map(|call| cx.run.texts.get(call).to_owned())).collect::<Vec<_>>());
        });
        read
    };
    assert_eq!(view(&["", "pick(1)", "lost(1)"], "pick"), Some(vec![None, Some("pick(1)".into()), None]));
    assert_eq!(view(&["", "pick(1)"], "wash"), None, "no call makes one");
    assert_eq!(view(&[], "pick"), None);
}
