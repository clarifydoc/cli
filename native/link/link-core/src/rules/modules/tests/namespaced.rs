//! Functions of namespaces: what the index holds, which of several one name means, and the ways that lead to one.

use crate::calls::NamespaceCall;
use crate::classes::Hit;
use crate::rules::modules::namespaced::NamespacedHit;
use crate::tests::{borrowed, calls, fields, function, import, importing, imports, list, object, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::{Cx, Link, Told};
use model::{Language, SymbolLinkStrategy};

const SHARED: &str = r#""importsShareScope":true,"libraryNamespaces":["std"]"#;

fn in_cpp<const N: usize>(files: &[(&str, String); N], ask: impl FnOnce(Cx)) {
    let stated = fields(&[BY_PATH, SHARED]);
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &borrowed(files), ..Given::default() }, ask);
}

fn in_php<const N: usize>(files: &[(&str, String); N], ask: impl FnOnce(Cx)) {
    with_run(Given { language: "php", stated: r#""caseInsensitiveCallables":true"#, files: &borrowed(files), ..Given::default() }, ask);
}

/// A function on the line that other files see, in the namespace.
fn of(namespace: &str, name: &str, line: u32, more: &str) -> String {
    function(name, [line, line + 1], &fields(&[&format!(r#""namespace":"{namespace}","isExported":true"#), more]))
}

fn holds(functions: &[String]) -> String {
    list("functions", functions)
}

const TWO: &str = r#""params":[{"name":"a"},{"name":"b"}]"#;

fn with(count: u32) -> Option<NamespaceCall> {
    Some(NamespaceCall { line: 5, arg_count: Some(count), approximate: false })
}

fn shown(cx: Cx, found: Option<NamespacedHit>) -> Option<String> {
    let NamespacedHit { hit, contested } = found?;
    let name = cx.run.texts.get(hit.def.name);
    Some(format!("{} {name}:{}{}", cx.run.path(hit.file), hit.def.line, if contested { " contested" } else { "" }))
}

fn found(at: &str) -> Option<String> {
    Some(at.to_owned())
}

/// What the names mean in `a.cpp`.
fn named(cx: Cx, names: &[&str], through_usings: bool, call: Option<NamespaceCall>) -> Option<String> {
    let names: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
    shown(cx, cx.namespaced_function(cx.file_of("a.cpp"), &names, through_usings, call).unwrap())
}

#[test]
fn the_first_name_that_a_function_has_decides() {
    let rows = [of("league", "wash", 1, ""), of("league::home", "wash", 4, ""), function("pick", [7, 8], "")];
    in_cpp(&[("a.cpp", String::new()), ("b.cpp", holds(&rows))], |cx| {
        assert_eq!(named(cx, &["league::lost::wash", "league::home::wash", "league::wash"], false, None), found("b.cpp wash:4"));
        assert_eq!(named(cx, &["league::wash"], false, None), found("b.cpp wash:1"), "each namesake has its own line");
        assert_eq!(named(cx, &["pick"], false, None), found("b.cpp pick:7"), "a global one, by its bare name");
        assert_eq!([named(cx, &["wash"], false, None), named(cx, &[], false, None)], [None, None]);
        assert_eq!(cx.functions_by_namespace(Language::Cpp, "league::wash").len(), 1);
        assert!(cx.functions_by_namespace(Language::C, "league::wash").is_empty());
    });
    in_cpp(&[("a.cpp", String::new()), ("b.cpp", holds(&[function("pick", [7, 8], "")]))], |cx| {
        assert_eq!(named(cx, &["pick"], false, None), None, "nothing of the language stands in a namespace");
    });
}

#[test]
fn a_name_of_php_is_read_without_its_case() {
    let own =
        |more: &str| fields(&[r#""declaredNamespace":"League\\Kit""#, &list("functions", &[function("wash", [1, 2], more), function("<setup>", [3, 4], "")])]);
    let other = holds(&[function("Kit.wear", [1, 2], ""), function("lost", [3, 4], "")]);
    in_php(&[("a.php", String::new()), ("b.php", own("")), ("c.php", other)], |cx| {
        let of = |name: &str| shown(cx, cx.namespaced_function(cx.file_of("a.php"), &[name.to_owned()], false, None).unwrap());
        assert_eq!([of(r"League\Kit\wash"), of(r"league\kit\Wash"), of("wash")], [found("b.php wash:1"), found("b.php wash:1"), None]);
        assert_eq!([of(r"League\Kit\<setup>"), of("Kit.wear"), of("lost")], [None, None, found("c.php lost:3")]);
    });
}

#[test]
fn a_function_that_its_file_keeps_is_found_by_the_calls_of_that_file() {
    let hidden = function("wash", [1, 2], r#""namespace":"league""#);
    let unnamed = function("dry", [4, 5], r#""scopeNamespace":"league""#);
    let nowhere = function("fold", [7, 8], r#""scopeNamespace":"""#);
    in_cpp(&[("a.cpp", holds(&[hidden, unnamed, nowhere])), ("b.cpp", holds(&[of("league", "wash", 1, "")]))], |cx| {
        let of =
            |path: &str, name: &str, call: Option<NamespaceCall>| shown(cx, cx.namespaced_function(cx.file_of(path), &[name.to_owned()], false, call).unwrap());
        assert_eq!(of("a.cpp", "league::wash", None), found("b.cpp wash:1"));
        assert_eq!(of("b.cpp", "league::wash", with(0)), found("b.cpp wash:1"), "one that another file keeps counts for nothing");
        assert_eq!(of("a.cpp", "league::wash", with(0)), found("a.cpp wash:1 contested"));
        assert_eq!([of("a.cpp", "league::dry", with(0)), of("a.cpp", "league::dry", None)], [found("a.cpp dry:4"), None]);
        assert_eq!([of("a.cpp", "dry", None), of("b.cpp", "dry", None)], [found("a.cpp dry:4"), found("a.cpp dry:4")], "it is a global one to the others");
        assert_eq!(of("a.cpp", "fold", with(0)), found("a.cpp fold:7"));
    });
}

#[test]
fn an_inline_namespace_is_one_with_that_around_it() {
    let (inline, spaces) = (of("league::v2", "wash", 1, ""), r#""inlineNamespaces":["league::v2"]"#);
    in_cpp(&[("a.cpp", String::new()), ("b.cpp", fields(&[&holds(&[inline]), spaces]))], |cx| {
        assert_eq!([named(cx, &["league::wash"], false, None), named(cx, &["league::v2::wash"], false, None)], [found("b.cpp wash:1"), found("b.cpp wash:1")]);
    });
}

#[test]
fn several_functions_of_a_name_are_told_apart_by_their_arguments() {
    let none = |line: u32| of("league", "wash", line, "");
    let two = |line: u32| of("league", "wash", line, TWO);
    let wash = |cx: Cx, call: Option<NamespaceCall>| named(cx, &["league::wash"], false, call);
    in_cpp(&[("a.cpp", String::new()), ("b.cpp", holds(&[none(1), two(4)]))], |cx| {
        assert_eq!(
            [wash(cx, None), wash(cx, with(7))],
            [found("b.cpp wash:4"), found("b.cpp wash:4")],
            "the overloads of one file are the one that the index holds"
        );
    });
    in_cpp(&[("a.cpp", String::new()), ("b.cpp", holds(&[none(1)])), ("c.cpp", holds(&[two(4)]))], |cx| {
        assert_eq!([wash(cx, None), wash(cx, with(7))], [None, None]);
        assert_eq!([wash(cx, with(0)), wash(cx, with(2))], [found("b.cpp wash:1"), found("c.cpp wash:4")]);
        assert_eq!(wash(cx, Some(NamespaceCall { line: 5, arg_count: None, approximate: false })), None, "the number is not known");
    });
    in_cpp(&[("a.cpp", holds(&[none(1)])), ("b.cpp", holds(&[none(1)]))], |cx| {
        assert_eq!(wash(cx, with(0)), found("a.cpp wash:1 contested"), "that of the caller's file, though not for certain");
        assert_eq!(shown(cx, cx.namespaced_function(cx.file_of("b.cpp"), &["league::wash".into()], false, with(0)).unwrap()), found("b.cpp wash:1 contested"));
    });
    let stated = fields(&[BY_PATH, SHARED]);
    let files = [("a.cpp", String::new()), ("b.cpp", holds(&[none(1)])), ("c.cpp", holds(&[two(4)]))];
    let loaded = r#""calls":{"noOverloads":true}"#;
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, loaded, files: &borrowed(&files), ..Given::default() }, |cx| {
        assert_eq!(wash(cx, with(2)), None, "a language without overloads");
    });
}

/// `using source;` of one name in the namespace `within`, or in none.
fn using(source: &str, leaf: &str, within: &str) -> String {
    let declared_in = if within.is_empty() { String::new() } else { format!(r#""declaredIn":"{within}""#) };
    import(source, &fields(&[&format!(r#""specifiers":["{leaf}"]"#), &declared_in]))
}

#[test]
fn a_using_declaration_brings_a_function_into_its_namespace() {
    let kit = holds(&[of("league::detail", "rank", 1, ""), of("league::detail", "sort", 4, ""), of("detail", "rank", 7, "")]);
    let of = |rows: &[String]| {
        let mut said = Vec::new();
        in_cpp(&[("a.cpp", String::new()), ("b.h", imports(rows)), ("kit.cpp", kit.clone())], |cx| {
            said = [true, false].map(|through| named(cx, &["league::rank", "detail::sort"], through, None)).to_vec();
        });
        said
    };
    let near = found("kit.cpp rank:1");
    assert_eq!(of(&[using("detail::rank", "rank", "league")]), [near.clone(), None], "read from the namespace outwards");
    assert_eq!(of(&[using("::detail::rank", "rank", "league")]), [found("kit.cpp rank:7"), None], "read from the top");
    assert_eq!(of(&[using("detail::rank", "rank", "league"), using("detail::rank", "rank", "league")]), [near, None], "twice the same");
    assert_eq!(of(&[using("detail::rank", "rank", "league"), using("::detail::rank", "rank", "league")]), [None, None], "two targets");
    assert_eq!(of(&[using("std::rank", "rank", "league")]), [None, None], "a target that no file has ends the search");
    assert_eq!(of(&[using("detail::rank", "rank", "")]), [None, None], "one in no namespace brings it into none");
}

/// What a call on line 5 of `play` in `a.cpp`, which stands in `league::home`, names.
fn through(cx: Cx, leaf: &str, path: Option<&str>) -> Option<String> {
    let at = (cx.file_of("a.cpp"), cx.name("play"));
    shown(cx, cx.function_through_namespace(at, with(0).unwrap(), cx.name(leaf), path).unwrap())
}

fn play() -> String {
    of("league::home", "play", 4, "")
}

#[test]
fn a_path_is_looked_up_from_the_namespace_of_the_caller_outwards() {
    let kit = holds(&[of("league::kit", "wash", 1, ""), of("kit", "wash", 4, ""), of("league::home::std", "sort", 7, ""), of("league::kit", "dry", 10, "")]);
    let alias = |target: &str| list("namespaceAliases", &[format!(r#"{{"name":"gear","target":"{target}","line":1}}"#)]);
    in_cpp(&[("a.cpp", fields(&[&holds(&[play()]), &alias("league::kit")])), ("kit.cpp", kit.clone())], |cx| {
        assert_eq!([through(cx, "wash", Some("kit")), through(cx, "wash", Some("cup"))], [found("kit.cpp wash:1"), None]);
        assert_eq!(through(cx, "sort", Some("std")), None, "a namespace of the library is never one of the project");
        assert_eq!(through(cx, "wash", Some("gear")), found("kit.cpp wash:1"), "through the alias");
    });
    in_cpp(&[("a.cpp", fields(&[&holds(&[play()]), &alias("std::gear")])), ("kit.cpp", kit.clone())], |cx| {
        assert_eq!(through(cx, "wash", Some("gear")), None, "an alias of the library");
    });
    // A namespace inside of the one that the alias stands in hides the alias, and one outside does not.
    let two = [r#"{"name":"gear","target":"kit","line":1}"#, r#"{"name":"gear","target":"league::lost","line":1,"declaredIn":"league::home"}"#];
    let gear = holds(&[of("league::gear", "wash", 1, ""), of("kit", "wash", 4, "")]);
    in_cpp(&[("a.cpp", fields(&[&holds(&[play()]), &list("namespaceAliases", &two[..1])])), ("kit.cpp", gear.clone())], |cx| {
        assert_eq!(through(cx, "wash", Some("gear")), found("kit.cpp wash:1"));
    });
    in_cpp(&[("a.cpp", fields(&[&holds(&[play()]), &list("namespaceAliases", &two[1..])])), ("kit.cpp", gear)], |cx| {
        assert_eq!(through(cx, "wash", Some("gear")), None);
    });
    // The first name of the path is what a using-declaration brings.
    let own = |row: String| fields(&[&holds(&[play()]), &imports(&[row])]);
    let inner = holds(&[of("draw::cup::stage", "pick", 1, "")]);
    in_cpp(&[("a.cpp", own(using("::draw::cup", "cup", ""))), ("kit.cpp", inner.clone())], |cx| {
        assert_eq!(through(cx, "pick", Some("cup::stage")), found("kit.cpp pick:1"));
    });
    in_cpp(&[("a.cpp", own(using("::draw::cup", "cup", "league"))), ("kit.cpp", inner)], |cx| {
        assert_eq!(through(cx, "pick", Some("cup::stage")), None, "one that stands in a namespace is not read here");
    });
}

#[test]
fn a_bare_name_is_looked_for_in_the_namespaces_around_and_the_opened_ones() {
    let kit = holds(&[
        of("league", "wash", 1, ""),
        of("kit::gear", "wash", 4, ""),
        of("kit::gear", "dry", 7, ""),
        function("fold", [10, 11], ""),
        of("kit", "fold", 13, ""),
    ]);
    let own = |rows: &[String]| fields(&[&holds(&[play()]), &imports(rows)]);
    let of = |rows: &[String], leaf: &str| {
        let mut said = None;
        in_cpp(&[("a.cpp", own(rows)), ("b.h", importing(&["kit::gear"])), ("kit.cpp", kit.clone())], |cx| said = through(cx, leaf, None));
        said
    };
    let (gear, header) = (|| import("kit::gear", r#""specifiers":[]"#), || import("b.h", ""));
    assert_eq!([of(&[], "wash"), of(&[], "dry"), of(&[], "fold")], [found("kit.cpp wash:1"), None, None], "the global one does not count here");
    assert_eq!([of(&[gear()], "wash"), of(&[gear()], "dry")], [found("kit.cpp wash:1"), found("kit.cpp dry:7")]);
    assert_eq!(of(&[header()], "dry"), found("kit.cpp dry:7"), "a header opens it");
    assert_eq!(of(&[using("kit", "kit", "")], "fold"), found("kit.cpp fold:13"), "a namespace of one name");
    assert_eq!(of(&[using("kit", "fold", "")], "fold"), None, "that is no name of a namespace");
    assert_eq!(of(&[using("kit::gear::wash", "wash", "")], "wash"), found("kit.cpp wash:4"), "it says which function the name is");
    assert_eq!(of(&[using("lost::wash", "wash", "")], "wash"), None, "the namespaces around are not searched then");
    assert_eq!(of(&[using("::fold", "fold", "")], "fold"), None, "a global function is no name of a namespace");
    assert_eq!(of(&[using("gear::wash", "wash", "kit")], "wash"), found("kit.cpp wash:4"), "from the namespace that it stands in");
    assert_eq!(of(&[using("::kit::gear::wash", "wash", ""), using("::league::wash", "wash", "")], "wash"), found("kit.cpp wash:4"), "the first one");
    assert_eq!(of(&[using("::kit::gear::washed", "wash", "")], "wash"), found("kit.cpp wash:1"), "a path that ends otherwise declares nothing");
}

#[test]
fn an_import_that_names_a_function_by_its_namespace() {
    let wash = |namespace: &str| fields(&[&format!(r#""declaredNamespace":"{namespace}""#), &holds(&[function("wash", [1, 2], "")])]);
    let (kit, home) = (wash(r"League\\Kit"), wash(r"League\\Home"));
    let plain = holds(&[function("wash", [1, 2], "")]);
    in_php(&[("a.php", String::new()), ("one.php", kit), ("home.php", home.clone()), ("again.php", home), ("plain.php", plain)], |cx| {
        let of = |source: &str, found: &str| match cx.imported_namespaced_function(cx.file_of("a.php"), cx.name(source), cx.run.file(found)).unwrap() {
            Told::Is(hit) => cx.run.path(hit.file).to_owned(),
            Told::Nothing => "nothing".to_owned(),
            Told::Unsaid => "unsaid".to_owned(),
        };
        assert_eq!([of(r"League\Kit\wash", ""), of(r"\League\Kit\wash", "home.php")], ["one.php", "one.php"]);
        assert_eq!(of("wash", "home.php"), "unsaid", "no namespace is written");
        assert_eq!([of(r"League\Home\wash", "home.php"), of(r"League\Home\wash", "one.php")], ["unsaid", "nothing"], "two files have it");
        assert_eq!([of(r"League\Lost\wash", "plain.php"), of(r"League\Lost\wash", ""), of(r"League\Lost\wash", "a.php")], ["unsaid"; 3]);
    });
}

#[test]
fn a_global_function_gives_way_to_the_one_of_the_namespace_that_was_written() {
    let global = function("rank", [1, 2], "");
    let of_link = |files: &[String], path: &str| {
        let mut said = None;
        let [cup, more] = files else { panic!("two files") };
        in_cpp(
            &[
                ("a.cpp", holds(&[of("league::home", "play", 4, &calls("rank", 5, ""))])),
                ("global.cpp", holds(std::slice::from_ref(&global))),
                ("cup.cpp", cup.clone()),
                ("more.cpp", more.clone()),
            ],
            |cx| {
                let global = cx.symbol_in(cx.file_of("global.cpp"), cx.name("rank")).unwrap().unwrap();
                let link = Link::direct(cx.site("a.cpp", "play", 5), Hit::of(cx.file_of("global.cpp"), global)).by(SymbolLinkStrategy::ClassName);
                let own = cx.namespaces_own_function(link, with(0).unwrap(), cx.name("rank"), path).unwrap();
                said = own.map(|own| format!("{}:{} {:?} {:?}", cx.run.path(own.target_file), own.target_line, own.confidence, own.strategy));
            },
        );
        said
    };
    let rank = |more: &str| holds(&[of("league::cup", "rank", 4, more)]);
    let empty = String::new();
    let stays = found("global.cpp:1 Some(Extracted) ClassName");
    assert_eq!(of_link(&[rank(""), empty.clone()], "cup"), found("cup.cpp:4 Some(Inferred) Direct"));
    assert_eq!(of_link(&[rank(""), empty.clone()], "tie"), stays, "no function of the project has the path");
    assert_eq!(of_link(&[rank(""), rank("")], "cup"), None, "two, which nothing tells apart");
    let using = imports(&[object(&[r#""source":"::rank","specifiers":["rank"],"declaredIn":"league::cup""#])]);
    assert_eq!(of_link(&[using, rank("").replace("league::cup", "x")], "cup"), stays, "the namespace has it by a using-declaration");
}
