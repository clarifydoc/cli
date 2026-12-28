use super::*;
use crate::tables::PackageProject;
use crate::tests::{borrowed, class, fields, function, importing, list, paths, with_run, with_tables, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use link_api::{Hooks, ImportedDirectory, NumberTable, Package, PackageRules, Run};
use model::PackageEcosystem;

/// An import names the file of its path, or the file of each name it lists where the test says that the language has a rule
/// for that. The name of a package is the source of an import up to a slash.
static HOOKS: Hooks = Hooks { resolve_import: Some(|_, source, name, cx| cx.file(name.unwrap_or(source))), ..PATH_HOOKS };

const BY_NAME: &str = r#""has":{"importedFile":true,"resolveImport":true}"#;

fn all(files: &FileSet) -> impl Iterator<Item = FileId> + '_ {
    files.rows().iter().map(|(file, ())| *file)
}

#[test]
fn an_import_leads_to_the_file_of_its_path_or_of_each_name() {
    let files = [("a.ts", ""), ("club.ts", ""), ("kit.ts", "")];
    let found = |stated: &str, source: &str, names: &[&str]| {
        with_run(Given::of(&HOOKS, stated, &files), |cx| {
            let names: Vec<Text> = names.iter().map(|name| cx.name(name)).collect();
            cx.import_files(source, &names, cx.file_of("a.ts")).unwrap().into_iter().map(|file| cx.run.path(file).to_string()).collect::<Vec<_>>()
        })
    };
    assert_eq!(found(BY_PATH, "club.ts", &["kit.ts"]), ["club.ts"]);
    assert_eq!(found(BY_PATH, "none.ts", &[]), [""; 0]);
    assert_eq!(found(BY_NAME, "club.ts", &["kit.ts", "none.ts", "*", "kit.ts"]), ["kit.ts", "club.ts"], "a star is the module, and each file comes once");
    assert_eq!(found(BY_NAME, "club.ts", &[]), ["club.ts"]);
}

#[test]
fn a_file_sees_what_the_constants_it_names_are_loaded_from() {
    static LOADS: Hooks = Hooks {
        autoloaded_files: Some(|_, ending_with, _| ["club.rb", "cup/tie.rb", "a.rb", "none.rb"].iter().flat_map(|path| ending_with(path)).collect()),
        ..PATH_HOOKS
    };
    let files =
        ["a.rb", "club.rb", "app/club.rb", "app/xclub.rb", "app/cup/tie.rb", "cup/tie.rb", "app/xcup/tie.rb", "app/tie.rb", "kit.rb"].map(|path| (path, ""));
    let kit = importing(&["kit.rb"]);
    let files = [&[("b.rb", &*kit)], &files[..]].concat();
    with_run(Given::of(&LOADS, r#""has":{"importedFile":true,"autoloadedFiles":true}"#, &files), |cx| {
        let of = |path: &str| paths(cx, all(cx.imported_files_of(cx.file_of(path)).unwrap()));
        assert_eq!(of("b.rb"), ["kit.rb", "club.rb", "app/club.rb", "app/cup/tie.rb", "cup/tie.rb", "a.rb"]);
        assert_eq!(of("a.rb"), ["club.rb", "app/club.rb", "app/cup/tie.rb", "cup/tie.rb"], "not itself");
    });
}

#[test]
fn a_file_sees_what_it_imports_without_itself() {
    let files = [("a.ts", importing(&["kit.ts", "a.ts", "club.ts", "none.ts", "kit.ts"])), ("club.ts", String::new()), ("kit.ts", String::new())];
    with_run(Given::of(&HOOKS, BY_PATH, &borrowed(&files)), |cx| {
        let file = cx.file_of("a.ts");
        assert_eq!(paths(cx, cx.imported_files(file).unwrap().iter().copied()), ["kit.ts", "club.ts"]);
        assert_eq!(paths(cx, cx.imported_files(cx.file_of("kit.ts")).unwrap().iter().copied()), [""; 0]);
    });
}

