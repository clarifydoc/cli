use super::*;
use crate::tests::{declared, definition};
use crate::{Caches, Stop, Tables};
use link_api::{ForeignImport, Hooks, Plugin, RunFacts};
use link_shared::FilePathMap;
use model::{FileAnalysis, Model, PluginFactsTable};

/// An import names the file of that path, `garage:` a file outside and `club:` a file that is not analyzed. With a name it
/// is the file of the name.
static HOOKS: Hooks = Hooks {
    resolve_import: Some(|_, source, name, cx| cx.file(name.unwrap_or(source))),
    imported_file: Some(|_, source, cx| match source {
        "garage:" => ImportedFile::Outside,
        "club:" => ImportedFile::NotAnalyzed,
        _ => cx.file(source).map_or(ImportedFile::Unknown, ImportedFile::At),
    }),
    foreign_import_target: Some(|source| source.strip_prefix("league/").map(|member| ForeignImport { language: Language::Java, type_name: "League", member })),
    imported_item_name: Some(|_, source, name, _, _| (source == "pitch.ts").then(|| format!("{source}::{name}"))),
    ..Hooks::NONE
};

/// Asks about files with the fields given for each, in a language that has the functions above.
fn with(files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    with_facts(r#""has": {"resolveImport": true, "importedFile": true, "foreignImportTarget": true, "importedItemName": true}"#, files, ask);
}

/// The same in a language that states these facts.
fn with_facts(facts: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    with_tables(facts, files, |_, _| (), ask);
}

fn with_tables(facts: &str, files: &[(&str, &str)], add: impl FnOnce(&Run, &mut Tables), ask: impl FnOnce(Cx)) {
    let mut model = Model::default();
    let manifests = model::read(&mut model, &format!(r#"{{"typescript": {{{facts}}}}}"#)).unwrap();
    let table = PluginFactsTable { manifests, ..link_api::no_plugin_facts(&mut model) };
    model.list_files(files.iter().map(|(path, _)| *path));
    let mut read = |(path, fields): &(&str, &str)| {
        let missing = |field: &str| if fields.contains(&format!("\"{field}\":")) { String::new() } else { format!(r#", "{field}": []"#) };
        let empty = ["functions", "classes", "imports", "exports"].map(missing).concat();
        let fields = if fields.is_empty() { String::new() } else { format!(", {fields}") };
        model::read(&mut model, &format!(r#"{{"filePath": "{path}", "language": "typescript"{fields}{empty}}}"#)).unwrap()
    };
    let files: Vec<FileAnalysis> = files.iter().map(&mut read).collect();
    let facts = RunFacts { model: &model, files: &files, sub_projects: &[], table: &table };
    let run = Run::new(facts, &[Plugin { language: Language::Typescript, hooks: &HOOKS }]);
    let paths = FilePathMap::new(&run).unwrap();
    let mut tables = declared(&run);
    add(&run, &mut tables);
    let caches = Caches::new(&run);
    ask(Cx { run: &run, paths: &paths, tables: &tables, caches: &caches });
}

/// An import with more of its fields.
fn import(source: &str, specifiers: &str, more: &str) -> String {
    format!(r#"{{"source": "{source}", "specifiers": [{specifiers}], "isDefault": false, "isNamespace": false, "isType": false, "line": 1{more}}}"#)
}

fn at(place: &'static str, line: u32) -> Stop {
    Stop::Outside((place, line))
}

fn file(cx: Cx, path: &str) -> FileId {
    cx.run.file(path).unwrap()
}

#[test]
fn a_line_sees_every_import_of_a_file_whose_functions_import_nothing() {
    let plain = format!(r#""imports": [{}]"#, import("b.ts", r#""kick""#, ""));
    let scoped = format!(r#""imports": [{}]"#, import("b.ts", r#""kick""#, r#", "scope": {"line": 2, "endLine": 5}"#));
    with(&[("a.ts", &plain), ("b.ts", &scoped)], |cx| {
        assert_eq!(cx.imports_at_line(file(cx, "a.ts"), Some(3)).unwrap().len(), 1);
        assert_eq!(cx.imports_at_line(file(cx, "b.ts"), Some(3)).unwrap_err(), at("import-scope", 107));
        assert_eq!([None, Some(0)].map(|line| cx.imports_at_line(file(cx, "b.ts"), line).unwrap().len()), [1, 1], "no line asks for no function");
    });
}

#[test]
fn an_import_path_outside_the_run_stops() {
    with(&[("a.ts", ""), ("b.ts", "")], |cx| {
        let path = |source: &str| cx.import_path(cx.run.texts.keep(source), file(cx, "a.ts"));
        assert_eq!(path("b.ts").unwrap(), Some(file(cx, "b.ts")));
        assert_eq!([path("none.ts").unwrap(), path("none.ts").unwrap()], [None, None], "a miss is kept as one");
        assert_eq!(path("garage:").unwrap_err(), at("symbol-linker", 8094));
        assert_eq!(path("club:").unwrap_err(), at("symbol-linker", 8095));
    });
}

#[test]
fn an_import_without_a_name_is_another_question_than_one_with_any() {
    with(&[("a.ts", ""), ("b.ts", ""), ("c.ts", "")], |cx| {
        let from = file(cx, "a.ts");
        let of = |name: Option<&str>| cx.resolve_import(from, cx.run.texts.keep("b.ts"), name.map(|name| cx.run.texts.keep(name))).unwrap();
        for _ in 0..2 {
            assert_eq!(of(None), Some(file(cx, "b.ts")));
            assert_eq!(of(Some("c.ts")), Some(file(cx, "c.ts")));
            assert_eq!([of(Some("")), of(Some("none.ts"))], [None, None], "the empty name is a name for who asks");
        }
    });
}

#[test]
fn a_member_of_another_language_stops() {
    with(&[("a.ts", "")], |cx| {
        let foreign = |source: &str| cx.foreign_import_member(file(cx, "a.ts"), cx.run.texts.keep(source));
        assert_eq!(foreign("club").unwrap(), ());
        assert_eq!(foreign("league/kickOff").unwrap_err(), at("symbol-linker", 13871));
        let namespaced = |source: &str| cx.imported_namespaced_function(file(cx, "a.ts"), cx.run.texts.keep(source), None);
        assert_eq!(namespaced("club/kick").unwrap(), ());
        assert_eq!(namespaced(r"Club\kick").unwrap_err(), at("symbol-linker", 16653));
    });
}

#[test]
fn an_item_keeps_the_name_that_its_file_has_for_it() {
    with(&[("a.ts", ""), ("pitch.ts", "")], |cx| {
        let keep = |text: &str| cx.run.texts.keep(text);
        let named = |source: &str| cx.imported_item_name_in(file(cx, "a.ts"), keep(source), keep("sweep"), file(cx, "pitch.ts")).unwrap();
        assert_eq!([named("pitch.ts"), named("a.ts")], [Some(keep("pitch.ts::sweep")), None]);
    });
}

#[test]
fn the_first_row_of_a_name_says_whether_the_export_renames() {
    let row = |name: &str, more: &str| format!(r#"{{"name": "{name}", "kind": "re-export", "line": 1{more}}}"#);
    let rows = [
        row("sweep", r#", "sourceName": "tidy""#),
        row("pass", ""),
        row("pass", r#", "sourceName": "shoot""#),
        row("kick", r#", "sourceName": "strike""#),
        row("kick", ""),
        row("lift", r#", "sourceName": "raise", "source": "./b""#),
        row("turn", r#", "sourceName": """#),
    ];
    let exports = format!(r#""exports": [{}]"#, rows.join(","));
    with(&[("a.ts", &exports)], |cx| {
        let renamed = |name: &str| cx.renamed_export(file(cx, "a.ts"), cx.run.texts.keep(name)).map(|name| cx.run.texts.get(name));
        assert_eq!(["sweep", "kick"].map(renamed), [Some("tidy"), Some("strike")]);
        assert_eq!(["pass", "lift", "turn", "none"].map(renamed), [None; 4], "a row that names a module is a re-export of that");
    });
}

#[test]
fn a_part_knows_its_libraries_in_the_order_of_the_files() {
    let part = |module: &str, more: &str| format!(r#""imports": [{}]"#, import(module, "", &format!(r#", "inScope": {{"module": "{module}"{more}}}"#)));
    let (shared, own, alone) = (part("part.ts", r#", "shared": true"#), part("own.ts", r#", "shared": true"#), part("part.ts", ""));
    with(&[("z.ts", &shared), ("a.ts", &shared), ("own.ts", &own), ("plain.ts", &alone), ("part.ts", "")], |cx| {
        let libraries = |path: &str| cx.scope_libraries(file(cx, path)).unwrap().iter().map(|file| cx.run.path(*file)).collect::<Vec<_>>();
        assert_eq!(libraries("part.ts"), ["z.ts", "a.ts"], "an import that shares nothing makes no library");
        assert_eq!([libraries("own.ts"), libraries("a.ts")], [vec![""; 0], vec![]], "a file is no part of itself");
    });
}

#[test]
fn the_first_name_of_a_default_import_is_the_default() {
    let named = import("b.ts", r#""tyre""#, r#", "aliases": {"tyre": "default", "rim": "wheel"}"#);
    let whole = import("b.ts", r#""pump", "hose""#, "").replace(r#""isDefault": false"#, r#""isDefault": true"#);
    with(&[("a.ts", &format!(r#""imports": [{whole}, {named}]"#))], |cx| {
        let imports = cx.run.imports_of(file(cx, "a.ts"));
        let default = |at: usize, name: &str| cx.default_binding(&imports[at], cx.run.texts.keep(name));
        assert_eq!([default(0, "pump"), default(0, "hose"), default(1, "tyre"), default(1, "rim")], [true, false, true, false]);
        let model = cx.run.model();
        let own = |name: &str| cx.own_value(imports[1].aliases(model), cx.run.texts.keep(name)).map(|name| cx.run.texts.get(name));
        assert_eq!([own("rim"), own("constructor"), own("never written")], [Some("wheel"), None, None]);
    });
}

#[test]
fn a_fact_of_a_language_that_no_import_met_stops() {
    let files = [("a.ts", ""), ("b.ts", "")];
    let path = |cx: Cx, source: &str| cx.import_path(cx.run.texts.keep(source), file(cx, "a.ts"));
    with_facts(r#""has": {"importedFile": true}"#, &files, |cx| {
        assert_eq!(path(cx, "./b.ts").unwrap(), Some(file(cx, "b.ts")), "the general rules have what the language leaves to them");
        cx.member_module_stems(Language::Typescript).unwrap();
        cx.project_static_scopes(Language::Typescript).unwrap();
        assert!(!imports_share_scope(cx.run, Language::Typescript));
    });
    with_facts(r#""has": {}, "nestedPackageLookup": true, "submodulesAreMembers": true, "importsShareScope": true"#, &files, |cx| {
        assert_eq!(path(cx, "./b.ts").unwrap_err(), at("symbol-linker", 8109));
        assert_eq!(path(cx, "./none").unwrap(), None);
        assert_eq!(cx.member_module_stems(Language::Typescript).unwrap_err(), at("symbol-linker", 16335));
        assert_eq!(cx.project_static_scopes(Language::Typescript).unwrap_err(), at("symbol-linker", 17408));
        assert!(imports_share_scope(cx.run, Language::Typescript));
    });
    with_facts(r#""has": {"resolveImport": true}, "importsNameDeclarations": true"#, &files, |cx| {
        assert_eq!(path(cx, "./b.ts").unwrap_err(), at("symbol-linker", 8065));
    });
}

/// Functions of these names, on the lines 1, 2 and so on.
fn functions(names: &[&str]) -> String {
    let one = |(at, name): (usize, &&str)| format!(r#"{{"name": "{name}", "line": {}, "endLine": {0}, "params": [], "calls": []}}"#, at + 1);
    format!(r#""functions": [{}]"#, names.iter().enumerate().map(one).collect::<Vec<_>>().join(","))
}

/// `export { name } from "source"`, with more of its fields.
fn handed_on(name: &str, more: &str) -> String {
    format!(r#"{{"name": "{name}", "kind": "re-export", "line": 1{more}}}"#)
}

fn from(source: &str) -> String {
    format!(r#", "source": "{source}""#)
}

fn exports(rows: &[String]) -> String {
    format!(r#""exports": [{}]"#, rows.join(","))
}

/// The file and the name of what was found.
fn found<'r>(cx: Cx<'r, '_>, of: Res<Option<Defined<'r>>>) -> Result<Option<(&'r str, &'r str)>, Stop> {
    of.map(|found| found.map(|found| (cx.run.path(found.file), cx.run.texts.get(found.def.name))))
}

#[test]
fn a_barrel_leads_to_the_file_that_declares_the_name() {
    let files = [
        ("all.ts", exports(&[handed_on("kick", &from("half.ts")), handed_on("none", &from("lost.ts")), handed_on("own", &from("all.ts"))])),
        ("half.ts", exports(&[handed_on("kick", &(from("pitch.ts") + r#", "sourceName": "strike""#))])),
        ("pitch.ts", functions(&["strike"])),
        ("plain.ts", functions(&["kick"])),
    ];
    with(&files.each_ref().map(|(path, holds)| (*path, holds.as_str())), |cx| {
        let forwarded = |path: &str, name: &str| found(cx, cx.forwarded_definition(file(cx, path), cx.name(name)));
        for _ in 0..2 {
            assert_eq!(forwarded("all.ts", "kick").unwrap(), Some(("pitch.ts", "strike")), "asked again, the kept answer is the same");
            assert_eq!([forwarded("all.ts", "none").unwrap(), forwarded("all.ts", "own").unwrap(), forwarded("all.ts", "pass").unwrap()], [None; 3]);
        }
        assert_eq!(forwarded("plain.ts", "kick").unwrap(), None, "a declaration is no re-export");
    });
}

#[test]
fn a_name_without_a_module_is_the_one_the_file_imports() {
    let imported = format!(r#""imports": [{}], "#, import("pitch.ts", r#""kick", "pass""#, r#", "aliases": {"pass": "strike"}"#));
    let clause = imported + &exports(&[handed_on("kick", ""), handed_on("pass", ""), handed_on("shot", r#", "sourceName": "kick""#)]);
    with(&[("a.ts", &clause), ("pitch.ts", &functions(&["kick", "strike"]))], |cx| {
        let forwarded = |name: &str| found(cx, cx.forwarded_definition(file(cx, "a.ts"), cx.name(name)));
        assert_eq!([forwarded("kick").unwrap(), forwarded("pass").unwrap()], [Some(("pitch.ts", "kick")), Some(("pitch.ts", "strike"))]);
        assert_eq!(forwarded("shot").unwrap_err(), at("symbol-linker", 16424));
    });
}

#[test]
fn a_re_export_of_a_kind_that_no_run_met_stops() {
    let of = |rows: &[String], line: u32| {
        with(&[("a.ts", &exports(rows)), ("b.ts", &functions(&["kick"])), ("c.ts", &functions(&["kick"]))], |cx| {
            assert_eq!(found(cx, cx.forwarded_definition(file(cx, "a.ts"), cx.name("kick"))).unwrap_err(), at("symbol-linker", line));
        });
    };
    of(&[handed_on("*", &from("b.ts"))], 16417);
    of(&[handed_on("kick", &(from("b.ts") + r#", "sourceName": "*""#))], 16430);
    of(&[handed_on("kick", &(from("b.ts") + r#", "sourceName": "default""#))], 16504);
    of(&[handed_on("kick", &(from("b.ts") + r#", "sourceName": "pass""#))], 16507);
    of(&[handed_on("kick", &from("b.ts")), handed_on("kick", &from("c.ts"))], 16437);
}

#[test]
fn files_that_hand_a_name_to_each_other_stop() {
    let to = |path: &str| exports(&[handed_on("kick", &from(path))]);
    with(&[("a.ts", &to("b.ts")), ("b.ts", &to("a.ts"))], |cx| {
        assert_eq!(found(cx, cx.forwarded_definition(file(cx, "a.ts"), cx.name("kick"))).unwrap_err(), at("symbol-linker", 16409));
    });
}

#[test]
fn a_chain_of_barrels_is_followed_five_deep() {
    let paths: Vec<String> = (0..8).map(|at| format!("{at}.ts")).collect();
    let holds = |at: usize| if at == 7 { functions(&["kick"]) } else { exports(&[handed_on("kick", &from(&paths[at + 1]))]) };
    let holds: Vec<String> = (0..8).map(holds).collect();
    let files: Vec<(&str, &str)> = paths.iter().zip(&holds).map(|(path, holds)| (path.as_str(), holds.as_str())).collect();
    with(&files, |cx| {
        let forwarded = |path: &str| found(cx, cx.forwarded_definition(file(cx, path), cx.name("kick")));
        assert_eq!(forwarded("1.ts").unwrap(), Some(("7.ts", "kick")));
        assert_eq!(forwarded("0.ts").unwrap_err(), at("symbol-linker", 16409));
    });
}

#[test]
fn a_re_export_that_leads_nowhere_is_its_own_row() {
    let row = |run: &Run, tables: &mut Tables| {
        let (path, name) = (run.file("half.ts").unwrap(), run.texts.keep("kick"));
        tables.symbols.definitions.set(path, name, SymbolDef { flags: SymbolDef::REEXPORT, ..definition(name, 4) });
    };
    let [all, half] = ["half.ts", "lost.ts"].map(|path| exports(&[handed_on("kick", &from(path))]));
    with_tables(r#""has": {"resolveImport": true}"#, &[("all.ts", &all), ("half.ts", &half)], row, |cx| {
        assert_eq!(found(cx, cx.forwarded_definition(file(cx, "all.ts"), cx.name("kick"))).unwrap(), Some(("half.ts", "kick")));
    });
}

#[test]
fn an_alias_is_the_function_it_names() {
    let alias = |name: &str, target: &str| format!(r#"{{"name": "{name}", "target": "{target}", "line": 1}}"#);
    let aliases = [
        alias("hit", "kick"),
        alias("shoot", "strike"),
        alias("both", "kick"),
        alias("both", "pass"),
        alias("twice", "kick"),
        alias("twice", "kick"),
        alias("self", "self"),
        alias("gone", "nothing"),
        alias("score", "points"),
    ];
    let holds = format!(r#"{}, "imports": [{}], "nameAliases": [{}]"#, functions(&["kick", "pass"]), import("b.ts", r#""strike""#, ""), aliases.join(","));
    let value = |run: &Run, tables: &mut Tables| {
        let name = run.texts.keep("points");
        tables.symbols.definitions.set(run.file("a.ts").unwrap(), name, definition(name, 9));
    };
    with_tables(r#""has": {"resolveImport": true}"#, &[("a.ts", &holds), ("b.ts", &functions(&["strike"]))], value, |cx| {
        let aliased = |name: &str| found(cx, cx.aliased_definition(file(cx, "a.ts"), cx.name(name)));
        assert_eq!([aliased("hit").unwrap(), aliased("twice").unwrap()], [Some(("a.ts", "kick")); 2]);
        assert_eq!(aliased("shoot").unwrap(), Some(("b.ts", "strike")), "the target may be imported");
        assert_eq!([aliased("both").unwrap(), aliased("kick").unwrap()], [None; 2]);
        assert_eq!(aliased("score").unwrap(), None, "an alias of a value stays the value's own name");
        assert_eq!([aliased("self").unwrap_err(), aliased("gone").unwrap_err()], [16453, 16456].map(|line| at("symbol-linker", line)));
        assert_eq!(found(cx, cx.forwarded_definition(file(cx, "a.ts"), cx.name("hit"))).unwrap(), Some(("a.ts", "kick")), "it goes before the exports");
    });
}

#[test]
fn a_name_is_the_one_of_the_first_import_that_binds_it() {
    let rows = [
        import("b.ts", r#""kick""#, "").replace(r#""isType": false"#, r#""isType": true"#),
        import("c.ts", r#""kick""#, r#", "scope": {"line": 2, "endLine": 5}"#),
        import("d.ts", r#""kick""#, ""),
        import("b.ts", r#""kick""#, ""),
        import("a.ts", r#""own""#, ""),
        import("lost.ts", r#""gone""#, ""),
        import("b.ts", r#""club""#, "").replace(r#""isNamespace": false"#, r#""isNamespace": true"#),
        import("b.ts", r#""squad""#, "").replace(r#""isDefault": false"#, r#""isDefault": true"#),
    ];
    let (holds, kick) = (format!(r#""imports": [{}]"#, rows.join(",")), functions(&["kick"]));
    with(&[("a.ts", &holds), ("b.ts", &kick), ("c.ts", &kick), ("d.ts", &kick)], |cx| {
        let imported = |name: &str| found(cx, cx.imported_definition(file(cx, "a.ts"), cx.name(name)));
        assert_eq!(imported("kick").unwrap(), Some(("d.ts", "kick")), "neither the import of a type nor the one of a function");
        assert_eq!(["own", "gone", "never written"].map(|name| imported(name).unwrap()), [None; 3]);
        assert_eq!([imported("club").unwrap_err(), imported("squad").unwrap_err()], [16543, 16544].map(|line| at("symbol-linker", line)));
    });
}

#[test]
fn an_export_that_renames_a_declared_name_stops() {
    let holds = format!("{}, {}", functions(&["sweep", "pass"]), exports(&[handed_on("sweep", r#", "sourceName": "tidy""#)]));
    with(&[("a.ts", &holds)], |cx| {
        let a = file(cx, "a.ts");
        let exported = |name: &str| cx.exported_symbol(a, cx.name(name), cx.symbol_in(a, cx.name(name)).unwrap());
        assert!(exported("pass").is_ok_and(|exported| exported.def.is_some() && !exported.renamed));
        assert!(exported("tidy").is_ok_and(|exported| exported.def.is_none()));
        assert_eq!(exported("sweep").unwrap_err(), at("symbol-linker", 16473));
    });
}
