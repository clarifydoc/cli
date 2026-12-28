use super::*;
use crate::languages::imports_share_scope;
use crate::tests::{borrowed, calls, class, classes, fields, function, functions, list, method, named_functions, with_run, Given};
use crate::Stop;
use link_api::Hooks;

/// An import names the file of that path, `garage:` a file outside and `club:` a file that is not analyzed. With a name it
/// is the file of the name. The path of an import in `kits/` leads to no file outside of that directory.
static HOOKS: Hooks = Hooks {
    resolve_import: Some(|_, source, name, cx| cx.file(name.unwrap_or(source))),
    imported_file: Some(|_, source, cx| match source {
        "garage:" => ImportedFile::Outside,
        "club:" => ImportedFile::NotAnalyzed,
        _ => cx.file(source).map_or(ImportedFile::Unknown, ImportedFile::At),
    }),
    foreign_import_target: Some(|source| source.strip_prefix("league/").map(|member| ForeignImport { language: Language::Java, type_name: "League", member })),
    import_confinement: Some(|_, source, _| source.contains("kits/").then(|| "kits".to_string())),
    imported_item_name: Some(|_, source, name, _, _| (source == "pitch.ts").then(|| format!("{source}::{name}"))),
    ..Hooks::NONE
};

const ALL: &str = r#""has":{"resolveImport":true,"importedFile":true,"foreignImportTarget":true,"importedItemName":true}"#;

/// Asks about files in a language that has the functions above.
fn with(files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    with_run(Given::of(&HOOKS, ALL, files), ask);
}