#[test]
fn a_file_that_only_imports_hands_on_what_it_loads() {
    let module = list("functions", &[function("<module>", [1, 9], "")]);
    let own = list("functions", &[function("run", [1, 2], "")]);
    let files = [
        ("a.ts", importing(&["one.ts", "own.ts", "typed.ts"])),
        ("one.ts", fields(&[&module, &importing(&["two.ts", "a.ts", "own.ts"])])),
        ("two.ts", importing(&["three.ts"])),
        ("three.ts", importing(&["four.ts"])),
        ("four.ts", importing(&["five.ts"])),
        ("five.ts", String::new()),
        ("own.ts", fields(&[&own, &importing(&["behind.ts"])])),
        ("typed.ts", fields(&[&list("classes", &[class("Club", [1, 2], &[], "")]), &importing(&["behind.ts"])])),
        ("behind.ts", String::new()),
    ];
    with_run(Given::of(&HOOKS, BY_PATH, &borrowed(&files)), |cx| {
        let seen = cx.imported_files_of(cx.file_of("a.ts")).unwrap();
        assert_eq!(
            paths(cx, all(seen)),
            ["one.ts", "own.ts", "typed.ts", "two.ts", "three.ts", "four.ts"],
            "three files deep, and none that declares something"
        );
    });
}

#[test]
fn where_an_import_names_a_folder_a_file_sees_the_packages_that_its_own_imports() {
    fn directory(_: &str, source: &str, _: &[Package], _: &dyn Fn(&str) -> bool) -> ImportedDirectory {
        match source.strip_prefix("cup/") {
            Some(dir) => ImportedDirectory::At(dir.to_string()),
            None => ImportedDirectory::Outside,
        }
    }
    static BY_FOLDER: Hooks = Hooks { package_directory: Some(directory), ..Hooks::NONE };
    let stated = r#""importsNameDirectories":true,"directoryScope":true,"testFilePatterns":[{"source":"_test\\.go$","flags":""}],"packageEcosystems":["npm"],"has":{"packageDirectory":true}"#;
    let holds = [&["cup/kit", "cup/club", "fmt", "league"][..], &["cup/web"], &["cup/web", "cup/kit", "cup/away"], &["cup/web", "cup/away"]].map(|sources| {
        list(
            "imports",
            &sources.iter().map(|source| format!(r#"{{"source":"{source}","specifiers":["{}"]}}"#, source.rsplit('/').next().unwrap())).collect::<Vec<_>>(),
        )
    });
    let files = [
        ("club/a.go", holds[0].as_str()),
        ("club/b.go", &holds[1]),
        ("club/a_test.go", &holds[2]),
        ("club/kit.js", &holds[3]),
        ("kit/one.go", ""),
        ("kit/one_test.go", ""),
        ("kit/two.go", ""),
        ("web/three.go", ""),
        ("away/five.go", ""),
        ("away/five.js", ""),
        ("club/deep/four.go", ""),
    ];
    let packages = |run: &Run, tables: &mut crate::Tables| {
        let row = |(key, project): (&str, &str)| PackageProject { key: run.texts.keep(key), project: run.texts.keep(project) };
        tables.package_projects.set(PackageEcosystem::Npm, [("league", "league"), ("cup/kit", "kit")].map(row).to_vec());
    };
    crate::tests::with_shared(
        r#""familyOfExtension":{"go":"go","js":"web"}"#,
        Given { language: "go", hooks: &BY_FOLDER, stated, files: &files, ..Given::default() },
        packages,
        |cx| {
            let of = |path: &str| paths(cx, all(cx.imported_files_of(cx.file_of(path)).unwrap()));
            assert_eq!(
                of("club/a.go"),
                ["kit/one.go", "kit/two.go", "web/three.go"],
                "no test, and nothing of the package itself or of a file in another language"
            );
            assert_eq!(of("club/b.go"), of("club/a.go"), "one for the package");
            assert_eq!(of("club/a_test.go"), ["kit/one.go", "kit/two.go", "web/three.go", "away/five.go"], "a test has its own beside that");
            assert_eq!(of("club/deep/four.go"), [""; 0]);
            let named = |dir: &str, from: &str| paths(cx, cx.package_files_of(cx.name(dir), cx.file_of(from)));
            assert_eq!(named("kit", "club/a.go"), ["kit/one.go", "kit/two.go"]);
            assert_eq!(named("kit", "kit/two.go"), ["kit/one.go"], "a file does not name itself");
            assert_eq!(named("kit", "club/kit.js"), [""; 0], "the files of its own family");
            assert_eq!(named("none", "club/a.go"), [""; 0]);
            let projects = |path: &str| cx.imported_projects_of(cx.file_of(path)).unwrap().iter().map(|project| cx.run.texts.get(*project)).collect::<Vec<_>>();
            assert_eq!(projects("club/a.go"), ["league"], "an import that names a folder names no sub-project");
            let foreign = ["kit", "fmt", "league", "web"].map(|name| cx.head_names_foreign_package(cx.file_of("club/a.go"), cx.name(name)).unwrap());
            assert_eq!(foreign, [false, true, true, false]);
        },
    );
}

#[test]
fn a_file_includes_what_its_includes_do() {
    let files = [
        ("a.ts", importing(&["b.ts", "c.ts"])),
        ("b.ts", importing(&["d.ts", "a.ts"])),
        ("c.ts", importing(&["b.ts"])),
        ("d.ts", importing(&["e.ts"])),
        ("e.ts", String::new()),
    ];
    with_run(Given::of(&HOOKS, BY_PATH, &borrowed(&files)), |cx| {
        let closure = |path: &str| paths(cx, all(cx.include_closure(cx.file_of(path)).unwrap()));
        assert_eq!(closure("a.ts"), ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]);
        assert_eq!(closure("e.ts"), ["e.ts"]);
    });
}

#[test]
fn a_chain_of_includes_ends_at_four_thousand_files() {
    let files: Vec<(String, String)> = (0..4_010).map(|at| (format!("part{at}.ts"), importing(&[&format!("part{}.ts", at + 1)]))).collect();
    let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (path.as_str(), holds.as_str())).collect();
    with_run(Given::of(&HOOKS, BY_PATH, &files), |cx| {
        let sizes = ["part0.ts", "part4000.ts"].map(|path| cx.include_closure(cx.file_of(path)).unwrap().len());
        assert_eq!(sizes, [4_000, 10]);
    });
}

