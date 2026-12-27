use crate::calls::NamespaceCall;
use crate::tests::{borrowed, class, classes, fields, function, importing, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::{Cx, Told};
use model::Language;

fn alias(name: &str, target: &str, line: u32, more: &str) -> String {
    format!(r#"{{"name":"{name}","target":"{target}","line":{line}{more}}}"#)
}

fn aliases(rows: &[String]) -> String {
    list("namespaceAliases", rows)
}

const SHARED: &str = r#""importsShareScope":true"#;

fn in_cpp(files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    let stated = fields(&[BY_PATH, SHARED]);
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files, ..Given::default() }, ask);
}

/// The path behind the alias and the depth, for a call on a line of `a.cpp` in a namespace.
fn asked<'r>(cx: Cx<'r, '_>, path: &str, line: u32, around: Option<&str>) -> Told<(&'r str, u32)> {
    let call = NamespaceCall { line, arg_count: None, approximate: false };
    match cx.aliased_qualifier(cx.file_of("a.cpp"), call, cx.name(path), around.map(|around| cx.name(around))).unwrap() {
        Told::Is((path, depth)) => Told::Is((cx.run.texts.get(path), depth)),
        Told::Nothing => Told::Nothing,
        Told::Unsaid => Told::Unsaid,
    }
}

#[test]
fn the_latest_alias_before_the_call_is_the_one_it_sees() {
    let rows = [
        alias("kits", "league::home", 1, ""),
        alias("kits", "::league::away", 5, ""),
        alias("kits", "league::third", 7, r#","endLine":9"#),
        alias("cup", "draw", 2, r#","declaredIn":"league::stage""#),
    ];
    in_cpp(&[("a.cpp", &aliases(&rows))], |cx| {
        assert_eq!(asked(cx, "kits::wash", 3, None), Told::Is(("league::home::wash", 0)));
        assert_eq!(asked(cx, "kits::dry::fold", 6, None), Told::Is(("league::away::dry::fold", 0)), "a target from the top loses its mark");
        assert_eq!(asked(cx, "kits::wash", 8, None), Told::Is(("league::third::wash", u32::MAX)));
        assert_eq!(asked(cx, "kits::wash", 10, None), Told::Is(("league::away::wash", 0)), "the block has ended");
        assert_eq!(asked(cx, "cup::open", 10, Some("league::stage")), Told::Is(("draw::open", 2)));
        assert_eq!(asked(cx, "cup::open", 10, Some("league::stage::knockout")), Told::Is(("draw::open", 2)));
        assert_eq!([Some("league::stages"), Some("league"), None].map(|around| asked(cx, "cup::open", 10, around)), [Told::Unsaid; 3]);
        assert_eq!([asked(cx, "never::open", 10, None), asked(cx, "cup::open", 1, Some("league::stage"))], [Told::Unsaid; 2]);
    });
}

#[test]
fn an_alias_of_an_included_file_counts_where_the_file_has_none() {
    let files = [
        ("a.cpp", fields(&[&importing(&["b.h"]), &aliases(&[alias("own", "league", 1, "")])])),
        (
            "b.h",
            fields(&[&importing(&["c.h"]), &aliases(&[alias("kits", "home", 1, ""), alias("cup", "draw", 2, ""), alias("lost", "x", 3, r#","endLine":4"#)])]),
        ),
        ("c.h", aliases(&[alias("kits", "::home", 1, ""), alias("cup", "tie", 2, ""), alias("own", "other", 1, "")])),
        ("d.h", aliases(&[alias("far", "league", 1, "")])),
    ];
    in_cpp(&borrowed(&files), |cx| {
        assert_eq!(asked(cx, "kits::wash", 1, None), Told::Is(("home::wash", 0)), "both mean the same");
        assert_eq!(asked(cx, "cup::open", 1, None), Told::Nothing, "they mean different ones");
        assert_eq!([asked(cx, "lost::x", 1, None), asked(cx, "far::x", 1, None)], [Told::Unsaid; 2], "one is in a block, one in no included file");
        assert_eq!(asked(cx, "own::x", 1, None), Told::Is(("league::x", 0)));
    });
    // Where an import shares no scope, the other file says nothing.
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: BY_PATH, files: &borrowed(&files), ..Given::default() }, |cx| {
        assert_eq!(asked(cx, "kits::wash", 1, None), Told::Unsaid);
    });
}

#[test]
fn a_target_is_read_from_where_the_alias_stands_outwards() {
    let inside = r#","declaredIn":"league::stage""#;
    let rows =
        [alias("a", "table::detail", 1, inside), alias("b", "none::detail", 1, inside), alias("c", "::table::detail", 1, inside), alias("d", "cup", 1, inside)];
    let functions = [function("rank", [1, 1], r#""namespace":"league::table::detail::deep""#), function("sort", [2, 2], r#""scopeNamespace":"table::detail""#)];
    let club = [class("Club", [3, 4], &[], r#""namespace":"cup""#), class("Kit", [5, 6], &[], r#""namespace":"league::cup","extension":true"#)];
    let held = fields(&[&list("functions", &functions), &classes(&club), &list("namespaceBodies", &[r#""pitch::grass""#])]);
    in_cpp(&[("a.cpp", &aliases(&rows)), ("b.cpp", &held)], |cx| {
        let target = |name: &str| match asked(cx, &format!("{name}::go"), 2, Some("league::stage")) {
            Told::Is((path, 2)) => path,
            other => panic!("{other:?}"),
        };
        assert_eq!(target("a"), "league::table::detail::go");
        assert_eq!([target("b"), target("c")], ["none::detail::go", "table::detail::go"]);
        assert_eq!(target("d"), "cup::go", "a file that only extends a class declares no namespace");
        let names = cx.project_namespace_names(Language::Cpp).unwrap();
        let mut names: Vec<&str> = names.iter().map(|name| cx.run.texts.get(*name)).collect();
        names.sort_unstable();
        assert_eq!(names, ["cup", "deep", "detail", "grass", "league", "pitch", "table"]);
        assert!(cx.project_namespace_names(Language::Go).unwrap().is_empty());
    });
}

#[test]
fn a_run_without_an_alias_asks_no_further() {
    in_cpp(&[("a.cpp", "")], |cx| assert_eq!(asked(cx, "kits::wash", 1, None), Told::Unsaid));
}