/// An import with more of its fields.
fn import(source: &str, specifiers: &str, more: &str) -> String {
    format!(r#"{{"source": "{source}", "specifiers": [{specifiers}], "isDefault": false, "isNamespace": false, "isType": false, "line": 1{more}}}"#)
}

#[test]
fn a_line_sees_the_imports_of_the_file_and_of_the_functions_that_hold_it() {
    let own = |source: &str, [line, end]: [u32; 2]| import(source, r#""kick""#, &format!(r#", "scope": {{"line": {line}, "endLine": {end}}}"#));
    let plain = list("imports", &[import("b.ts", r#""kick""#, "")]);
    let scoped = list(
        "imports",
        &[own("outer.ts", [2, 9]), import("file.ts", r#""kick""#, ""), own("inner.ts", [4, 6]), own("again.ts", [4, 6]), own("other.ts", [11, 12])],
    );
    with(&[("a.ts", &plain), ("b.ts", &scoped)], |cx| {
        let seen = |file: &str, line| cx.imports_at_line(cx.file_of(file), line).iter().map(|import| cx.run.text(import.source)).collect::<Vec<_>>().join(" ");
        assert_eq!(seen("a.ts", Some(3)), "b.ts");
        assert_eq!(seen("b.ts", Some(5)), "again.ts inner.ts outer.ts file.ts", "the innermost first, and of one function the last");
        assert_eq!(seen("b.ts", Some(9)), "outer.ts file.ts");
        assert_eq!(seen("b.ts", Some(10)), "file.ts");
        assert_eq!([None, Some(0)].map(|line| seen("b.ts", line)), ["outer.ts file.ts inner.ts again.ts other.ts"; 2], "no line asks for no function");
    });
}

#[test]
fn an_import_of_a_function_lists_what_it_renames_only_where_no_other_import_binds_it() {
    let own =
        |[line, end]: [u32; 2]| import("cup.ts", r#""Cup","Match""#, &format!(r#","aliases":{{"Cup":"Match"}},"scope":{{"line":{line},"endLine":{end}}}"#));
    let whole = |source: &str, name: &str| import(source, &format!("\"{name}\""), "");
    let files = [
        ("a.ts", list("imports", &[whole("league.ts", "Match"), own([2, 9])])),
        ("b.ts", list("imports", &[whole("league.ts", "Club"), own([2, 9])])),
        ("c.ts", list("imports", &[whole("league.ts", "Club"), own([2, 9]), import("other.ts", r#""Match""#, r#","scope":{"line":20,"endLine":29}"#)])),
        ("d.ts", list("imports", &[own([2, 9]), import("other.ts", r#""Side","Match""#, r#","aliases":{"Side":"Match"}"#)])),
    ];
    with(&borrowed(&files), |cx| {
        let listing = |file: &str, name: &str, line| {
            let imports = cx.imports_at_line(cx.file_of(file), line);
            let of_name = imports.iter().filter(|import| imports.lists(cx.run, import, cx.name(name)));
            of_name.map(|import| cx.run.text(import.source)).collect::<Vec<_>>().join(" ")
        };
        assert_eq!([listing("a.ts", "Match", Some(5)), listing("a.ts", "Cup", Some(5))], ["league.ts", "cup.ts"]);
        assert_eq!(listing("a.ts", "Match", None), "league.ts cup.ts", "without a line the rows stay as they are written");
        assert_eq!(listing("b.ts", "Match", Some(5)), "cup.ts");
        assert_eq!(listing("c.ts", "Match", Some(5)), "", "the other function binds it, at whatever line");
        assert_eq!(listing("d.ts", "Match", Some(5)), "cup.ts other.ts", "the other only renames it too");
    });
}

#[test]
fn an_import_path_leads_to_a_file_of_the_run() {
    with(&[("a.ts", ""), ("b.ts", "")], |cx| {
        let path = |source: &str| cx.import_path(cx.name(source), cx.file_of("a.ts"));
        assert_eq!(path("b.ts").unwrap(), Some(cx.file_of("b.ts")));
        assert_eq!([path("none.ts").unwrap(), path("none.ts").unwrap()], [None, None], "a miss is kept as one");
        assert_eq!([path("garage:").unwrap(), path("club:").unwrap()], [None, None], "the general rules are not asked after the language");
    });
    // Two files of one path without the ending: the first has it.
    with_run(Given::of(&HOOKS, ALL, &[("a.ts", ""), ("b.d.ts", ""), ("b.ts", "")]), |cx| {
        assert_eq!(cx.import_path(cx.name("b.ts"), cx.file_of("a.ts")).unwrap(), Some(cx.file_of("b.ts")));
    });
}

#[test]
fn an_import_that_names_a_declared_module_is_read_by_its_language_first() {
    let files = [("a.ts", ""), ("b.ts", ""), ("b/c.ts", "")];
    let path = |stated: &str, source: &str| {
        let mut found = None;
        with_run(Given::of(&HOOKS, stated, &files), |cx| {
            found = cx.import_path(cx.name(source), cx.file_of("a.ts")).unwrap().map(|file| cx.run.path(file).to_string())
        });
        found
    };
    let declared = r#""has": {"resolveImport": true}, "importsNameDeclarations": true"#;
    assert_eq!(path(declared, "b.ts").as_deref(), Some("b.ts"));
    assert_eq!(path(declared, "./b/c.ts").as_deref(), Some("b/c.ts"), "what the language does not know the general rules read");
    assert_eq!(path(r#""has": {"resolveImport": true}"#, "b.ts"), path(r#""has": {}"#, "b.ts"), "a language that spells paths is not asked");
}

#[test]
fn an_import_leads_to_no_file_outside_the_directory_it_is_confined_to() {
    let stated = r#""has": {"importConfinement": true, "resolveImport": true}"#;
    let files = [("a.ts", ""), ("kits/home.ts", ""), ("kits2/home.ts", ""), ("cup/home.ts", ""), ("cup/kits/away.ts", "")];
    with_run(Given::of(&HOOKS, stated, &files), |cx| {
        let within = |source: &str, file: &str, name: Option<&str>| {
            cx.within_import_confinement(cx.name(source), cx.file_of("a.ts"), cx.file_of(file), name.map(|name| cx.name(name))).unwrap()
        };
        assert_eq!([within("kits/home", "kits/home.ts", None), within("home", "cup/home.ts", None)], [true; 2]);
        assert_eq!([within("kits/home", "kits2/home.ts", None), within("kits/home", "cup/home.ts", Some(""))], [false; 2]);
        // The name of the hook above is the path of the file it finds.
        assert_eq!([within("kits/home", "cup/home.ts", Some("cup/home.ts")), within("kits/home", "cup/home.ts", Some("home"))], [true, false]);
        let path = |source: &str| cx.import_path(cx.name(source), cx.file_of("a.ts")).unwrap();
        assert_eq!([path("./kits/home.ts"), path("./cup/kits/away.ts")], [Some(cx.file_of("kits/home.ts")), None]);
    });
}

#[test]
fn a_file_that_declares_another_package_than_the_import_spells_is_not_the_one_of_the_import() {
    let club = r#""packageName": "league.clubs", "classes": [{"name": "Club", "line": 1, "endLine": 2}]"#;
    with(&[("a.ts", ""), ("club.ts", club), ("plain.ts", "")], |cx| {
        let other = |source: &str, relative_to: &str| cx.imports_other_package(source, cx.file_of("club.ts"), relative_to);
        assert_eq!(["league.clubs", "league.clubs.Club", "league.clubs.Kit"].map(|source| other(source, "")), [false; 3]);
        assert_eq!(["cup.clubs.Club", "league.clubsides.Club", "clubs.Club"].map(|source| other(source, "")), [true; 3]);
        assert_eq!([other("clubs.Club", "league"), other("clubs", "league.cup"), other("Club", "league.clubs")], [false; 3]);
        assert_eq!([other("clubs.Kit", "league"), other("clubs.Club", "cup.league")], [true; 2], "only a type of the file ends such a path");
        assert!(!cx.imports_other_package("cup.Club", cx.file_of("plain.ts"), ""), "a file without a package says nothing");
    });
}

#[test]
fn an_import_without_a_name_is_another_question_than_one_with_any() {
    with(&[("a.ts", ""), ("b.ts", ""), ("c.ts", "")], |cx| {
        let from = cx.file_of("a.ts");
        let of = |name: Option<&str>| cx.resolve_import(from, cx.name("b.ts"), name.map(|name| cx.name(name))).unwrap();
        for _ in 0..2 {
            assert_eq!(of(None), Some(cx.file_of("b.ts")));
            assert_eq!(of(Some("c.ts")), Some(cx.file_of("c.ts")));
            assert_eq!([of(Some("")), of(Some("none.ts"))], [None, None], "the empty name is a name for who asks");
        }
    });
}

#[test]
fn an_import_of_a_member_of_another_language_leads_to_the_one_file_that_declares_the_type() {
    let league = |name: &str, line: u32| classes(&[class(name, [line, line + 5], &[method("kickOff", line + 1), method("Pause", line + 2)], "")]);
    let of = |language: &str, more: &str, second: &str, source: &str| {
        let stated = fields(&[r#""has":{"foreignImportTarget":true}"#, more]);
        let play = functions(&[function("play", [1, 9], &calls("kick", 3, ""))]);
        let files = [("a.ts", play), ("League.java", league("League", 10)), ("Second.java", second.to_owned())];
        let files = borrowed(&files);
        with_run(Given { language, hooks: &HOOKS, stated: &stated, files: &files, ..Given::default() }, |cx| {
            match cx.foreign_import_member(cx.site("a.ts", "play", 3), cx.name(source)).unwrap() {
                Told::Unsaid => "no member".to_owned(),
                Told::Nothing => "no link".to_owned(),
                Told::Is(link) => {
                    assert_eq!((link.strategy, link.confidence), (SymbolLinkStrategy::ImportFile, Some(Confidence::Extracted)));
                    format!("{} {} {}", cx.run.path(link.target_file), cx.run.texts.get(link.target_symbol), link.target_line)
                }
            }
        })
    };
    let folds = r#""caseInsensitiveNames":true"#;
    assert_eq!(of("java", "", "", "club"), "no member");
    assert_eq!(of("java", "", "", "league/kickOff"), "League.java League.kickOff 11");
    assert_eq!(of("typescript", "", "", "league/kickOff"), "no link", "the type is of no file in that language");
    assert_eq!(of("java", "", "", "league/pause"), "no link", "case tells the names apart");
    assert_eq!(of("java", folds, "", "league/pause"), "League.java League.Pause 12");
    assert_eq!(of("java", "", &league("LEAGUE", 60), "league/kickOff"), "League.java League.kickOff 11");
    assert_eq!(of("java", folds, &league("LEAGUE", 60), "league/kickOff"), "no link", "two files declare the type");
}

#[test]
fn an_item_keeps_the_name_that_its_file_has_for_it() {
    with(&[("a.ts", ""), ("pitch.ts", "")], |cx| {
        let keep = |text: &str| cx.name(text);
        let named = |source: &str| cx.imported_item_name_in(cx.file_of("a.ts"), keep(source), keep("sweep"), cx.file_of("pitch.ts")).unwrap();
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
    let exports = list("exports", &rows);
    with(&[("a.ts", &exports)], |cx| {
        let renamed = |name: &str| cx.renamed_export(cx.file_of("a.ts"), cx.name(name)).map(|name| cx.run.texts.get(name));
        assert_eq!(["sweep", "kick"].map(renamed), [Some("tidy"), Some("strike")]);
        assert_eq!(["pass", "lift", "turn", "none"].map(renamed), [None; 4], "a row that names a module is a re-export of that");
    });
}

#[test]
fn a_part_knows_its_libraries_in_the_order_of_the_files() {
    let part = |module: &str, more: &str| list("imports", &[import(module, "", &format!(r#", "inScope": {{"module": "{module}"{more}}}"#))]);
    let (shared, own, alone) = (part("part.ts", r#", "shared": true"#), part("own.ts", r#", "shared": true"#), part("part.ts", ""));
    with(&[("z.ts", &shared), ("a.ts", &shared), ("own.ts", &own), ("plain.ts", &alone), ("part.ts", "")], |cx| {
        let libraries = |path: &str| cx.scope_libraries(cx.file_of(path)).unwrap().iter().map(|file| cx.run.path(*file)).collect::<Vec<_>>();
        assert_eq!(libraries("part.ts"), ["z.ts", "a.ts"], "an import that shares nothing makes no library");
        assert_eq!([libraries("own.ts"), libraries("a.ts")], [vec![""; 0], vec![]], "a file is no part of itself");
    });
}

#[test]
fn the_first_name_of_a_default_import_is_the_default() {
    let named = import("b.ts", r#""tyre""#, r#", "aliases": {"tyre": "default", "rim": "wheel"}"#);
    let whole = import("b.ts", r#""pump", "hose""#, "").replace(r#""isDefault": false"#, r#""isDefault": true"#);
    with(&[("a.ts", &format!(r#""imports": [{whole}, {named}]"#))], |cx| {
        let imports = cx.run.imports_of(cx.file_of("a.ts"));
        let default = |at: usize, name: &str| cx.default_binding(&imports[at], cx.name(name));
        assert_eq!([default(0, "pump"), default(0, "hose"), default(1, "tyre"), default(1, "rim")], [true, false, true, false]);
        let model = cx.run.model();
        let own = |name: &str| cx.own_value(imports[1].aliases(model), cx.name(name)).map(|name| cx.run.texts.get(name));
        assert_eq!([own("rim"), own("constructor"), own("never written")], [Some("wheel"), None, None]);
    });
}

#[test]
fn what_a_language_states_decides_over_its_imports() {
    let files = [("a.ts", ""), ("b.ts", "")];
    let path = |cx: Cx, source: &str| cx.import_path(cx.name(source), cx.file_of("a.ts"));
    with_run(Given::of(&HOOKS, r#""has": {"importedFile": true}"#, &files), |cx| {
        assert_eq!(path(cx, "./b.ts").unwrap(), Some(cx.file_of("b.ts")), "the general rules have what the language leaves to them");
        assert_eq!(cx.member_module_stems(Language::Typescript), None);
        assert!(!imports_share_scope(cx.run, Language::Typescript));
    });
    let clubs = [("a.ts", ""), ("b.ts", r#""packageName": "league""#)];
    with_run(
        Given::of(
            &HOOKS,
            r#""has": {}, "nestedPackageLookup": true, "submodulesAreMembers": true, "directoryIndexStems": ["index"], "importsShareScope": true"#,
            &clubs,
        ),
        |cx| {
            assert_eq!(path(cx, "./b.ts").unwrap(), None, "the import does not spell the package of the file");
            assert_eq!(path(cx, "./none").unwrap(), None);
            assert!(cx.member_module_stems(Language::Typescript).is_some());
            assert!(imports_share_scope(cx.run, Language::Typescript));
        },
    );
}

/// `export { name } from "source"`, with more of its fields.
fn handed_on(name: &str, more: &str) -> String {
    format!(r#"{{"name": "{name}", "kind": "re-export", "line": 1{more}}}"#)
}

fn from(source: &str) -> String {
    format!(r#", "source": "{source}""#)
}

/// The file and the name of what was found.
fn found<'r>(cx: Cx<'r, '_>, of: Res<Option<Defined>>) -> Result<Option<(&'r str, &'r str)>, Stop> {
    of.map(|found| found.map(|found| (cx.run.path(found.file), cx.run.texts.get(found.def.name))))
}

#[test]
fn a_barrel_leads_to_the_file_that_declares_the_name() {
    let files = [
        ("all.ts", list("exports", &[handed_on("kick", &from("half.ts")), handed_on("none", &from("lost.ts")), handed_on("own", &from("all.ts"))])),
        ("half.ts", list("exports", &[handed_on("kick", &(from("pitch.ts") + r#", "sourceName": "strike""#))])),
        ("pitch.ts", named_functions(&["strike"])),
        ("plain.ts", named_functions(&["kick"])),
    ];
    with(&borrowed(&files), |cx| {
        let forwarded = |path: &str, name: &str| found(cx, cx.forwarded_definition(cx.file_of(path), cx.name(name)));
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
    let clause = imported + &list("exports", &[handed_on("kick", ""), handed_on("pass", ""), handed_on("shot", r#", "sourceName": "kick""#)]);
    with(&[("a.ts", &clause), ("pitch.ts", &named_functions(&["kick", "strike"]))], |cx| {
        let forwarded = |name: &str| found(cx, cx.forwarded_definition(cx.file_of("a.ts"), cx.name(name)));
        assert_eq!([forwarded("kick").unwrap(), forwarded("pass").unwrap()], [Some(("pitch.ts", "kick")), Some(("pitch.ts", "strike"))]);
        assert_eq!(forwarded("shot").unwrap(), Some(("pitch.ts", "kick")));
    });
}

#[test]
fn a_clause_that_renames_gives_out_the_declaration_of_the_file() {
    let clause =
        named_functions(&["kick"]) + ", " + &list("exports", &[handed_on("shot", r#", "sourceName": "kick""#), handed_on("lob", r#", "sourceName": "none""#)]);
    with(&[("a.ts", &clause)], |cx| {
        let forwarded = |name: &str| found(cx, cx.forwarded_definition(cx.file_of("a.ts"), cx.name(name))).unwrap();
        assert_eq!([forwarded("shot"), forwarded("lob")], [Some(("a.ts", "kick")), None]);
    });
}

#[test]
fn everything_of_a_module_is_handed_on_but_its_default_and_what_it_keeps() {
    let row = |name: &str, kind: &str| format!(r#"{{"name": "{name}", "kind": "{kind}", "line": 1}}"#);
    let lists = |rows: &[String]| named_functions(&["kick", "pass", "rest"]) + ", " + &list("exports", rows);
    let files = [
        ("all.ts", list("exports", &[handed_on("*", &from("b.ts"))])),
        ("open.ts", list("exports", &[handed_on("*", &from("plain.ts"))])),
        ("own.ts", list("exports", &[handed_on("*", "")])),
        ("b.ts", lists(&[row("kick", "function"), row("default", "default"), handed_on("pass", &from("c.ts"))])),
        ("c.ts", named_functions(&["pass"])),
        ("plain.ts", named_functions(&["_rest"])),
    ];
    with(&borrowed(&files), |cx| {
        let forwarded = |path: &str, name: &str| found(cx, cx.forwarded_definition(cx.file_of(path), cx.name(name))).unwrap();
        assert_eq!([forwarded("all.ts", "kick"), forwarded("all.ts", "rest")], [Some(("b.ts", "kick")), None], "it exports the one and not the other");
        assert_eq!(forwarded("all.ts", "pass"), Some(("c.ts", "pass")), "what it only hands on it does not have itself");
        assert_eq!([forwarded("all.ts", "default"), forwarded("own.ts", "kick")], [None; 2]);
        assert_eq!(forwarded("open.ts", "_rest"), Some(("plain.ts", "_rest")), "a module that states no exports hands all on");
    });
}

#[test]
fn a_name_for_a_whole_module_is_no_definition_of_it() {
    let rows = [handed_on("cups", &(from("b.ts") + r#", "sourceName": "*""#)), handed_on("leagues", "")];
    let import = import("b.ts", r#""leagues""#, "").replace(r#""isNamespace": false"#, r#""isNamespace": true"#).replace(r#""line": 1"#, r#""line": 7"#);
    with(&[("a.ts", &format!(r#""imports": [{import}], {}"#, list("exports", &rows))), ("b.ts", "")], |cx| {
        let whole = |name: &str| cx.definition_in(cx.file_of("a.ts"), cx.name(name)).unwrap().unwrap();
        let (cups, leagues) = (whole("cups"), whole("leagues"));
        assert_eq!([cups, leagues].map(|whole| (whole.file, whole.def.name, whole.namespace)), [(cx.file_of("b.ts"), cx.name("*"), true); 2]);
        assert_eq!([cups, leagues].map(|whole| (whole.def.line, cx.rest_of(whole.def).end_line)), [(1, 1), (7, 7)]);
        assert_eq!(whole("cups").def.number, cups.def.number, "it is made once for a line");
    });
}

#[test]
fn a_module_that_exports_a_name_twice_hands_on_the_one_that_both_mean() {
    let clause = |paths: &[&str]| list("exports", &paths.iter().map(|path| handed_on("kick", &from(path))).collect::<Vec<_>>());
    let files = [
        ("two.ts", clause(&["b.ts", "c.ts"])),
        ("same.ts", clause(&["b.ts", "lost.ts", "again.ts"])),
        ("again.ts", clause(&["b.ts"])),
        ("round.ts", clause(&["back.ts"])),
        ("back.ts", clause(&["round.ts"])),
        ("b.ts", named_functions(&["kick"])),
        ("c.ts", named_functions(&["kick"])),
    ];
    with(&borrowed(&files), |cx| {
        let forwarded = |path: &str| found(cx, cx.forwarded_definition(cx.file_of(path), cx.name("kick"))).unwrap();
        assert_eq!([forwarded("two.ts"), forwarded("same.ts")], [None, Some(("b.ts", "kick"))]);
        assert_eq!(forwarded("round.ts"), Some(("round.ts", "kick")), "two that hand a name to each other end at the first row");
    });
}

#[test]
fn the_default_of_a_module_is_what_its_export_names() {
    let row = |more: &str| format!(r#"{{"name": "default", "kind": "default", "line": 3{more}}}"#);
    let names = |name: &str| list("exports", &[row(&format!(r#", "sourceName": "{name}""#))]);
    let imported = |path: &str, name: &str, how: &str| {
        list("imports", &[import(path, &format!(r#""{name}""#), "").replace(&format!(r#""{how}": false"#), &format!(r#""{how}": true"#))])
    };
    let files = [
        ("own.ts", named_functions(&["pump"]) + ", " + &names("pump")),
        ("through.ts", imported("own.ts", "hose", "isDefault") + ", " + &names("hose")),
        ("value.ts", list("exports", &[row("")])),
        ("lost.ts", names("gone")),
        ("on.ts", list("exports", &[handed_on("default", &from("own.ts"))])),
        ("none.ts", named_functions(&["pump"])),
        ("asks.ts", imported("on.ts", "pump", "isDefault")),
    ];
    with(&borrowed(&files), |cx| {
        let default = |path: &str| found(cx, cx.default_definition(cx.file_of(path))).unwrap();
        let own = Some(("own.ts", "pump"));
        assert_eq!([default("own.ts"), default("through.ts"), default("on.ts")], [own; 3]);
        assert_eq!([default("value.ts"), default("lost.ts")], [Some(("value.ts", "default")), Some(("lost.ts", "default"))], "a value without a name");
        assert_eq!(default("none.ts"), None);
        assert_eq!(found(cx, cx.imported_definition(cx.file_of("asks.ts"), cx.name("pump"))).unwrap(), own);
        assert_eq!(found(cx, cx.definition_in(cx.file_of("own.ts"), cx.name("default"))).unwrap(), own);
    });
}

#[test]
fn a_chain_of_barrels_is_followed_five_deep() {
    let paths: Vec<String> = (0..8).map(|at| format!("{at}.ts")).collect();
    let holds = |at: usize| if at == 7 { named_functions(&["kick"]) } else { list("exports", &[handed_on("kick", &from(&paths[at + 1]))]) };
    let holds: Vec<String> = (0..8).map(holds).collect();
    let files: Vec<(&str, &str)> = paths.iter().zip(&holds).map(|(path, holds)| (path.as_str(), holds.as_str())).collect();
    with(&files, |cx| {
        let forwarded = |path: &str| found(cx, cx.forwarded_definition(cx.file_of(path), cx.name("kick")));
        assert_eq!(forwarded("1.ts").unwrap(), Some(("7.ts", "kick")));
        assert_eq!(forwarded("0.ts").unwrap(), Some(("6.ts", "kick")), "behind that the last row stands for it");
    });
}

#[test]
fn a_re_export_that_leads_nowhere_is_its_own_row() {
    let [all, half] = ["half.ts", "lost.ts"].map(|path| list("exports", &[handed_on("kick", &from(path))]));
    with(&[("all.ts", &all), ("half.ts", &half)], |cx| {
        assert_eq!(found(cx, cx.forwarded_definition(cx.file_of("all.ts"), cx.name("kick"))).unwrap(), Some(("half.ts", "kick")));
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
        alias("chip", "hit"),
    ];
    let points = r#"{"name": "points", "kind": "variable", "line": 9}"#;
    let holds =
        [named_functions(&["kick", "pass"]), list("imports", &[import("b.ts", r#""strike""#, "")]), list("nameAliases", &aliases), list("exports", &[points])]
            .join(",");
    with(&[("a.ts", &holds), ("b.ts", &named_functions(&["strike"]))], |cx| {
        let aliased = |name: &str| found(cx, cx.aliased_definition(cx.file_of("a.ts"), cx.name(name)));
        assert_eq!([aliased("hit").unwrap(), aliased("twice").unwrap()], [Some(("a.ts", "kick")); 2]);
        assert_eq!(aliased("shoot").unwrap(), Some(("b.ts", "strike")), "the target may be imported");
        assert_eq!([aliased("both").unwrap(), aliased("kick").unwrap()], [None; 2]);
        assert_eq!(aliased("score").unwrap(), None, "an alias of a value stays the value's own name");
        assert_eq!([aliased("self").unwrap(), aliased("gone").unwrap()], [None; 2]);
        assert_eq!(aliased("chip").unwrap(), Some(("a.ts", "kick")), "an alias of an alias");
        assert_eq!(found(cx, cx.forwarded_definition(cx.file_of("a.ts"), cx.name("hit"))).unwrap(), Some(("a.ts", "kick")), "it goes before the exports");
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
    let (holds, kick) = (format!(r#""imports": [{}]"#, rows.join(",")), named_functions(&["kick"]));
    with(&[("a.ts", &holds), ("b.ts", &kick), ("c.ts", &kick), ("d.ts", &kick)], |cx| {
        let imported = |name: &str| found(cx, cx.imported_definition(cx.file_of("a.ts"), cx.name(name)));
        assert_eq!(imported("kick").unwrap(), Some(("d.ts", "kick")), "neither the import of a type nor the one of a function");
        assert_eq!(["own", "gone", "never written"].map(|name| imported(name).unwrap()), [None; 3]);
        assert_eq!(imported("club").unwrap(), Some(("b.ts", "*")));
        assert_eq!(imported("squad").unwrap(), None, "the module exports nothing by default");
    });
}

#[test]
fn an_export_can_give_out_another_name_than_the_declared_one() {
    let holds = format!("{}, {}", named_functions(&["sweep", "pass"]), list("exports", &[handed_on("sweep", r#", "sourceName": "tidy""#)]));
    with(&[("a.ts", &holds)], |cx| {
        let a = cx.file_of("a.ts");
        let exported = |name: &str| cx.exported_symbol(a, cx.name(name), cx.symbol_in(a, cx.name(name)));
        assert!(exported("pass").is_ok_and(|exported| exported.def.is_some() && !exported.renamed));
        assert!(exported("tidy").is_ok_and(|exported| exported.def.is_none()));
        let renamed = exported("sweep").unwrap();
        assert!(renamed.renamed && renamed.def.is_none(), "the file declares no `tidy`: the `sweep` it has is not the exported one");
    });
}
