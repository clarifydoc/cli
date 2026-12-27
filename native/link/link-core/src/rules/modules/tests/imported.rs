//! What a file has from others: sub-projects by a package, a name behind imports that take everything, the imports of a
//! function.

use super::with_a_package;
use crate::name_set::NameSet;
use crate::tests::{borrowed, fields, function, import, imports, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;

fn functions(names: &[&str]) -> String {
    list("functions", &(1..).zip(names).map(|(line, name)| function(name, [line, line], "")).collect::<Vec<_>>())
}

/// `from league.kits import *`.
fn whole(source: &str) -> String {
    import(source, r#""isNamespace":true"#)
}

#[test]
fn a_file_has_something_of_the_sub_projects_whose_package_it_names_or_whose_file_it_imports() {
    let own = fields(&[r#""projectId":"app""#, &imports(&["club-kit", "cup/cup.ts", "./near.ts", "lost"].map(|source| import(source, "")))]);
    let files =
        [("app/a.ts", own.as_str()), ("kit/kit.ts", r#""projectId":"kit""#), ("cup/cup.ts", r#""projectId":"cup""#), ("./near.ts", r#""projectId":"near""#)];
    with_a_package("", &files, |cx| {
        let of = |path: &str| -> &NameSet { cx.imported_crate_projects_of(cx.file_of(path)).unwrap() };
        let mut names: Vec<&str> = of("app/a.ts").iter().map(|project| cx.run.texts.get(*project)).collect();
        names.sort_unstable();
        assert_eq!(names, ["cup", "kit"], "a path of files says nothing");
        assert!(of("kit/kit.ts").is_empty());
    });
}

/// The file and the line of the one `pass` that `a.py` has from `hub.py`.
fn passed(files: &[(&str, &str)]) -> Option<(String, u32)> {
    let files = [&[("a.py", "")], files].concat();
    with_run(Given { language: "python", ..Given::of(&PATH_HOOKS, BY_PATH, &files) }, |cx: Cx| {
        let found = cx.star_chain_definition(cx.file_of("a.py"), cx.file_of("hub.py"), cx.name("pass")).unwrap();
        found.map(|found| (cx.run.path(found.file).to_owned(), found.def.line))
    })
}

#[test]
fn a_name_is_followed_through_the_modules_that_take_everything_of_the_next_one() {
    let (kit, other) = (functions(&["wash", "pass"]), functions(&["pass"]));
    let takes = |sources: &[&str]| imports(&sources.iter().map(|source| whole(source)).collect::<Vec<_>>());
    let found = |path: &str, line: u32| Some((path.to_owned(), line));
    assert_eq!(passed(&[("hub.py", &takes(&["kit.py"])), ("kit.py", &kit)]), found("kit.py", 2));
    let deep = [("hub.py", takes(&["b.py"])), ("b.py", takes(&["c.py"])), ("c.py", takes(&["kit.py"])), ("kit.py", kit.clone())];
    assert_eq!(passed(&borrowed(&deep)), found("kit.py", 2));
    let deeper = [("hub.py", takes(&["b.py"])), ("b.py", takes(&["c.py"])), ("c.py", takes(&["d.py"])), ("d.py", takes(&["kit.py"])), ("kit.py", kit.clone())];
    assert_eq!(passed(&borrowed(&deeper)), None, "three files in a row are followed");
    let two = takes(&["kit.py", "cup.py"]);
    assert_eq!(passed(&[("hub.py", &two), ("kit.py", &kit), ("cup.py", &other)]), None, "two files declare it");
    let round = [("hub.py", takes(&["b.py", "c.py"])), ("b.py", takes(&["kit.py"])), ("c.py", takes(&["hub.py", "a.py"])), ("kit.py", kit.clone())];
    assert_eq!(passed(&borrowed(&round)), found("kit.py", 2), "neither the hub nor the file that asks is asked again");
}

#[test]
fn only_an_import_that_takes_everything_carries_the_name() {
    let kit = functions(&["wash", "pass"]);
    let listed = imports(&[import("kit.py", r#""specifiers":["wash"]"#)]);
    assert_eq!(passed(&[("hub.py", &listed), ("kit.py", &kit)]), None);
    let run = imports(&[import("kit.py", r#""isNamespace":true,"executes":true"#)]);
    assert_eq!(passed(&[("hub.py", &run), ("kit.py", &kit)]), None, "a script that it runs");
    let own = list("exports", &[r#"{"name":"wash","kind":"function","line":1}"#]);
    let hub = imports(&[whole("kit.py")]);
    assert_eq!(passed(&[("hub.py", &hub), ("kit.py", &fields(&[&kit, &own]))]), None, "the module exports others");
    assert_eq!(passed(&[("hub.py", &hub), ("kit.py", &functions(&["Kit.pass"]))]), None, "a member is no name of the module");
}

#[test]
fn a_name_that_a_function_imports_for_itself_has_all_the_imports_that_bind_it() {
    let scope = r#""scope":{"line":2,"endLine":5}"#;
    let of = |rows: &[String], name: &str| {
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &imports(rows))]), |cx| {
            let found = cx.scoped_binders(cx.file_of("a.ts"), cx.name(name)).unwrap();
            found.iter().map(|import| cx.run.text(import.source).to_owned()).collect::<Vec<_>>()
        })
    };
    let (kick, inner) = (r#""specifiers":["kick"]"#, fields(&[r#""specifiers":["kick"]"#, scope]));
    let rows = [import("inner.ts", &inner), import("outer.ts", kick), import("other.ts", r#""specifiers":["pass"]"#)];
    assert_eq!(of(&rows, "kick"), ["outer.ts", "inner.ts"], "those of the whole file go first");
    assert_eq!([of(&rows, "pass"), of(&rows[1..], "kick")], [[""; 0]; 2], "no function binds the name for itself");
    let renamed = fields(&[r#""specifiers":["kick"],"aliases":{"punt":"kick"}"#, scope]);
    assert_eq!(of(&[import("inner.ts", &renamed), import("outer.ts", kick)], "kick"), [""; 0], "the function lists what it renames");
}
