use super::other_file::{playing, said, step};
use super::*;
use crate::tests::{import, named_functions, renaming, BY_PATH, PATH_HOOKS};
use link_api::Hooks;

/// The link of the call of `play` in the first file where its import answers it, `none` where that leads nowhere, or `on` with the
/// file to look in.
fn target(given: Given) -> Res<String> {
    with_run(given, |cx| step(cx, |cx, site, asked, found| Ok(cx.target_file(site, asked)?.map_continue(|file| Found { file, ..found })), |_, _| ()))
}

/// `league.cup` is the file `league/cup.py` or the index file of `league/cup`.
static PACKAGES: Hooks = Hooks {
    resolve_import: Some(|_, source, _, cx| {
        let path = source.replace('.', "/");
        cx.file(&format!("{path}.py")).or_else(|| cx.file(&format!("{path}/__init__.py")))
    }),
    ..Hooks::NONE
};

#[test]
fn a_module_of_a_package_has_what_the_package_itself_lacks() {
    let of = |stated: &str, index: &str| {
        let play = playing("draw.pick", r#""kind":"cross-file","target":"league""#, &[import("league", r#""specifiers":["draw"]"#)]);
        let draw = named_functions(&["pick"]);
        let files = [("a.py", play.as_str()), ("league/__init__.py", index), ("league/draw.py", &draw)];
        target(Given { language: "python", ..Given::of(&PACKAGES, &fields(&[r#""has":{"resolveImport":true}"#, stated]), &files) })
    };
    let members = r#""submodulesAreMembers":true,"directoryIndexStems":["__init__"]"#;
    let assigns = r#""moduleNames":[{"name":"draw","line":3}]"#;
    let found = said("league/draw.py pick:1 ImportFile Inferred");
    assert_eq!([of("", ""), of(members, ""), of("", assigns)], [found.clone(), found.clone(), found]);
    assert_eq!(of(members, assigns), said("on"), "the package binds the name to a value");
}

#[test]
fn an_import_names_a_function_by_its_namespace() {
    let wash = |namespace: &str| fields(&[&format!(r#""declaredNamespace":"{namespace}""#), &named_functions(&["wash"])]);
    let of = |files: &[(&str, &str)]| {
        let source = r"League\\Kit\\wash";
        let play = playing("wash", &format!(r#""kind":"cross-file","target":"{source}""#), &[import(source, r#""specifiers":["wash"]"#)]);
        let files = [&[("a.php", play.as_str())], files].concat();
        // The last name of the path is the name of a file.
        static BY_LAST: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(&format!("{}.php", source.rsplit('\\').next()?))), ..Hooks::NONE };
        target(Given { language: "php", ..Given::of(&BY_LAST, r#""has":{"resolveImport":true}"#, &files) })
    };
    let (kit, home) = (wash(r"League\\Kit"), wash(r"League\\Home"));
    assert_eq!(of(&[("kits/all.php", &kit), ("wash.php", &home)]), said("kits/all.php wash:1 Direct Extracted"));
    assert_eq!(of(&[("wash.php", &home)]), said("none"), "the file has functions of other namespaces");
    assert_eq!(of(&[("wash.php", &named_functions(&["wash"]))]), said("on"), "a file without a namespace");
    assert_eq!(of(&[("wash.php", &home), ("one.php", &kit), ("two.php", &kit)]), said("none"), "two files have it, and not that one");
    assert_eq!(of(&[("wash.php", &kit), ("one.php", &kit)]), said("on"), "that one of the two");
}

#[test]
fn an_import_of_a_path_leads_to_its_file() {
    let play = playing("wash", r#""kind":"cross-file","target":"kit.ts""#, &[import("kit.ts", "")]);
    assert_eq!(target(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &play), ("kit.ts", "")])), said("on"));
    assert_eq!(target(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &play)])), said("none"));
}

#[test]
fn a_module_that_the_function_renames_is_what_another_import_binds() {
    let of = |rows: &[String]| {
        let play = playing("draw.pick", r#""kind":"cross-file","target":"league""#, rows);
        let picks = named_functions(&["pick"]);
        let files = [("a.py", play.as_str()), ("league/__init__.py", ""), ("league/draw.py", &picks), ("league/raffle.py", &picks)];
        target(Given { language: "python", ..Given::of(&PACKAGES, r#""has":{"resolveImport":true}"#, &files) })
    };
    let rows = [import("league", r#""specifiers":["draw"],"aliases":{"draw":"raffle"}"#), renaming("league", "draw")];
    assert_eq!(of(&rows), said("league/raffle.py pick:1 ImportFile Inferred"));
    assert_eq!(of(&rows[1..]), said("league/draw.py pick:1 ImportFile Inferred"));
}