#[test]
fn the_build_says_which_of_several_sub_projects_is_meant() {
    let of = |project: &'static str| format!(r#""projectId":"{project}""#);
    let files = [("club.ts", of("club")), ("kit.ts", of("kit")), ("cup.ts", of("cup")), ("away.ts", of("kit"))];
    let files = borrowed(&files);
    let references = |run: &Run, tables: &mut crate::Tables| {
        let mut rows = NumberTable::default();
        ["kit", "none"].iter().for_each(|project| rows.set(run.texts.keep(project), ()));
        tables.declared_references.set(run.texts.keep("app"), rows);
        let mut both = NumberTable::default();
        ["kit", "cup"].iter().for_each(|project| both.set(run.texts.keep(project), ()));
        tables.declared_references.set(run.texts.keep("site"), both);
    };
    with_tables(Given::of(&HOOKS, "", &files), references, |cx| {
        let left = |project: &str, asked: &[&str]| {
            let asked: Vec<FileId> = asked.iter().map(|path| cx.file_of(path)).collect();
            paths(cx, cx.declared_reference_files(cx.name(project), &asked).iter().copied())
        };
        assert_eq!(left("app", &["club.ts", "kit.ts", "away.ts"]), ["kit.ts", "away.ts"]);
        assert_eq!(left("app", &["club.ts", "cup.ts"]), ["club.ts", "cup.ts"], "none of them is referenced");
        assert_eq!(left("app", &["kit.ts", "away.ts"]), ["kit.ts", "away.ts"]);
        assert_eq!(left("site", &["club.ts", "kit.ts", "cup.ts"]), ["club.ts", "kit.ts", "cup.ts"], "two of them are");
        assert_eq!(left("club", &["club.ts", "kit.ts"]), ["club.ts", "kit.ts"], "the build references nothing");
        assert_eq!(left("app", &[]), [""; 0]);
    });
}

