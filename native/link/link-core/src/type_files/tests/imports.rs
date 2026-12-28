//! What an import makes of a name, and which files can name a class of another one.

use super::*;
use crate::context::ClassIndex;
use crate::type_files::inherits::{holds_class, super_names};
use crate::type_files::namesakes::module_name_of;

/// A package holds top-level classes only.
const PACKAGES: &str = r#""importsDeclaredPackages":true,"has":{"importedFile":true}"#;

fn exports(rows: &[&str]) -> String {
    format!(r#""exports":[{}]"#, rows.join(","))
}

fn packaged(package: &str, rows: &[&str]) -> String {
    format!(r#""packageName":"{package}",{}"#, classes(rows))
}

/// What the import of a file makes of `Motor`, where `engine.x` holds the fields.
fn imported(stated: &str, import: &str, engine: &str) -> Option<String> {
    with(stated, &[("van.x", &imports(&[import])), ("engine.x", engine)], |cx| {
        let (name, file) = cx.imported_type_ref(cx.name("Motor"), cx.file_of("van.x"), Text::EMPTY).unwrap()?;
        Some(format!("{} {}", file.map_or("-", |file| cx.run.path(file)), cx.run.texts.get(name)))
    })
}

const RENAMED: &str = r#"{"source":"engine","specifiers":["Motor"],"aliases":{"Motor":"Engine"}}"#;

#[test]
fn an_import_that_renames_a_class_names_the_one_of_its_module() {
    assert_eq!(imported(BY_PATH, RENAMED, &class("Engine")).unwrap(), "engine.x Engine");
    assert_eq!(imported(BY_PATH, r#"{"source":"engine","specifiers":["Motor"]}"#, &class("Engine")), None, "nothing is renamed");
    assert_eq!(imported(BY_PATH, &RENAMED.replace(r#":"Engine""#, r#":"Motor""#), &class("Motor")), None);
    assert_eq!(imported(BY_PATH, RENAMED, &class("Wheel")).unwrap(), "- Engine", "the name means no other class then");
    let handed = exports(&[r#"{"name":"Engine","kind":"re-export","sourceName":"Diesel"}"#]);
    assert_eq!(imported(BY_PATH, RENAMED, &[handed, class("Diesel")].join(",")).unwrap(), "engine.x Diesel", "the module hands it on");
}

#[test]
fn a_default_binding_names_what_the_module_exports_by_default() {
    let default = r#"{"source":"engine","specifiers":["Motor"],"isDefault":true}"#;
    let engine = |export: &str| [exports(&[export]), class("Engine")].join(",");
    assert_eq!(imported(BY_PATH, default, &engine(r#"{"name":"Engine","kind":"default","sourceName":"Engine"}"#)).unwrap(), "engine.x Engine");
    assert_eq!(imported(BY_PATH, default, &engine(r#"{"name":"Engine","kind":"class","sourceName":"Engine"}"#)), None);
    assert_eq!(imported(BY_PATH, default, &engine(r#"{"name":"Engine","kind":"default"}"#)), None, "it has no name of its own");
}

#[test]
fn a_renamed_class_of_no_module_is_the_one_of_the_name_or_of_the_package() {
    let outside = r#"{"source":"garage","specifiers":["Motor"],"aliases":{"Motor":"Engine"}}"#;
    assert_eq!(imported(BY_PATH, outside, &class("Engine")).unwrap(), "engine.x Engine", "the one of the project");
    let vendor = outside.replace("garage", "std");
    assert_eq!(imported(BY_PATH, &vendor, &class("Engine")).unwrap(), "engine.x Engine", "nothing says that a path names the module");
    let binds = [BY_PATH, r#","importsBindNames":{}"#].concat();
    assert_eq!(imported(&binds, &vendor, &class("Engine")).unwrap(), "- Engine", "where a path names the module it is a package");
    // An import in braces names a package, of which one file declares the class.
    let engine = packaged("garage", &[r#"{"name":"Engine","line":1,"endLine":2}"#]);
    assert_eq!(imported(PACKAGES, outside, &engine).unwrap(), "engine.x Engine");
    // A class that the container registers is what no import names.
    let registered = classes(&[r#"{"name":"Engine","line":1,"endLine":2,"registered":true}"#]);
    assert_eq!(imported(BY_PATH, outside, &registered).unwrap(), "- Engine");
}

#[test]
fn a_package_gives_the_class_that_one_of_its_files_declares_at_the_top() {
    let kit = r#"{"name":"Kit","line":2,"endLine":3}"#;
    let (home, away) = (packaged("league", &[kit]), packaged("cup", &[kit]));
    let nested = packaged("league", &[r#"{"name":"Club","line":1,"endLine":9}"#, kit]);
    let of = |source: &str, files: &[(&str, &str)]| {
        with(PACKAGES, &[&[("user.x", r#""imports":[{"source":"league"},{"source":"_root_.league"}]"#)], files].concat(), |cx| {
            let from = cx.file_of("user.x");
            let import = cx.run.imports_of(from).iter().find(|import| cx.run.text(import.source) == source).unwrap();
            cx.package_class_file(import, cx.name("Kit"), from).unwrap().map(|file| cx.run.path(file).to_string())
        })
    };
    assert_eq!([of("league", &[("a.x", &home), ("b.x", &away)]), of("_root_.league", &[("a.x", &home)])].map(Option::unwrap), ["a.x"; 2]);
    assert_eq!([of("league", &[("a.x", &home), ("c.x", &home)]), of("league", &[("a.x", &nested)]), of("league", &[("b.x", &away)])], [None, None, None]);
}

#[test]
fn a_barrel_hands_a_class_on_and_two_classes_are_none() {
    let of = |barrel: &[&str], more: &str| {
        let barrel = [exports(barrel), more.to_string()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(",");
        let next = exports(&[r#"{"name":"*","kind":"re-export","source":"./kit"}"#, r#"{"name":"*","kind":"re-export","source":"./index"}"#]);
        let files = [("index.x", barrel.as_str()), ("next.x", &next), ("kit.x", &class("Kit")), ("rival.x", &class("Kit"))];
        with(BY_PATH, &files, |cx| cx.forwarded_class(cx.file_of("index.x"), cx.name("Kit")).unwrap().map(|class| shown(cx.run, class)))
    };
    let star = |source: &str| format!(r#"{{"name":"*","kind":"re-export","source":"./{source}"}}"#);
    assert_eq!([of(&[&star("kit")], ""), of(&[&star("next")], "")].map(Option::unwrap), ["kit.x Kit"; 2], "through a circle of barrels too");
    assert_eq!([of(&[&star("kit"), &star("rival")], ""), of(&[&star("none")], ""), of(&[&star("index")], ""), of(&[], "")], [None, None, None, None]);
    assert_eq!(of(&[&star("kit"), &star("next")], "").unwrap(), "kit.x Kit", "twice the same one");
    let named = |name: &str, own: &str| format!(r#"{{"name":"{name}","kind":"re-export","source":"./kit","sourceName":"{own}"}}"#);
    assert_eq!([of(&[&named("Kit", "Kit")], ""), of(&[&named("Kit", "Shirt")], ""), of(&[&named("Shirt", "Kit")], "")], [Some("kit.x Kit".into()), None, None]);
    // A name for a class of the file itself.
    let own = |kind: &str| format!(r#"{{"name":"Kit","kind":"{kind}","sourceName":"Shirt"}}"#);
    assert_eq!([of(&[&own("re-export")], &class("Shirt")), of(&[&own("default")], &class("Shirt"))].map(Option::unwrap), ["index.x Shirt"; 2]);
    assert_eq!([of(&[&own("class")], &class("Shirt")), of(&[&own("default")], "")], [None, None]);
}

#[test]
fn a_type_that_is_written_through_a_module_is_the_one_of_its_file() {
    let of = |stated: &str, import: &str, written: &str, name: &str| {
        let files = [("user.x", imports(&[import])), ("league/models.x", class("Club")), ("league.x", class("Cup"))];
        let files: Vec<(&str, &str)> = files.iter().map(|(path, fields)| (*path, fields.as_str())).collect();
        with(stated, &files, |cx| cx.module_qualified_type(written, cx.name(name), cx.file_of("user.x")).map(|class| class.map(|class| shown(cx.run, class))))
    };
    let module = r#"{"source":"league","specifiers":["l"],"isNamespace":true}"#;
    assert_eq!(of(BY_PATH, module, "list[l.Cup]", "Cup").unwrap().unwrap(), "league.x Cup");
    assert_eq!(
        [of(BY_PATH, module, "Cup", "Cup").unwrap(), of(BY_PATH, module, "m.Cup", "Cup").unwrap(), of(BY_PATH, module, "l.Kit", "Kit").unwrap()],
        [None, None, None]
    );
    assert_eq!(of(BY_PATH, &module.replace("}", r#","isType":true}"#), "l.Cup", "Cup").unwrap(), None);
    // A module of a package, whose name is what the import lists.
    let listed = r#"{"source":"league","specifiers":["lm"],"aliases":{"lm":"models"}}"#;
    let dotted = r#""has":{"resolveImport":true}"#;
    static DOTS: Hooks =
        Hooks { resolve_import: Some(|_, source, _, cx| cx.file(&format!("{}.x", source.trim_start_matches('.').replace('.', "/")))), ..Hooks::NONE };
    let of = |stated: &str, import: &str, written: &str| {
        let files = [("user.x", imports(&[import])), ("league/models.x", class("Club"))];
        let files: Vec<(&str, &str)> = files.iter().map(|(path, fields)| (*path, fields.as_str())).collect();
        crate::tests::with_run(Given { language: "java", hooks: &DOTS, stated, files: &files, ..Given::default() }, |cx| {
            cx.module_qualified_type(written, cx.name("Club"), cx.file_of("user.x")).map(|class| class.map(|class| shown(cx.run, class)))
        })
    };
    assert_eq!(of(dotted, listed, "lm.Club").unwrap().unwrap(), "league/models.x Club");
    assert_eq!(of(dotted, &listed.replace("league", "league."), "lm.Club").unwrap().unwrap(), "league/models.x Club", "a source that ends in its dot");
    assert_eq!(of(dotted, r#"{"source":"league/a","specifiers":["models"]}"#, "models.Club").unwrap(), None, "no module is written so");
    // A module inside the package that the import binds.
    let inside = |path: &str| {
        let files = [("user.x", imports(&[r#"{"source":"league","specifiers":["cup"]}"#])), ("league/cup/index.x", String::new()), (path, class("Club"))];
        let files: Vec<(&str, &str)> = files.iter().map(|(path, fields)| (*path, fields.as_str())).collect();
        static OF_PACKAGES: Hooks = Hooks {
            resolve_import: Some(|_, source, _, cx| {
                let path = source.replace('.', "/");
                cx.file(&format!("{path}.x")).or_else(|| cx.file(&format!("{path}/index.x")))
            }),
            ..Hooks::NONE
        };
        let stated = crate::tests::fields(&[dotted, r#""submodulesAreMembers":true,"directoryIndexStems":["index"]"#]);
        crate::tests::with_run(Given { language: "java", hooks: &OF_PACKAGES, stated: &stated, files: &files, ..Given::default() }, |cx| {
            cx.module_qualified_type("cup.draw.Club", cx.name("Club"), cx.file_of("user.x")).unwrap().map(|class| shown(cx.run, class))
        })
    };
    assert_eq!([inside("league/cup/draw.x"), inside("league/draw.x")], [Some("league/cup/draw.x Club".into()), None]);
}

#[test]
fn a_source_is_outside_unless_a_file_declares_its_package() {
    let club = packaged("vendor.league", &[r#"{"name":"Club","line":1,"endLine":9}"#, r#"{"name":"Kit","line":2,"endLine":3}"#]);
    let of = |stated: &str, source: &str| with(stated, &[("user.x", ""), ("club.x", &club)], |cx| cx.external_import(cx.file_of("user.x"), source).unwrap());
    assert_eq!([of("", "vendor.league.Club"), of(PACKAGES, "vendor.league.Club"), of(PACKAGES, "vendor.cup.Club")], [true, false, true]);
    assert_eq!([of(PACKAGES, "vendor.league.Kit"), of(PACKAGES, "vendor"), of(PACKAGES, "vendor.league.Nobody")], [true; 3], "no class at the top");
    assert!(!of("", "./club"), "a path of the project");
    let external = |import: &str| {
        with("", &[("user.x", &imports(&[import])), ("club.x", &club)], |cx| cx.imported_externally(cx.file_of("user.x"), cx.name("Club")).unwrap())
    };
    assert_eq!(
        [r#"{"source":"vendor","specifiers":["Club"]}"#, r#"{"source":"./club","specifiers":["Club"]}"#, r#"{"source":"vendor","specifiers":["Kit"]}"#]
            .map(external),
        [true, false, false]
    );
}

#[test]
fn a_class_of_a_library_has_no_file() {
    let of = |import: &str| {
        with(BY_PATH, &[("user.x", &imports(&[import])), ("club.x", &class("Club"))], |cx| {
            let from = cx.file_of("user.x");
            let located = cx.locate_class(cx.name("Club"), from, Text::EMPTY).unwrap().map(|file| cx.run.path(file).to_string());
            (cx.imported_library_class(from, cx.name("Club"), None).unwrap(), located)
        })
    };
    assert_eq!(of(r#"{"source":"std","specifiers":["Kit"]}"#), (false, Some("club.x".to_string())));
    assert_eq!(of(r#"{"source":"vendor","specifiers":["Club"]}"#).1, None);
}

#[test]
fn a_file_declares_at_its_level_what_no_function_and_no_module_holds() {
    let rows = [
        r#"{"name":"Club","line":1,"endLine":2}"#,
        r#"{"name":"Local","line":11,"endLine":12}"#,
        r#"{"name":"Inner","line":21,"endLine":22}"#,
        r#"{"name":"Part","line":31,"endLine":32,"extension":true}"#,
    ];
    let file =
        format!(r#""functions":[{{"name":"play","line":10,"endLine":19}}],"inlineModules":[{{"name":"parts","line":20,"endLine":29}}],{}"#, classes(&rows));
    with("", &[("a.x", &file)], |cx| {
        let declares = |name: &str| cx.declares_at_file_level(cx.file_of("a.x"), cx.name(name));
        assert_eq!(["Club", "Local", "Inner", "Part", "Nobody"].map(declares), [true, false, false, false, false]);
    });
}

#[test]
fn a_restricted_class_is_hidden_outside_its_module() {
    const SCOPED: &str = r#""has":{"importedFile":true,"seesRestrictedMember":true}"#;
    let kit = classes(&[r#"{"name":"Kit","line":1,"endLine":2,"restrictedTo":"home"}"#]);
    let files = [("home/kit.x", kit.as_str()), ("home/user.x", ""), ("away/user.x", ""), ("cup.x", &class("Kit"))];
    let of = |stated: &str, from: &str| {
        with(stated, &files, |cx| {
            let (name, from) = (cx.name("Kit"), cx.file_of(from));
            (cx.has_hidden_namesake(name, from).unwrap(), paths(cx, cx.nameable_class_files(name, from).unwrap()).join(" "))
        })
    };
    assert_eq!(of(SCOPED, "home/user.x"), (false, "home/kit.x cup.x".to_string()));
    assert_eq!(of(SCOPED, "away/user.x"), (true, "cup.x".to_string()));
    assert!(!of("", "away/user.x").0, "a language without such modules");
}

#[test]
fn a_class_that_a_file_keeps_to_itself_is_named_by_who_includes_it() {
    let kit = classes(&[r#"{"name":"Kit","line":1,"endLine":2,"fileLocal":true}"#]);
    let user = imports(&[r#"{"source":"kit","specifiers":[]}"#]);
    with(BY_PATH, &[("kit.x", &kit), ("user.x", &user), ("other.x", "")], |cx| {
        let nameable = |from: &str| cx.is_nameable_from(cx.file_of("kit.x"), cx.name("Kit"), cx.file_of(from)).unwrap();
        assert_eq!(["kit.x", "user.x", "other.x"].map(nameable), [true, true, false]);
    });
}

#[test]
fn all_namesakes_are_read_where_one_of_them_is_restricted() {
    let scoped = r#""has":{"seesRestrictedMember":true}"#;
    let count = crate::tables::CLASS_FILES_CAP + 3;
    let plain = class("Kit");
    let hidden = classes(&[r#"{"name":"Kit","line":1,"endLine":2,"restrictedTo":"home"}"#]);
    let names: Vec<String> = (0..count).map(|at| format!("kits/k{at}.x")).collect();
    let of = |stated: &str, last: &str| {
        let files: Vec<(&str, &str)> = names.iter().enumerate().map(|(at, name)| (name.as_str(), if at + 1 == count { last } else { &plain })).collect();
        with(stated, &files, |cx| cx.namesake_files(cx.name("Kit"), cx.file_of("kits/k0.x")).len())
    };
    assert_eq!([of(scoped, &hidden), of(scoped, &plain), of("", &hidden)], [count, crate::tables::CLASS_FILES_CAP, crate::tables::CLASS_FILES_CAP]);
}

#[test]
fn the_imports_of_a_name_leave_out_those_that_rename_it() {
    let one = imports(&[r#"{"source":"kit","specifiers":["Kit","Shirt"]}"#, r#"{"source":"away","specifiers":["Kit"],"aliases":{"Kit":"Scarf"}}"#]);
    let two = imports(&[r#"{"source":"club","specifiers":["Kit"]}"#]);
    with("", &[("a.x", &one), ("b.x", &two)], |cx| {
        let of = |name: &str| {
            cx.importers_of_name(cx.name(name)).map(|(file, import)| [cx.run.path(file), cx.run.text(import.source)].join(" ")).collect::<Vec<_>>()
        };
        assert_eq!(of("Kit"), ["a.x kit", "b.x club"]);
        assert_eq!([of("Shirt").len(), of("Scarf").len()], [1, 0]);
    });
}

#[test]
fn a_module_is_called_as_its_file_or_as_its_directory() {
    let of = |path| module_name_of(path, |stem| stem == "mod");
    assert_eq!([of("src/league/club.rs"), of("src/league/mod.rs"), of("club"), of("mod.rs")], [Some("club"), Some("league"), Some("club"), None]);
}

#[test]
fn a_class_holds_those_within_its_lines_but_itself() {
    let rows = [r#"{"name":"Club","line":1,"endLine":9}"#, r#"{"name":"Kit","line":1,"endLine":9}"#, r#"{"name":"Cup","line":5,"endLine":10}"#];
    with("", &[("a.x", &classes(&rows))], |cx| {
        let classes = cx.run.files()[0].classes.of(cx.run.model());
        let holds = |a: usize, b: usize| holds_class(&classes[a], &classes[b]);
        assert_eq!([holds(0, 1), holds(1, 0), holds(0, 0), holds(0, 2)], [true, true, false, false]);
    });
}

#[test]
fn a_nested_class_is_in_scope_where_a_class_inherits_from_its_owner() {
    let club = classes(&[r#"{"name":"Club","line":1,"endLine":9}"#, r#"{"name":"Kit","line":2,"endLine":3}"#]);
    let team = classes(&[r#"{"name":"Team","line":1,"endLine":2,"extends":"league.Club<Cup>"}"#]);
    let heir = |base: &str| classes(&[&format!(r#"{{"name":"Derby","line":1,"endLine":2,"implements":["{base}","{base}"]}}"#)]);
    let of = |base: &str| {
        with(PACKAGES, &[("club.x", &club), ("team.x", &team), ("derby.x", &heir(base))], |cx| {
            let (file, holder, kit) = (cx.file_of("derby.x"), cx.file_of("club.x"), cx.name("Kit"));
            assert_eq!(super_names(cx.run, cx.run.analysis(file).classes.of(cx.run.model()).iter()).len(), 1);
            assert!(!cx.inherits_from_owner(file, holder, cx.name("Club"), ClassIndex::of(cx)), "nothing is around it");
            assert!(cx.named_bare_from(file, holder, cx.name("Club")).unwrap(), "a class at the top");
            [
                cx.extends_enclosing_of(file, holder, kit),
                cx.inherits_from_owner(file, holder, kit, ClassIndex::of(cx)),
                cx.named_bare_from(file, holder, kit).unwrap(),
            ]
        })
    };
    assert_eq!([of("Club"), of("Team"), of("Vendor")], [[true; 3], [false, true, true], [false; 3]]);
}

#[test]
fn an_import_reaches_a_nested_class_by_its_path_or_by_a_wildcard_of_its_owner() {
    let club = packaged("league", &[r#"{"name":"Club","line":1,"endLine":9}"#, r#"{"name":"Kit","line":2,"endLine":3}"#]);
    let of = |import: &str| {
        with(PACKAGES, &[("club.x", &club), ("user.x", &imports(&[import]))], |cx| {
            let (from, holder) = (cx.file_of("user.x"), cx.file_of("club.x"));
            let import = &cx.run.imports_of(from)[0];
            let other = cx.import_spells_other_path(from, import, holder, cx.name("Kit"));
            (cx.import_names_nested(from, holder, cx.name("Kit")), other)
        })
    };
    assert_eq!(of(r#"{"source":"league.Club.Kit","specifiers":["Kit"]}"#), (true, false));
    assert!(of(r#"{"source":"league.Club","specifiers":[],"glob":true}"#).0);
    assert!(!of(r#"{"source":"league","specifiers":[],"glob":true}"#).0);
    assert_eq!(of(r#"{"source":"cup.Kit","specifiers":["Kit"]}"#), (false, true));
}

#[test]
fn a_bare_name_sees_the_classes_of_its_package() {
    let club = |package: &str| packaged(package, &[r#"{"name":"Club","line":1,"endLine":2}"#]);
    let of = |stated: &str| {
        with(stated, &[("a.x", r#""packageName":"league""#), ("near.x", &club("league")), ("far.x", &club("cup"))], |cx| {
            ["near.x", "far.x"].map(|holder| cx.bare_name_visible(cx.file_of("a.x"), cx.file_of(holder), cx.name("Club"), None))
        })
    };
    assert_eq!([of(PACKAGES), of("")], [[true, false], [true, true]]);
}

const BINDS: &str = r#""importsBindNames":{"autoImport":{"source":"^nuxt/","flags":""}},"has":{"importedFile":true}"#;

/// Whether `user` can only reach the `Club` of `path` by its name.
fn unbound(stated: &str, user: &str, path: &str, club: &str) -> bool {
    with(stated, &[("user.x", user), (path, club), ("other.x", "")], |cx| {
        cx.unbound_across_modules(cx.file_of("user.x"), cx.name("Club"), cx.file_of(path)).unwrap()
    })
}

#[test]
fn a_module_reaches_a_class_of_another_module_by_an_import() {
    let module = [exports(&[r#"{"name":"Club","kind":"class"}"#]), class("Club")].join(",");
    let other = imports(&[r#"{"source":"./other","specifiers":["Kit"]}"#]);
    assert!(unbound(BINDS, &other, "club.x", &module));
    assert!(!unbound(BY_PATH, &other, "club.x", &module), "a language whose imports bind no names");
    assert!(!unbound(BINDS, "", "club.x", &module), "a script sees what is global");
    assert!(!unbound(BINDS, &other, "club.x", &class("Club")), "and a script gives it");
    assert_eq!(
        ["club.d.ts", "club.d.mts", "club.d.cts", "club.d.tsx", "clubd.ts"].map(|path| unbound(BINDS, &other, path, &module)),
        [false, false, false, true, true]
    );
    let user = |import: &str| unbound(BINDS, &imports(&[import]), "club.x", &module);
    assert!(!user(r#"{"source":"./club","specifiers":["Kit"]}"#), "it imports from the file");
    assert!(!user(r#"{"source":"./club","specifiers":["Club"]}"#));
    assert!(user(r#"{"source":"vendor","specifiers":["Club"]}"#), "the name is a package's");
    assert!(user(r#"{"source":"vendor","specifiers":["Kit"],"aliases":{"Kit":"Club"}}"#), "renamed or not");
    assert!(!user(r#"{"source":"./other","specifiers":["*"]}"#), "all of a file of the project");
    assert!(!user(r#"{"source":"./other","specifiers":["o"],"isNamespace":true}"#));
    assert!(user(r#"{"source":"vendor","specifiers":["*"]}"#));
}

#[test]
fn a_name_that_an_import_lists_may_be_a_module() {
    let module = [exports(&[r#"{"name":"Club","kind":"class"}"#]), class("Club")].join(",");
    let user = |import: &str, path: &str| unbound(BINDS, &imports(&[import]), path, &module);
    assert!(!user(r#"{"source":"./league","specifiers":["clubs"]}"#, "league/clubs.x"));
    assert!(user(r#"{"source":"./league","specifiers":["cups"]}"#, "league/clubs.x"));
}

#[test]
fn a_sub_project_that_imports_by_itself_keeps_the_look_up() {
    let module = [exports(&[r#"{"name":"Club","kind":"class"}"#]), class("Club")].join(",");
    let user = imports(&[r#"{"source":"vendor","specifiers":["Kit"]}"#]);
    let of = |path: &str, project: &str| {
        let own = [user.as_str(), r#""projectId":"home""#].join(",");
        let list = format!(r#""projectId":"{project}""#);
        with(BINDS, &[("user.x", &own), ("club.x", &module), (path, &list)], |cx| {
            cx.unbound_across_modules(cx.file_of("user.x"), cx.name("Club"), cx.file_of("club.x")).unwrap()
        })
    };
    assert_eq!([of("nuxt/names.x", "home"), of("nuxt/names.x", "away"), of("next/names.x", "home")], [false, true, true]);
}

#[test]
fn a_namespace_that_is_imported_names_the_directory_of_a_file() {
    let of = |source: &str, path: &str| {
        let source = source.replace('\\', r"\\");
        with("", &[("user.x", &imports(&[&format!(r#"{{"source":"{source}"}}"#)])), (path, "")], |cx| {
            cx.imports_directory_of(cx.file_of("user.x"), cx.file_of(path))
        })
    };
    assert_eq!([of("League.Clubs.Home", "src/League.Clubs/Home/Kit.cs"), of("Clubs.Home", "Clubs/Home/Kit.cs")], [true; 2]);
    assert_eq!(
        [r"League\Clubs\Home", "League/Clubs/Home", "League::Clubs::Home", r"\League\\Clubs/Home."].map(|source| of(source, "src/League/Clubs/Home/Kit.cs")),
        [true; 4]
    );
    assert_eq!([of("Home", "League/Home/Kit.cs"), of("ague.Home", "League/Home/Kit.cs"), of("League.Home", "League/Home/Cup/Kit.cs")], [false; 3]);
    assert!(!of("League.Home", "Kit.cs"), "a file at the root");
}
