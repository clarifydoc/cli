//! A dotted name that walks through modules, and what a module gives under a name.

use crate::tests::{calls, class, classes, fields, function, functions, import, imports, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use link_api::Hooks;

/// `league.cup` is the file `league/cup.py`, whatever name is asked for in it.
static HOOKS: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(&format!("{}.py", source.replace('.', "/")))), ..Hooks::NONE };

/// The file and the symbol that the call `name` in `play` means behind `import league` with these fields.
fn walked(name: &str, bound: &str, play: &str, files: &[(&str, &str)], has: &str) -> Option<(String, String)> {
    let call = calls(name, 5, r#""kind":"cross-file","target":"league""#);
    let own = fields(&[&list("functions", &[function("play", [1, 9], &fields(&[&call, play]))]), &imports(&[import("league", bound)])]);
    let files = [&[("a.py", own.as_str()), ("league.py", "")], files].concat();
    with_run(Given { language: "python", ..Given::of(&HOOKS, has, &files) }, |cx: Cx| {
        let site = cx.site("a.py", "play", 5);
        let parts = cx.dotted_parts(site.name);
        let found = cx.dotted_module_member(site, &parts, Some(cx.file_of("league.py"))).unwrap();
        found.map(|found| (cx.run.path(found.file).to_owned(), cx.run.texts.get(found.def.name).to_owned()))
    })
}

const RESOLVES: &str = r#""has":{"resolveImport":true}"#;
const WHOLE: &str = r#""specifiers":["league"],"isNamespace":true"#;

#[test]
fn a_dotted_name_walks_through_modules_to_the_last_one() {
    let draw = functions(&["pick"]);
    let found = |file: &str, name: &str| Some((file.to_owned(), name.to_owned()));
    let of = |name: &str, bound: &str, play: &str| walked(name, bound, play, &[("league/cup/draw.py", &draw)], RESOLVES);
    assert_eq!(of("league.cup.draw.pick", WHOLE, ""), found("league/cup/draw.py", "pick"));
    assert_eq!(of("league.cup.draw.lost", WHOLE, ""), None);
    assert_eq!(of("league.cup.none.pick", WHOLE, ""), None, "no such module");
    assert_eq!(of("league.pick", WHOLE, ""), None, "the module of the import does not have it");
    assert_eq!(of("league.cup.draw.pick", r#""specifiers":["league"],"isNamespace":true,"isType":true"#, ""), None);
    assert_eq!(of("leagues.cup.draw.pick", WHOLE, ""), None, "another name");
    let local = r#""params":[{"name":"league"}]"#;
    assert_eq!(of("league.cup.draw.pick", WHOLE, local), None, "a parameter hides the module");
    let both = r#""specifiers":["league","league.cup"],"isNamespace":true"#;
    assert_eq!(of("league.cup.draw.pick", both, ""), None, "the longest name is what the import binds: `league.draw` is no module");
}

#[test]
fn a_language_without_a_rule_of_its_own_finds_the_module_by_the_path() {
    let draw = functions(&["pick"]);
    let of = |path: &str| walked("league.cup.draw.pick", WHOLE, "", &[(path, &draw)], "");
    assert_eq!(of("league/cup/draw"), Some(("league/cup/draw".to_owned(), "pick".to_owned())));
    assert_eq!(of("league/cup/drawn"), None);
}

#[test]
fn a_file_gives_a_class_under_the_name_it_exports_it_by() {
    let export = |more: &str| list("exports", &[format!(r#"{{"name":"Warmup","kind":"re-export","line":1{more}}}"#)]);
    let of = |exports: &str, name: &str| {
        let holds = fields(&[&classes(&[class("Inner", [1, 9], &[], "")]), exports]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &holds)]), |cx| {
            let given = cx.exported_class_name(cx.file_of("a.ts"), cx.name(name)).unwrap();
            cx.run.texts.get(given).to_owned()
        })
    };
    let renamed = export(r#","sourceName":"Inner""#);
    assert_eq!([of(&renamed, "Warmup"), of(&renamed, "Inner"), of(&export(""), "Warmup")], ["Inner", "Inner", "Warmup"]);
}

#[test]
fn only_a_head_that_stands_for_the_module_reads_what_that_exports() {
    let of = |bound: &str, given: &str| {
        let gives = format!(r#"{{"name":"{given}","kind":"re-export","sourceName":"end","line":1}}"#);
        let (own, kit) = (imports(&[import("kit.ts", bound)]), fields(&[&functions(&["begin", "end"]), &list("exports", &[gives])]));
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &own), ("kit.ts", &kit)]), |cx| {
            let (file, name) = (cx.file_of("kit.ts"), cx.name("begin"));
            let def = cx.symbol_in(file, name).unwrap().unwrap();
            let given = cx.exported_by_module(&cx.run.imports_of(cx.file_of("a.ts")).into(), cx.name("kit"), (file, name), def);
            given.map(|def| def.map(|def| def.line))
        })
    };
    let whole = r#""specifiers":["kit"],"isNamespace":true"#;
    assert_eq!([of(whole, "kick"), of(r#""specifiers":["kit"]"#, "begin")], [Ok(Some(1)); 2]);
    assert_eq!(of(whole, "begin"), Ok(Some(2)), "the module gives another function under the name");
}

/// `league.cup` is the file `league/cup.py`, or the index file of the directory `league/cup`.
static PACKAGES: Hooks = Hooks {
    resolve_import: Some(|_, source, name, cx| {
        let path = source.replace('.', "/");
        let inner = name.and_then(|name| cx.file(&format!("{path}/{name}.py")));
        inner.or_else(|| cx.file(&format!("{path}.py"))).or_else(|| cx.file(&format!("{path}/__init__.py")))
    }),
    ..Hooks::NONE
};

const MEMBERS: &str = r#""has":{"resolveImport":true},"submodulesAreMembers":true,"directoryIndexStems":["__init__"]"#;

/// The file of the module that the path means in `a.py`, which holds this and imports `cup` from `league`.
fn submodule(stated: &str, path: &str, own: &str, files: &[(&str, &str)]) -> Option<String> {
    let files = [&[("a.py", own), ("league/cup/__init__.py", "")], files].concat();
    with_run(Given { language: "python", ..Given::of(&PACKAGES, stated, &files) }, |cx| {
        let path: Vec<_> = path.split('.').map(|step| cx.name(step)).collect();
        cx.package_submodule(cx.file_of("a.py"), &path).unwrap().map(|file| cx.run.path(file).to_owned())
    })
}

const CUP: &str = r#""imports":[{"source":"league","specifiers":["cup"]}]"#;
const DRAW: (&str, &str) = ("league/cup/draw.py", "");

fn found(path: &str) -> Option<String> {
    Some(path.to_owned())
}

#[test]
fn a_module_inside_a_package_is_a_member_of_it() {
    let of = |path: &str, files: &[(&str, &str)]| submodule(MEMBERS, path, CUP, files);
    assert_eq!(of("cup.draw", &[DRAW]), found("league/cup/draw.py"));
    assert_eq!(of("cup.draw", &[("league/cup/draw/__init__.py", "")]), found("league/cup/draw/__init__.py"));
    assert_eq!(of("cup.draw.seeds", &[("league/cup/draw/__init__.py", ""), ("league/cup/draw/seeds.py", "")]), found("league/cup/draw/seeds.py"));
    assert_eq!(of("cup.draw.seeds", &[DRAW, ("league/cup/draw/seeds.py", "")]), None, "a module that is one file has none inside");
    assert_eq!([of("cup", &[DRAW]), of("cup.draw", &[]), of("tie.draw", &[DRAW])], [None, None, None]);
    assert_eq!(submodule(r#""has":{"resolveImport":true}"#, "cup.draw", CUP, &[DRAW]), None, "a language where a module is no member");
    assert_eq!(submodule(&MEMBERS.replace("resolveImport", "importedFile"), "cup.draw", CUP, &[DRAW]), None, "one without a rule for its imports");
}

#[test]
fn every_import_of_the_name_leads_to_the_one_package() {
    let import_of = |source: &str, more: &str| import(source, more);
    let of = |rows: &[String]| submodule(MEMBERS, "cup.draw", &imports(rows), &[DRAW, ("home/cup/__init__.py", "")]);
    let cup = || import_of("league", r#""specifiers":["cup"]"#);
    let draw = found("league/cup/draw.py");
    assert_eq!(of(&[cup(), import_of("league.", r#""specifiers":["cup"]"#)]), draw, "twice the same one, whose source ends in its dot too");
    assert_eq!(of(&[import_of("league", r#""specifiers":["cup"],"aliases":{"cup":"cup"}"#)]), draw);
    assert_eq!(of(&[cup(), import_of("home", r#""specifiers":["cup"]"#)]), None);
    assert_eq!(of(&[cup(), import_of("lost", r#""specifiers":["cup"]"#)]), None);
    assert_eq!(of(&[cup(), import_of("cup", r#""specifiers":["cup"],"isNamespace":true"#)]), None);
    assert_eq!(of(&[cup(), import_of("home", r#""specifiers":["cup"],"isType":true"#)]), draw, "an import of types binds no value");
    let renamed = import_of("league", r#""specifiers":["trophy"],"aliases":{"trophy":"cup"}"#);
    assert_eq!(submodule(MEMBERS, "trophy.draw", &imports(&[renamed]), &[DRAW]), draw);
    let assigned = fields(&[CUP, r#""moduleNames":[{"name":"cup","line":3}]"#]);
    assert_eq!(submodule(MEMBERS, "cup.draw", &assigned, &[DRAW]), None, "the file assigns the name itself");
}

#[test]
fn a_name_that_the_index_file_binds_to_something_else_is_no_module() {
    let in_cup = |index: &str| {
        let own = [("a.py", CUP), ("league/cup/__init__.py", index), DRAW, ("league/kit.py", r#""functions":[{"name":"draw","line":1,"endLine":2}]"#)];
        with_run(Given { language: "python", ..Given::of(&PACKAGES, MEMBERS, &own) }, |cx| {
            cx.package_submodule(cx.file_of("a.py"), &["cup", "draw"].map(|step| cx.name(step))).unwrap().is_some()
        })
    };
    let from = |source: &str, more: &str| imports(&[import(source, &format!(r#""specifiers":["draw"]{more}"#))]);
    let assigns = r#""moduleNames":[{"name":"draw","line":3}]"#;
    assert!(in_cup(""));
    assert!(!in_cup(&functions(&["draw"])), "a function");
    assert!(!in_cup(assigns), "a value");
    assert!(in_cup(&from("league.cup", "")), "`from . import draw` is the module");
    assert!(!in_cup(&from("league.cup.draw", "")), "`from .draw import draw` is what the module declares");
    assert!(in_cup(&from("league.cup.draw", r#","isNamespace":true"#)));
    assert!(!in_cup(&from("league.kit", "")), "of another module");
    assert!(in_cup(&from("league.kit", r#","isType":true"#)));
    assert!(in_cup(&from("league.kit", r#","scope":{"line":1,"endLine":2}"#)), "inside of a function");
    assert!(!in_cup(&fields(&[&from("league.cup", ""), assigns])), "a value where the import fails");
    let gives = r#""exports":[{"name":"draw","kind":"re-export","line":1,"source":"league/kit.py"}]"#;
    assert!(!in_cup(gives), "a function that it hands on");
}

#[test]
fn the_index_file_of_the_package_before_decides_as_well() {
    let files = |index: &'static str| [DRAW, ("league/__init__.py", index)];
    assert_eq!(submodule(MEMBERS, "cup.draw", CUP, &files("")), found("league/cup/draw.py"));
    assert_eq!(submodule(MEMBERS, "cup.draw", CUP, &files(r#""moduleNames":[{"name":"cup","line":3}]"#)), None);
}

#[test]
fn a_call_through_a_package_is_what_the_module_in_it_defines() {
    let draw = functions(&["pick"]);
    let of = |play: &str| {
        let play = function("play", [1, 9], &fields(&[&calls("cup.draw.pick", 5, ""), play]));
        let own = fields(&[&list("functions", &[play]), CUP]);
        let files = [("a.py", own.as_str()), ("league/cup/__init__.py", ""), ("league/cup/draw.py", &draw)];
        with_run(Given { language: "python", ..Given::of(&PACKAGES, MEMBERS, &files) }, |cx| {
            let site = cx.site("a.py", "play", 5);
            cx.dotted_module_member(site, &cx.dotted_parts(site.name), None).unwrap().map(|found| cx.run.path(found.file).to_owned())
        })
    };
    assert_eq!([of(""), of(r#""params":[{"name":"cup"}]"#)], [found("league/cup/draw.py"), None]);
}