/// A run whose sub-projects have these packages of npm.
fn with_packages(shared: &str, stated: &str, files: &[(&str, &str)], packages: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    let rows = |run: &Run, tables: &mut crate::Tables| {
        let row = |(key, project): &(&str, &str)| PackageProject { key: run.texts.keep(key), project: run.texts.keep(project) };
        tables.package_projects.set(PackageEcosystem::Npm, packages.iter().map(row).collect());
    };
    crate::tests::with_shared(shared, Given::of(&HOOKS, stated, files), rows, ask);
}

#[test]
fn a_sub_project_is_imported_by_the_longest_name_that_fits() {
    let sources = ["league/kit/size", "club.ts", "league/cup", "league-old", "LEAGUE", "app/x", "other", "league/kit"];
    let holds = fields(&[r#""projectId":"app""#, &importing(&sources)]);
    let files = [("a.ts", holds.as_str()), ("club.ts", r#""projectId":"kit""#), ("cup.ts", r#""projectId":"league""#), ("none.ts", "")];
    let packages = [("league", "league"), ("league/kit", "kit"), ("app", "app"), ("league/kit", "late")];
    let stated = fields(&[BY_PATH, r#""packageEcosystems":["npm","maven"]"#]);
    with_packages(r#""packageSeparators":{"npm":"/"}"#, &stated, &files, &packages, |cx| {
        let file = cx.file_of("a.ts");
        let of = |source: &str| cx.package_project_of(source, model::Language::Typescript).unwrap().map(|project| cx.run.texts.get(project));
        assert_eq!(["league/kit/size", "league/kitten", "league-old", "LEAGUE", ""].map(of), [Some("kit"), Some("league"), None, Some("league"), None]);
        let projects: Vec<&str> = cx.imported_projects_of(file).unwrap().iter().map(|project| cx.run.texts.get(*project)).collect();
        assert_eq!(projects, ["kit", "league"], "an import of a file names none, and the file's own is none");
        assert!(cx.imported_projects_of(cx.file_of("none.ts")).unwrap().is_empty());
        assert!(cx.imports_file(file, cx.file_of("cup.ts")).unwrap() && cx.imports_file(file, cx.file_of("club.ts")).unwrap());
        assert!(!cx.imports_file(file, cx.file_of("none.ts")).unwrap());
    });
    with_packages("", &stated, &[("a.ts", "")], &packages, |cx| {
        let of = |source: &str| cx.package_project_of(source, model::Language::Typescript).unwrap().map(|project| cx.run.texts.get(project));
        assert_eq!(["league/kit/size", "league/kit"].map(of), [None, Some("kit")], "nothing says that a longer path is of the package");
    });
}

#[test]
fn a_registry_reads_the_package_from_the_import() {
    static KEYS: Hooks = Hooks {
        packages: &[PackageRules { ecosystem: PackageEcosystem::Npm, import_key: |source| source.strip_prefix("npm:").map(Into::into) }],
        ..Hooks::NONE
    };
    let asked = Given { hooks: &KEYS, ..Given::of(&HOOKS, r#""packageEcosystems":["npm"]"#, &[("a.ts", "")]) };
    let rows = |run: &Run, tables: &mut crate::Tables| {
        let club = PackageProject { key: run.texts.keep("Club"), project: run.texts.keep("app") };
        tables.package_projects.set(PackageEcosystem::Npm, vec![club]);
    };
    crate::tests::with_shared(r#""ecosystemsWithImportKey":["npm"]"#, asked, rows, |cx| {
        let of = |source: &str| cx.package_project_of(source, model::Language::Typescript).unwrap().is_some();
        assert_eq!(["npm:Club", "npm:", "Club"].map(of), [true, false, false], "a source without a key is read in lower case");
    });
}

#[test]
fn a_class_is_private_where_every_part_of_it_is() {
    let private = r#""markers":["private"]"#;
    let classes = [
        class("Kit", [1, 2], &[], private),
        class("Club", [3, 4], &[], ""),
        class("Club", [5, 6], &[], private),
        class("Kit", [7, 8], &[], private),
        class("Cup", [9, 9], &[], ""),
    ];
    with_run(Given::of(&HOOKS, "", &[("a.ts", &list("classes", &classes)), ("b.ts", "")]), |cx| {
        let [file, other] = ["a.ts", "b.ts"].map(|path| cx.file_of(path));
        let lines = |name: &str| cx.class_parts_named(file).of(cx.name(name)).map(|class| class.of(cx.run.model()).line).collect::<Vec<_>>();
        assert_eq!([lines("Kit"), lines("Club"), lines("None")], [vec![1, 7], vec![3, 5], vec![]]);
        let private = |name: &str| cx.private_class_in(file, cx.name(name));
        assert_eq!(["Kit", "Club", "Cup", "None", "Kit@L1"].map(private), [true, false, false, false, false]);
        let elsewhere = |from| cx.private_class_elsewhere(file, from, cx.name("Kit"));
        assert_eq!([elsewhere(file), elsewhere(other)], [false, true]);
    });
}

#[test]
fn a_name_is_bound_by_the_file_or_by_functions_that_agree() {
    let import = |source: &str, names: &str, scope: &str| format!(r#"{{"source":"{source}","specifiers":[{names}]{scope}}}"#);
    let scoped = |line: u32| format!(r#","scope":{{"line":{line},"endLine":{}}}"#, line + 2);
    let rows = [
        import("late", r#""Club""#, &scoped(3)),
        import("own", r#""Club""#, ""),
        import("own/next", r#""Club""#, ""),
        import("kit", r#""Kit","Cup""#, &scoped(3)),
        import("kit", r#""Kit""#, &scoped(8)),
        import("cup", r#""Cup""#, &scoped(8)),
    ];
    with_run(Given::of(&HOOKS, "", &[("a.ts", &list("imports", &rows))]), |cx| {
        let of = |name: &str, accepts: fn(&str) -> bool| {
            let found = cx.import_binding(cx.file_of("a.ts"), cx.name(name), |import| accepts(cx.run.text(import.source)));
            found.map(|import| cx.run.text(import.source))
        };
        assert_eq!(["Club", "Kit", "Cup", "None"].map(|name| of(name, |_| true)), [Some("own"), Some("kit"), None, None]);
        assert_eq!([of("Club", |source| source == "late"), of("Cup", |source| source == "cup")], [Some("late"), Some("cup")]);
    });
}

#[test]
fn the_import_of_a_package_is_narrowed_by_the_name_behind_it() {
    let of = |package: &str, more: &str| fields(&[&format!(r#""packageName":"{package}""#), more]);
    let club = list("classes", &[class("Club", [1, 2], &[], "")]);
    let files = [("a.ts", of("league.clubs", &club)), ("b.ts", of("league.clubs", "")), ("c.ts", of("league", "")), ("d.ts", of("", ""))];
    let files = borrowed(&files);
    let shared = r#""familyOfExtension":{"ts":"web"}"#;
    let ask = |stated: &str| {
        crate::tests::with_shared(
            shared,
            Given::of(&HOOKS, stated, &files),
            |_, _| (),
            |cx| {
                let family = Some(cx.name("web"));
                let found = |family, path: &[&str]| cx.package_import_files(family, path).map(|files| paths(cx, files).join(" "));
                let named =
                    [&["league", "clubs"][..], &["league", "clubs", "Club"], &["league", "clubs", "Kit", "size"], &["league", "Cup"], &["cup"], &[""], &[]];
                (named.map(|path| found(family, path)), found(None, &["league"]))
            },
        )
    };
    let (named, without_family) = ask(r#""importsNamePackages":true"#);
    let both = Some("a.ts b.ts".to_string());
    assert_eq!(named, [both.clone(), Some("a.ts".into()), both, Some("c.ts".into()), None, None, None], "all of them where none declares the name");
    assert_eq!(without_family, None, "a package is of one family");
    assert_eq!(ask("").0, [const { None }; 7], "no import of the language names a package");
}

#[test]
fn a_file_sees_its_package_the_ones_around_it_and_those_its_imports_name() {
    let of = |package: &str, more: &str| fields(&[&format!(r#""packageName":"{package}""#), more]);
    let of_all = r#""imports":[{"source":"ground.pitch","projectWide":true}]"#;
    let files = [
        ("own.ts", of("league.cup.draw", &importing(&["kit.ball", "side.Club", "none.at.all"]))),
        ("near.ts", of("league.cup.draw", of_all)),
        ("near.test.ts", of("league.cup.draw", "")),
        ("around.ts", of("league.cup", "")),
        ("top.ts", of("league", "")),
        ("ball.ts", of("kit.ball", "")),
        ("draw_ball.ts", of("league.cup.draw.kit.ball", "")),
        ("side.ts", of("league.cup.draw.side", &list("classes", &[class("Club", [1, 2], &[], "")]))),
        ("side_other.ts", of("league.cup.draw.side", "")),
        ("pitch.ts", of("ground.pitch", "")),
        ("away.ts", of("away", "")),
        ("other.js", of("league", "")),
        ("none.ts", String::new()),
    ];
    let files = borrowed(&files);
    let ask = |stated: &str, ask: &dyn Fn(Cx)| {
        crate::tests::with_shared(r#""familyOfExtension":{"ts":"web","js":"script"}"#, Given::of(&HOOKS, stated, &files), |_, _| (), ask)
    };
    ask(r#""importsNamePackages":true"#, &|cx| {
        let seen = |path: &str| paths(cx, all(cx.package_scope_of(cx.file_of(path)).unwrap()));
        let own = ["near.ts", "around.ts", "top.ts", "ball.ts", "side.ts", "pitch.ts"];
        assert_eq!(seen("own.ts"), own, "an import is read as written first, then behind the package of the file");
        assert_eq!(seen("near.test.ts"), ["own.ts", "near.ts", "around.ts", "top.ts", "pitch.ts"]);
        assert_eq!([seen("top.ts"), seen("none.ts")], [["pitch.ts"], ["pitch.ts"]], "what one file imports for its whole sub-project");
        let visible = |part: &str| cx.part_visible(cx.file_of("own.ts"), cx.file_of(part)).unwrap();
        assert_eq!(["own.ts", "near.test.ts", "none.ts", "ball.ts", "away.ts", "side_other.ts"].map(visible), [true, true, true, true, false, false]);
    });
    ask("", &|cx| {
        assert_eq!(paths(cx, all(cx.package_scope_of(cx.file_of("own.ts")).unwrap())), [""; 0], "no import of the language names a package");
        assert!(cx.part_visible(cx.file_of("own.ts"), cx.file_of("away.ts")).unwrap());
    });
}

#[test]
fn where_a_package_is_a_folder_its_own_rule_says_what_a_test_is() {
    let own = r#""testFilePatterns":[{"source":"_spec\\.ts$","flags":""}]"#;
    let folders = r#""importsNameDirectories":true,"directoryScope":true"#;
    let files = [("test/club.ts", ""), ("club_spec.ts", ""), ("club.ts", "")];
    let tests = |stated: &str| with_run(Given::of(&HOOKS, stated, &files), |cx| files.map(|(path, _)| cx.package_test(cx.file_of(path))));
    assert_eq!(tests(&fields(&[own, folders])), [false, true, false], "a folder `test` is a package like any");
    assert!(tests(own)[0] && tests(folders)[0]);
}

#[test]
fn the_import_of_the_members_of_a_type_leaves_its_name_to_a_class_of_the_file() {
    let import = r#""imports":[{"source":"league.Club","specifiers":["score"],"glob":true}]"#;
    let own = fields(&[import, &list("classes", &[class("Club", [1, 9], &[], "")])]);
    with_run(Given::of(&HOOKS, "", &[("a.ts", &own), ("b.ts", import)]), |cx| {
        let yields = |path: &str, name: &str| cx.star_yields_in(cx.file_of(path), &cx.run.imports_of(cx.file_of(path))[0], cx.name(name));
        assert_eq!([yields("a.ts", "Club"), yields("a.ts", "Kit"), yields("b.ts", "Club")], [true, false, false]);
    });
}
