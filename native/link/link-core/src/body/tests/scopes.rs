use super::other_file::{playing, said, step, step_at};
use super::*;
use crate::tests::{functions, import, imports, named_functions, BY_PATH, PATH_HOOKS};
use link_api::Hooks;

type Change = fn(Cx, &mut Found);
const AS_IT_IS: Change = |_, _| {};

fn scopes(given: Given, change: Change) -> Res<String> {
    with_run(given, |cx| step(cx, |cx, site, asked, found| cx.in_the_scopes(site, asked, found), change))
}

/// What `name` is in the scopes of `cup/a.ts`, which has these imports, beside the other files.
fn of(stated: &str, (name, call): (&str, &str), rows: &[String], files: &[(&str, &str)]) -> Res<String> {
    let play = playing(name, call, rows);
    let files: Vec<(&str, &str)> = [("cup/a.ts", play.as_str())].into_iter().chain(files.iter().copied()).collect();
    scopes(Given::of(&PATH_HOOKS, &fields(&[BY_PATH, stated]), &files), AS_IT_IS)
}

const SHARES: &str = r#""importsShareScope":true"#;
const WHOLE: &str = r#""isNamespace":true"#;

#[test]
fn only_a_call_that_leads_to_no_other_file_asks_the_scopes() {
    let kit = named_functions(&["wash"]);
    let to = |call: &str, rows: &[String]| of(SHARES, ("wash", call), rows, &[("kit.ts", &kit)]);
    let rows = [import("kit.ts", "")];
    assert_eq!(to("", &rows), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(to(r#""kind":"cross-file","target":"lost.ts""#, &rows), said("on"));
    assert_eq!(to("", &[]), said("on"));
}

/// What `name` is in the function `play` of `a.php`, beside the files of a language that joins namespaces by `\`.
fn in_php(name: &str, play: &str, own: &str, files: &[(&str, &str)]) -> Res<String> {
    let play = function("play", [4, 9], &fields(&[&calls(name, 5, ""), play]));
    let own = fields(&[&functions(&[play]), own]);
    let files = [&[("a.php", own.as_str())], files].concat();
    scopes(Given { language: "php", files: &files, ..Given::default() }, AS_IT_IS)
}

#[test]
fn a_bare_name_is_that_of_the_namespace_or_the_global_one() {
    let wash = |namespace: &str| fields(&[&format!(r#""declaredNamespace":"{namespace}""#), &named_functions(&["wash"])]);
    let (league, home, global) = (wash("League"), wash(r"League\\Home"), named_functions(&["wash"]));
    let own = r#""declaredNamespace":"League""#;
    let all = [("league.php", league.as_str()), ("home.php", &home), ("global.php", &global)];
    let found = |path: &str| said(&format!("{path} wash:1 Direct Inferred"));
    assert_eq!(in_php("wash", "", own, &all), found("league.php"));
    assert_eq!(in_php("wash", "", own, &all[1..]), found("global.php"));
    assert_eq!(in_php("wash", r#""namespace":"League\\Home""#, own, &all), found("home.php"), "the caller stands in another one than its file");
    assert_eq!(in_php(r"Home\\wash", "", own, &all), found("home.php"), "a path from the namespace of the caller");
    assert_eq!(in_php(r"Lost\\wash", "", own, &all), said("on"), "which is not looked for from the top");
    assert_eq!([in_php(r"\\wash", "", own, &all), in_php(r"\\League\\wash", "", "", &all)], [found("global.php"), found("league.php")]);
    assert_eq!(in_php(r"League\\wash", "", "", &all), found("league.php"), "a file without a namespace");
    assert_eq!(in_php("wash", "", "", &all), said("on"), "a bare name in one");
    assert_eq!(in_php("kit.wash", "", own, &all), said("on"));
    assert_eq!(in_php("play", "", own, &[]), said("on"), "the caller itself");
}

/// What the call of `play`, which has these fields, is in `a.cpp`, whose file and kin have functions in namespaces.
fn in_cpp(name: &str, call: &str, play: &str, files: &[(&str, &str)]) -> Res<String> {
    let play = function("play", [4, 9], &fields(&[&calls(name, 5, call), play]));
    let rank = function("rank", [20, 21], r#""namespace":"league::cup","isExported":true"#);
    let own = holding(&[&play, &rank], &[], "");
    let files = [&[("a.cpp", own.as_str())], files].concat();
    let stated = fields(&[BY_PATH, SHARES]);
    scopes(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &files, ..Given::default() }, AS_IT_IS)
}

#[test]
fn a_path_of_namespaces_names_a_function() {
    let sort = |more: &str| functions(&[function("sort", [1, 2], &format!(r#""namespace":"league::cup","isExported":true{more}"#))]);
    let b = sort("");
    let of = |receiver: &str, play: &str| in_cpp("cup.sort", receiver, play, &[("b.cpp", &b)]);
    let by = r#""receiverType":"league::cup""#;
    assert_eq!(of(by, ""), said("b.cpp sort:1 Direct Inferred"));
    assert_eq!(of("", ""), said("on"), "nothing says that it is a namespace");
    assert_eq!(in_cpp("cup.rank", by, "", &[]), said("a.cpp rank:20 Direct Extracted"));
    assert_eq!(in_cpp("rank", "", r#""namespace":"league::cup""#, &[]), said("a.cpp rank:20 Direct Extracted"), "a bare name inside of it");
    assert_eq!(in_cpp("rank", "", r#""namespace":"league::home""#, &[]), said("on"));
    let two = [r#","params":[{"name":"a"},{"name":"b"}]"#, ""].map(sort);
    let args = r#""receiverType":"league::cup","argCount":2"#;
    assert_eq!(in_cpp("cup.sort", args, "", &[("b.cpp", &two[0]), ("c.cpp", &two[1])]), said("b.cpp sort:1 Direct Inferred"), "the one that takes two");
}

#[test]
fn what_an_include_copies_is_the_text_of_the_file() {
    let textual = fields(&[SHARES, r#""textualInclude":true"#]);
    let kit = named_functions(&["wash"]);
    let files = [("kit.ts", kit.as_str()), ("other.ts", &kit)];
    let with = |rows: &[String]| of(&textual, ("wash", ""), rows, &files);
    assert_eq!(with(&[import("kit.ts", "")]), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(with(&[]), said("none"), "no other scope answers for it");
    assert_eq!(with(&[import("kit.ts", ""), import("other.ts", "")]), said("none"), "two copied files define it");
    assert_eq!(of(&textual, ("kit.wash", ""), &[], &files), said("on"));
}

#[test]
fn a_script_that_is_read_in_puts_its_functions_in_scope() {
    let (kit, other) = (named_functions(&["wash", "Kit.wear"]), named_functions(&["wash"]));
    let files = [("kit.ts", kit.as_str()), ("other.ts", other.as_str())];
    let with = |name: &str, rows: &[String]| of(SHARES, (name, ""), rows, &files);
    let kit = import("kit.ts", "");
    assert_eq!(with("wash", std::slice::from_ref(&kit)), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(with("wash", &[kit.clone(), kit.clone()]), said("kit.ts wash:1 ImportFile Inferred"), "one file, twice");
    assert_eq!(with("wash", &[kit.clone(), import("other.ts", "")]), said("on"), "two define it");
    assert_eq!([with("wear", std::slice::from_ref(&kit)), with("wash", &[import("lost.ts", "")])], [said("on"), said("on")]);
    for own in [r#""executes":true"#, r#""namesOnly":true"#] {
        assert_eq!(with("wash", &[import("kit.ts", own)]), said("on"), "{own}");
    }
    assert_eq!(with("wash", &[import("cup/a.ts", "")]), said("on"), "the file itself");
}

#[test]
fn a_function_hands_the_call_on_to_its_namesake_of_another_namespace() {
    let of = |namespace: &str, more: &str| {
        let play = function("play", [4, 9], &fields(&[&calls("cup.play", 5, r#""receiverType":"league::cup""#), more]));
        let other = function("play", [20, 21], &format!(r#""namespace":"{namespace}","isExported":true"#));
        let own = holding(&[&play, &other], &[], "");
        let stated = fields(&[BY_PATH, SHARES]);
        scopes(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &[("a.cpp", &own)], ..Given::default() }, AS_IT_IS)
    };
    assert_eq!(of("league::cup", ""), said("a.cpp play:20 Direct Extracted"));
    assert_eq!(of("league::cup", r#""namespace":"league::cup""#), said("on"), "an overload in its own namespace");
}

#[test]
fn a_header_declares_what_the_files_of_its_name_define() {
    let stated = fields(&[SHARES, r#""declarationExtensions":[".h"]"#]);
    let kit = functions(&[function("wash", [1, 1], r#""isExported":true"#)]);
    let with = |rows: &[&str], files: &[(&str, &str)]| of(&stated, ("wash", ""), &rows.iter().map(|path| import(path, "")).collect::<Vec<_>>(), files);
    let found = said("kit.c wash:1 ImportFile Inferred");
    let (header, body) = (("kit.h", ""), ("kit.c", kit.as_str()));
    assert_eq!(with(&["kit.h"], &[header, body]), found);
    assert_eq!(with(&["kit.c", "kit.h"], &[header, body]), found, "the one file, on two ways");
    assert_eq!(with(&["kit.h"], &[("kit.h", &kit)]), said("kit.h wash:1 ImportFile Inferred"), "the header defines it itself");
    assert_eq!(with(&["kit.h"], &[("kit.h", &kit), body]), said("on"), "two define it");
    assert_eq!(with(&["cup/a.h"], &[("cup/a.h", "")]), said("on"), "the file of the call is no other one");
}

#[test]
fn a_module_that_is_imported_whole_puts_what_it_exports_in_scope() {
    let hub = imports(&[import("kit.ts", WHOLE)]);
    let kit = named_functions(&["wash"]);
    let files = [("kit.ts", kit.as_str()), ("hub.ts", hub.as_str())];
    let with = |rows: &[String]| of("", ("wash", ""), rows, &files);
    assert_eq!(with(&[import("kit.ts", WHOLE)]), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(with(&[import("kit.ts", "")]), said("on"), "it binds no name");
    assert_eq!(with(&[import("hub.ts", WHOLE)]), said("kit.ts wash:1 ImportFile Inferred"), "what the hub imports whole itself");
    assert_eq!(with(&[import("hub.ts", WHOLE), import("kit.ts", WHOLE)]), said("kit.ts wash:1 ImportFile Inferred"), "one definition on two ways");
    let private = fields(&[&kit, r#""exports":[{"name":"wear","kind":"function","line":1}]"#]);
    assert_eq!(of("", ("wash", ""), &[import("kit.ts", WHOLE)], &[("kit.ts", &private)]), said("on"), "it says what it gives");
}

#[test]
fn a_path_that_only_the_language_can_follow_is_asked_of_it() {
    const RESOLVES: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(&format!("{}.ts", source.rsplit("::").next()?))), ..PATH_HOOKS };
    let kit = named_functions(&["wash"]);
    let of = |source: &str| {
        let play = playing("wash", "", &[import(source, WHOLE)]);
        scopes(Given::of(&RESOLVES, r#""has":{"importedFile":true,"resolveImport":true}"#, &[("a.ts", &play), ("kit.ts", &kit)]), AS_IT_IS)
    };
    let found = said("kit.ts wash:1 ImportFile Inferred");
    assert_eq!([of("crate::kit"), of("selfish::kit")], [found.clone(), found]);
    assert_eq!([of("self::kit"), of("super::kit")], [said("on"), said("on")], "the module that the import stands in is not known");
}

#[test]
fn a_call_that_was_taken_from_a_member_gives_no_function_too_much() {
    let wash = functions(&[function("wash", [1, 1], r#""params":[{"name":"kit"}]"#)]);
    let kit = fields(&[r#""frontEnd":{"parser":"tree-sitter"}"#, &wash]);
    let of = |count: &str, change: Change| {
        let play = playing("wash", count, &[import("kit.ts", "")]);
        let files = [("a.ts", play.as_str()), ("kit.ts", kit.as_str())];
        scopes(Given::of(&PATH_HOOKS, &fields(&[BY_PATH, SHARES]), &files), change)
    };
    let found = said("kit.ts wash:1 ImportFile Inferred");
    let refused: Change = |_, found| found.other_refused = true;
    assert_eq!([of(r#""argCount":1"#, refused), of(r#""argCount":2"#, refused)], [found.clone(), said("none")]);
    assert_eq!(of(r#""argCount":2"#, AS_IT_IS), found, "no member was there to begin with");
}

/// What the name is that is handed on on the line and not called.
fn handed_on(stated: &str, name: &str, rows: &[String], files: &[(&str, &str)]) -> Res<String> {
    let play = playing(name, "", rows);
    let files: Vec<(&str, &str)> = [("cup/a.ts", play.as_str())].into_iter().chain(files.iter().copied()).collect();
    with_run(Given::of(&PATH_HOOKS, &fields(&[BY_PATH, stated]), &files), |cx| {
        let site = Site { reference: true, ..cx.site("cup/a.ts", "play", 5) };
        step_at(cx, site, |cx, site, asked, found| cx.in_the_scopes(site, asked, found), AS_IT_IS)
    })
}

#[test]
fn a_name_that_is_handed_on_is_a_function_that_the_file_sees_without_an_import_of_it() {
    let kit = holding(&[&function("wash", [1, 2], "")], &[&class("Kit", [10, 19], &[], "")], r#""projectGlobals":[{"name":"wash","symbol":"wash"}]"#);
    let of = |stated: &str, name: &str, row: &str| handed_on(stated, name, &[import("cup/kit.ts", row)], &[("cup/kit.ts", &kit)]);
    assert_eq!(of(SHARES, "wash", ""), said("cup/kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(of(r#""directoryScope":true"#, "wash", ""), said("cup/kit.ts wash:1 Direct Extracted"));
    assert_eq!([of("", "Kit", r#""specifiers":["Kit"]"#), of("", "wash", "")], [said("on"), said("on")], "a class, a procedure of the project");
    assert_eq!(of(&fields(&[SHARES, r#""textualInclude":true"#]), "wash", ""), said("cup/kit.ts wash:1 ImportFile Inferred"));
}

#[test]
fn a_package_is_its_directory() {
    let kit = named_functions(&["wash"]);
    let of = |stated: &str| of(stated, ("wash", ""), &[], &[("cup/kit.ts", &kit), ("league/kit.ts", &kit)]);
    assert_eq!([of(r#""directoryScope":true"#), of("")], [said("cup/kit.ts wash:1 Direct Extracted"), said("on")]);
}

#[test]
fn an_import_puts_a_member_of_its_module_in_scope() {
    let kit = holding(&[&function("wash", [1, 2], "")], &[&class("Kit", [10, 19], &[], "")], "");
    let within = |more: &str| import("kit.ts", &format!(r#""inScope":{{"module":"kit.ts"{more}}}"#));
    let of = |name: &str, row: String| of("", (name, ""), &[row], &[("kit.ts", &kit)]);
    assert_eq!(of("wash", within("")), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(of("wash", within(r#","names":["wash"]"#)), said("kit.ts wash:1 ImportFile Extracted"));
    assert_eq!(of("Kit", import("kit.ts", r#""specifiers":["Kit"]"#)), said("kit.ts Kit:10 ImportFile Extracted"), "the class that it binds");
}

#[test]
fn a_class_of_the_package_is_constructed_by_its_bare_name() {
    let of = |more: &str, methods: &[String]| {
        let package = r#""packageName":"league""#;
        let play = fields(&[package, &playing("Kit", "", &[])]);
        let kit = fields(&[package, &list("classes", &[class("Kit", [10, 19], methods, more)])]);
        let stated = r#""importsDeclaredPackages":true"#;
        scopes(Given { language: "kotlin", stated, files: &[("league/a.kt", &play), ("league/kit.kt", &kit)], ..Given::default() }, AS_IT_IS)
    };
    assert_eq!(of("", &[]), said("league/kit.kt Kit:10 Constructor Inferred"));
    assert_eq!(of("", &[function("constructor", [11, 12], "")]), said("league/kit.kt Kit.constructor:11 Constructor Inferred"));
    assert_eq!(of(r#""kind":"interface""#, &[]), said("league/kit.kt Kit:10 ClassName Inferred"));
}

#[test]
fn the_project_has_procedures_that_every_file_sees() {
    let global = |more: &str| list("projectGlobals", &[format!(r#"{{"name":"LogIt","symbol":"LogIt"{more}}}"#)]);
    let of = |name: &str, call: &str, more: &str| of("", (name, call), &[], &[("log.ts", &fields(&[&named_functions(&["LogIt"]), &global(more)]))]);
    let found = said("log.ts LogIt:1 Direct Inferred");
    let module = r#","module":"Helpers""#;
    assert_eq!([of("LogIt", "", ""), of("Helpers.LogIt", "", module)], [found.clone(), found]);
    assert_eq!(of("league.Helpers.LogIt", "", module), said("on"));
    assert_eq!(of("LogIt", r#""withMember":true"#, ""), said("on"));
}

#[test]
fn a_macro_answers_where_no_function_does() {
    let macros = r#""macros":[{"name":"SAVE","params":[],"line":3,"endLine":3}]"#;
    let play = |own: &str| fields(&[&playing("SAVE", "", &[import("save.h", "")]), own]);
    let stated = fields(&[BY_PATH, SHARES]);
    let of = |own: &str| {
        let play = play(own);
        scopes(Given::of(&PATH_HOOKS, &stated, &[("a.ts", &play), ("save.h", macros)]), AS_IT_IS)
    };
    assert_eq!([of(macros), of("")], [said("a.ts SAVE:3 Direct Extracted"), said("save.h SAVE:3 ImportFile Inferred")]);
    assert_eq!(handed_on(SHARES, "SAVE", &[import("save.h", "")], &[("save.h", macros)]), said("on"), "a macro is called, not read");
}
