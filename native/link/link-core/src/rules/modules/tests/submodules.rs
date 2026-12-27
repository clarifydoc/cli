//! A dotted name that walks through modules, and what a module gives under a name.

use crate::tests::{calls, class, classes, fields, function, import, imports, list, stop, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use link_api::Hooks;

/// `league.cup` is the file `league/cup.py`, whatever name is asked for in it.
static HOOKS: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(&format!("{}.py", source.replace('.', "/")))), ..Hooks::NONE };

fn functions(names: &[&str]) -> String {
    list("functions", &(1..).zip(names).map(|(line, name)| function(name, [line, line], "")).collect::<Vec<_>>())
}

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

#[test]
fn no_module_is_a_member_of_its_package_so_far() {
    let of = |stated: &str, path: &[&str]| {
        with_run(Given { stated, files: &[("a.go", "")], ..Given::default() }, |cx| {
            let path: Vec<_> = path.iter().map(|step| cx.name(step)).collect();
            cx.package_submodule(cx.file_of("a.go"), &path)
        })
    };
    let members = r#""submodulesAreMembers":true"#;
    assert_eq!([of("", &["league", "cup"]), of(members, &["league"])], [Ok(None), Ok(None)]);
    assert_eq!(of(members, &["league", "cup"]), stop(16335));
}
