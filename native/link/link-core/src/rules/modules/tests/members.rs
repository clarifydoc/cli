use crate::rules::modules::MembersOf;
use crate::tests::{borrowed, class, classes, fields, function, list, named_functions, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;

/// What `a.kt` finds in the module under the name, a file and a name each.
fn members<'r>(cx: Cx<'r, '_>, module: &str, name: &str) -> Vec<(&'r str, &'r str)> {
    let file = cx.file_of("a.kt");
    let found = cx.members_of_module(MembersOf { file, from: file, module: cx.name(module), name: cx.name(name) });
    found.unwrap().iter().flat_map(|found| found.iter()).map(|found| (cx.run.path(found.file), cx.run.texts.get(found.def.name))).collect()
}

fn in_kotlin(files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    with_run(Given { language: "kotlin", hooks: &PATH_HOOKS, stated: BY_PATH, files, ..Given::default() }, ask);
}

#[test]
fn the_file_that_the_module_names_comes_first() {
    let scores = classes(&[class("Scores", [1, 5], &[function("tally", [2, 2], "")], "")]);
    let barrel = list("exports", &[r#"{"name":"pass","kind":"re-export","source":"./kits.kt","line":1}"#.to_string()]);
    let kits = fields(&[&named_functions(&["pass", "wash"]), &barrel]);
    let files = [("a.kt", String::new()), ("Scores", scores), ("kits.kt", named_functions(&["pass", "wash"])), ("all.kt", barrel.clone()), ("own.kt", kits)];
    in_kotlin(&borrowed(&files), |cx| {
        assert_eq!(members(cx, "Scores", "tally"), [("Scores", "Scores.tally")]);
        assert_eq!(members(cx, "kits.kt", "wash"), [("kits.kt", "wash")]);
        assert_eq!(members(cx, "own.kt", "pass"), [("own.kt", "pass")]);
        assert_eq!(members(cx, "kits.kt", "none"), []);
    });
}

#[test]
fn a_module_can_be_a_type_of_a_package_or_one_in_such_a_type() {
    let status = class("Status", [2, 6], &[function("active", [3, 3], "")], "");
    let holds = [class("Club", [1, 9], &[function("sign", [8, 8], "")], ""), status, class("Match", [4, 5], &[], ""), class("Kit", [7, 7], &[], "")];
    let club = fields(&[r#""packageName":"league""#, &classes(&holds)]);
    let twice = fields(&[r#""packageName":"cup""#, &classes(&[class("Club", [1, 2], &[function("sign", [1, 1], "")], "")])]);
    let files = [("a.kt", ""), ("other/Club.kt", club.as_str()), ("cup/one.kt", twice.as_str()), ("cup/two.kt", twice.as_str())];
    in_kotlin(&files, |cx| {
        assert_eq!(members(cx, "league.Club", "sign"), [("other/Club.kt", "Club.sign")]);
        assert_eq!(members(cx, "league.Club.Status", "active"), [("other/Club.kt", "Status.active")]);
        assert_eq!(members(cx, "cup.Club", "sign"), [], "two files declare it");
    });
}

#[test]
fn the_name_of_a_declared_module_is_one_without_a_package() {
    let rules = classes(&[class("League.Rules", [1, 5], &[function("offside", [2, 2], "")], "")]);
    in_kotlin(&[("a.kt", ""), ("rules.kt", &rules)], |cx| {
        assert_eq!(members(cx, "League.Rules", "offside"), [("rules.kt", "League.Rules.offside")]);
    });
}

#[test]
fn where_an_import_names_a_directory_each_file_of_it_may_declare_the_name() {
    let (own, other) = (named_functions(&["wash"]), named_functions(&["wash", "fold"]));
    let method = classes(&[class("Kit", [1, 3], &[function("wash", [2, 2], "")], "")]);
    let files = [("a.go", ""), ("kits/a.go", &own), ("kits/b.go", &other), ("kits/b.test.go", &other), ("kits/home/c.go", &own), ("kits/d.go", &method)];
    let stated = r#""importsNameDirectories":true"#;
    with_run(Given { stated, files: &files, ..Given::default() }, |cx| {
        let of = |module: &str, name: &str| {
            let file = cx.file_of("a.go");
            let found = cx.members_of_module(MembersOf { file, from: file, module: cx.name(module), name: cx.name(name) }).unwrap();
            found.iter().flat_map(|found| found.iter()).map(|found| cx.run.path(found.file)).collect::<Vec<_>>()
        };
        assert_eq!(of("kits", "wash"), ["kits/a.go", "kits/b.go"], "neither a test nor a directory below");
        assert_eq!([of("kits", "fold"), of("kits", "none"), of("lost", "wash")], [vec!["kits/b.go"], vec![], vec![]]);
    });
}

#[test]
fn a_class_is_directly_in_the_module_that_stands_next_around_it() {
    let holds = [
        class("Fixtures", [1, 20], &[], ""),
        class("Attr", [2, 10], &[], ""),
        class("Match", [3, 4], &[], ""),
        class("Cup", [12, 13], &[], ""),
        class("Beside", [30, 31], &[], ""),
        class("Kits", [40, 40], &[], ""),
    ];
    with_run(Given { files: &[("a.go", &classes(&holds)), ("b.go", "")], ..Given::default() }, |cx| {
        let a = cx.file_of("a.go");
        let inside = |module: &str, name: &str| cx.declared_directly_in(a, cx.name(module), cx.symbol_in(a, cx.name(name)).unwrap());
        assert_eq!([inside("Attr", "Match"), inside("Fixtures", "Cup"), inside("Fixtures", "Attr")], [true; 3]);
        assert_eq!([inside("Fixtures", "Match"), inside("Fixtures", "Beside")], [false; 2]);
        assert_eq!([inside("Fixtures", "Fixtures"), inside("Kits", "Match"), inside("League", "Match")], [true; 3], "nothing says otherwise");
        let elsewhere = crate::tests::definition(cx.name("Match"), 4);
        assert!(cx.declared_directly_in(a, cx.name("Fixtures"), &elsewhere), "no class begins on this line");
    });
}

#[test]
fn a_type_answers_for_the_language_that_asks() {
    let kits = classes(&[class("League.Kits", [1, 5], &[function("wash", [2, 2], "")], "")]);
    let files = [("a.ex", ""), ("b.go", r#""language":"go""#), ("kits.ex", kits.as_str())];
    with_run(Given { language: "elixir", hooks: &PATH_HOOKS, stated: BY_PATH, files: &files, ..Given::default() }, |cx| {
        let found = |file: &str, from: &str| {
            let asked = MembersOf { file: cx.file_of(file), from: cx.file_of(from), module: cx.name("League.Kits"), name: cx.name("wash") };
            cx.members_of_module(asked).unwrap().is_some()
        };
        assert_eq!([found("a.ex", "a.ex"), found("a.ex", "b.go"), found("b.go", "b.go")], [true, true, false]);
    });
}
