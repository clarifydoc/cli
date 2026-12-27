//! `scope.rs`

use super::*;
use crate::tests::{function, importing, list};
use link_api::Text;

/// The namespaces around the function, and those whose names the file takes.
fn around(stated: &str, files: &[(&str, &str)], symbol: &str) -> [String; 2] {
    with(stated, files, |cx| {
        let joined = |names: &[Text]| names.iter().map(|name| cx.run.texts.get(*name)).collect::<Vec<_>>().join(" ");
        let scope = cx.namespace_scope(cx.file_of("user.x"), cx.name(symbol)).unwrap();
        [joined(&scope.chain), joined(&scope.usings)]
    })
}

#[test]
fn a_function_stands_in_its_namespace_and_those_around_it() {
    let play = |more: &str| list("functions", &[function("play", [1, 4], more)]);
    let chain = |more: &str| around("", &[("user.x", &play(more))], "play")[0].clone();
    assert_eq!(chain(r#""namespace":"league::home""#), "league::home league");
    assert_eq!(chain(r#""scopeNamespace":"cup""#), "cup");
    assert_eq!([chain(r#""namespace":"""#), chain("")], ["", ""]);
}

#[test]
fn a_method_without_a_namespace_stands_in_that_of_its_class() {
    let club = |more: &str| crate::tests::classes(&[crate::tests::class("Club", [1, 9], &[function("play", [2, 3], "")], more)]);
    let chain = |more: &str, symbol: &str| around("", &[("user.x", &club(more))], symbol)[0].clone();
    assert_eq!(chain(r#""namespace":"league""#, "Club.play"), "league");
    assert_eq!(chain(r#""scopeNamespace":"league""#, "Club.play"), "league");
    assert_eq!([chain("", "Club.play"), chain(r#""namespace":"league""#, "Kit.play"), chain(r#""namespace":"league""#, "play")], ["", "", ""]);
}

#[test]
fn a_file_takes_the_names_of_the_namespaces_that_it_and_its_headers_name() {
    let user = importing(&["::league", "kit.x", "cup::Final"]);
    let files = [("user.x", &*user), ("kit.x", &*importing(&["kits"]))];
    assert_eq!(around("", &files, "play")[1], "league cup::Final");
    assert_eq!(around(r#""importsShareScope":true"#, &files, "play")[1], "league cup::Final kits");
    with(r#""importsShareScope":true"#, &files, |cx| {
        let sources = |file| cx.visible_imports(cx.file_of(file)).unwrap().iter().map(|import| cx.run.text(import.source)).collect::<Vec<_>>();
        assert_eq!((sources("user.x"), sources("kit.x")), (vec!["::league", "kit.x", "cup::Final", "kits"], vec!["kits"]));
    });
}
