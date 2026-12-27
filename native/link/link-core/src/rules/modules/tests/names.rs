//! The names of a file's functions.

use crate::tests::{class, classes, fields, function, list, with_run, Given};
use crate::Cx;
use link_api::Text;

const GETTER: &str = r#""getter":true"#;

fn text<'r>(cx: Cx<'r, '_>, texts: impl IntoIterator<Item = Text>) -> Vec<&'r str> {
    let mut texts: Vec<&str> = texts.into_iter().map(|text| cx.run.texts.get(text)).collect();
    texts.sort_unstable();
    texts
}

#[test]
fn a_file_has_the_names_of_its_functions_and_what_stands_before_their_points() {
    let holds = list("functions", &["wash", "kit.home.fold", "wash"].map(|name| function(name, [1, 1], "")));
    with_run(Given { files: &[("a.go", &holds), ("b.go", "")], ..Given::default() }, |cx| {
        let index = cx.function_name_index(cx.file_of("a.go")).unwrap();
        assert_eq!((index.count, text(cx, index.names.iter().copied())), (3, vec!["kit.home.fold", "wash"]));
        assert_eq!(text(cx, index.prefixes.iter().copied()), ["kit", "kit.home"]);
        assert_eq!(cx.function_name_index(cx.file_of("b.go")).unwrap().count, 0);
    });
}

#[test]
fn an_accessor_is_known_by_its_name_without_its_class() {
    let club = class("Club", [1, 9], &[function("size", [2, 2], GETTER), function("sign", [3, 3], "")], "");
    let holds = fields(&[&list("functions", &[function("Match.score", [20, 21], GETTER), function("kick", [22, 23], "")]), &classes(&[club])]);
    with_run(Given { files: &[("a.go", &holds)], ..Given::default() }, |cx| {
        assert_eq!(text(cx, cx.getter_names().iter().copied()), ["score", "size"]);
    });
}

#[test]
fn a_symbol_can_be_called_where_the_file_declares_a_function_a_method_or_a_class_of_it() {
    let club = class("League.Club", [1, 9], &[function("sign", [2, 2], "")], "");
    let holds = fields(&[&list("functions", &[function("kick", [20, 21], "")]), &classes(&[club])]);
    let component = list("exports", &[r#"{"name":"default","kind":"default","line":1}"#]);
    with_run(Given { files: &[("a.go", &holds), ("b.go", &component)], ..Given::default() }, |cx| {
        let is = |file: &str, name: &str| cx.is_callable_symbol(cx.file_of(file), cx.name(name));
        assert_eq!(["kick", "League.Club", "League.Club.sign"].map(|name| is("a.go", name)), [true; 3]);
        assert_eq!(["squad", "League", "League.Club.leave", "Club.sign", "default"].map(|name| is("a.go", name)), [false; 5]);
        assert!(is("b.go", "default"), "a component file has nothing else");
    });
}
