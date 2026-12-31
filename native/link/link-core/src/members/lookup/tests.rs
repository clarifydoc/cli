use super::{Making, Writer};
use crate::tests::{class, fields, import, importing, list, with_run, with_tables, Given, BY_PATH, PATH_HOOKS};
use crate::Tables;
use link_api::{Hooks, Lexical, NumberTable, Run};
use model::FileId;

/// An import names the file of its path. Where the language confines imports, one of `kits/…` stays in that folder, and what the
/// package itself hands on is the file of the name.
static HOOKS: Hooks = Hooks {
    resolve_import: Some(|_, _, name, cx| cx.file(&format!("{}.ts", name?))),
    import_confinement: Some(|_, source, _| source.starts_with("kits/").then(|| "kits".to_string())),
    ..PATH_HOOKS
};

const CONFINED: &str = r#""has":{"importedFile":true,"resolveImport":true,"importConfinement":true}"#;

#[test]
fn a_renamed_type_has_the_name_of_its_module() {
    let renamed = |own: &[String]| {
        let own = list("imports", own);
        let export = |name: &str| format!(r#""exports":[{{"name":"Kit","kind":"class"}},{{"name":"default","kind":"default"{name}}}]"#);
        let files = [("a.ts", &*own), ("lathe.ts", &*export(r#","sourceName":"Turner""#)), ("plain.ts", &*export(""))];
        with_run(Given::of(&HOOKS, BY_PATH, &files), |cx| {
            let found = Making::new(cx).unwrap().renamed_type(cx.file_of("a.ts"), cx.name("Motor")).unwrap();
            cx.run.texts.get(found).to_string()
        })
    };
    let alias = |source: &str, exported: &str| import(source, &format!(r#""specifiers":["Motor"],"aliases":{{"Motor":"{exported}"}}"#));
    let default = |source: &str| import(source, r#""specifiers":["Motor"],"isDefault":true"#);
    assert_eq!(renamed(&[]), "Motor");
    assert_eq!(renamed(&[alias("lathe.ts", "Engine")]), "Engine");
    assert_eq!(renamed(&[alias("lathe.ts", ""), alias("plain.ts", "Engine")]), "Engine", "an empty name says nothing");
    assert_eq!(renamed(&[default("lathe.ts")]), "Turner");
    assert_eq!(renamed(&[default("plain.ts")]), "Motor", "the default export has no name");
    assert_eq!(renamed(&[default("none.ts")]), "Motor");
    // An import that may fail names the type itself: a later one is its fallback, where the project has the module.
    let guarded = |source: &str| import(source, r#""specifiers":["Motor"],"loadSafe":true"#);
    assert_eq!(renamed(&[guarded("lathe.ts"), alias("plain.ts", "Engine")]), "Motor");
    assert_eq!(renamed(&[guarded("none.ts"), alias("plain.ts", "Engine")]), "Engine");
}

#[test]
fn an_include_closure_goes_from_the_nearest_file_on() {
    let files = [
        ("a.ts", &*importing(&["c.ts", "b.ts", "none.ts"])),
        ("b.ts", &*importing(&["a.ts", "d.ts"])),
        ("c.ts", &*importing(&["e.ts", "b.ts"])),
        ("d.ts", ""),
        ("e.ts", ""),
        ("f.ts", ""),
    ];
    with_run(Given::of(&HOOKS, BY_PATH, &files), |cx| {
        let making = Making::new(cx).unwrap();
        let reached: Vec<&str> = making.closure_of(cx.file_of("a.ts")).unwrap().rows().iter().map(|(file, ())| cx.run.path(*file)).collect();
        assert_eq!(reached, ["a.ts", "c.ts", "b.ts", "e.ts", "d.ts"]);
        assert!(making.includes(cx.file_of("a.ts"), cx.file_of("d.ts")).unwrap());
        assert!(!making.includes(cx.file_of("a.ts"), cx.file_of("f.ts")).unwrap());
    });
}

#[test]
fn a_confined_import_leaves_its_folder_only_for_what_that_hands_on() {
    let names = import("kits/all.ts", r#""specifiers":["Kit","Boot"],"aliases":{"Shoe":"Boot"}"#);
    let own = list("imports", &[import("away.ts", r#""specifiers":["Ball"]"#), names]);
    let files = [("a.ts", &*own), ("Kit.ts", ""), ("away.ts", ""), ("kits/Kit.ts", ""), ("kitsch.ts", "")];
    let away = |stated: &str, name: &str, file: &str| {
        with_run(Given::of(&HOOKS, stated, &files), |cx| Making::new(cx).unwrap().confined_away(cx.name(name), cx.file_of("a.ts"), cx.file_of(file)).unwrap())
    };
    assert!(away(CONFINED, "Kit", "away.ts"));
    assert!(away(CONFINED, "Kit", "kitsch.ts"), "the start of a folder's name is not the folder");
    assert!(!away(CONFINED, "Kit", "kits/Kit.ts"));
    assert!(!away(CONFINED, "Kit", "Kit.ts"), "the package hands this one on");
    assert!(away(CONFINED, "Boot", "away.ts"), "a name in the module of an import that renames it");
    assert!(!away(CONFINED, "Shoe", "away.ts"), "the local name of a type is not what is asked");
    assert!(!away(CONFINED, "Ball", "Kit.ts"), "an import that is not confined leads anywhere");
    assert!(!away(BY_PATH, "Kit", "away.ts"));
}

#[test]
fn a_class_of_a_namespace_is_found_by_the_end_of_its_path() {
    let valve = |space: &str| list("classes", &[class("Valve", [1, 9], &[], space)]);
    let engine = valve(r#""namespace":"League::Engine""#);
    let local = valve(r#""namespace":"Engine","fileLocal":true"#);
    let files = [("a.ts", &*importing(&["b.ts"])), ("b.ts", &*engine), ("c.ts", &*valve(r#""namespace":"Club""#)), ("d.ts", &*local), ("e.ts", &*valve(""))];
    let found = |files: &[(&str, &str)], written: &str| {
        with_run(Given::of(&HOOKS, BY_PATH, files), |cx| {
            Making::new(cx).unwrap().in_namespace(written, cx.file_of("a.ts")).unwrap().map(|class| cx.run.path(class.file).to_string())
        })
    };
    assert_eq!(found(&files, "Engine::Valve").as_deref(), Some("b.ts"));
    assert_eq!(found(&files, "League::Engine::Valve").as_deref(), Some("b.ts"));
    assert_eq!(found(&files, "gine::Valve"), None, "a part of a name is no name");
    assert_eq!(found(&files, "Club::Valve").as_deref(), Some("c.ts"));
    assert_eq!(found(&files, "Cup::Engine::Valve"), None);
    assert_eq!(found(&files, "Valve"), None);
    // Of two files with the class, the one that the includes reach.
    let twice = [files[0], files[1], ("f.ts", &*engine)];
    assert_eq!(found(&twice, "Engine::Valve").as_deref(), Some("b.ts"));
    assert_eq!(found(&[("a.ts", ""), files[1], ("f.ts", &*engine)], "Engine::Valve"), None);
}

#[test]
fn a_file_that_keeps_its_names_to_itself_is_not_looked_in() {
    let kit = list("classes", &[class("Kit", [1, 2], &[], "")]);
    let own = fields(&[r#""localDefinitions":true"#, &kit]);
    let files = [("a.ts", &*importing(&["kit.ts", "own.ts"])), ("kit.ts", &*kit), ("own.ts", &*own)];
    with_run(Given::of(&HOOKS, BY_PATH, &files), |cx| {
        let making = Making::new(cx).unwrap();
        let [a, kit, own] = ["a.ts", "kit.ts", "own.ts"].map(|path| cx.file_of(path));
        assert_eq!(making.files_named(cx.name("Kit"), a), [kit]);
        assert_eq!([kit, own].map(|file| making.includes(a, file).unwrap()), [true, false]);
        assert_eq!(cx.paths.get("own.ts"), Some(own), "everybody else finds it");
    });
}

fn kit(more: &str) -> String {
    list("classes", &[class("Kit", [1, 9], &[], more)])
}

/// The path of the file that is found, empty for none.
fn path(making: &Making, file: Option<FileId>) -> String {
    file.map_or(String::new(), |file| making.run().path(file).to_string())
}

#[test]
fn an_import_says_which_of_the_namesakes_is_meant() {
    const OPEN: &str = r#""importsShareScope":true,"has":{"importedFile":true}"#;
    let kit = kit("");
    let imported = |stated: &str, own: &str, others: &[(&str, &str)]| {
        let files: Vec<(&str, &str)> = [("a.ts", own)].into_iter().chain(others.iter().copied()).collect();
        with_run(Given::of(&HOOKS, stated, &files), |cx| {
            let making = Making::new(cx).unwrap();
            path(&making, making.imported(cx.name("Kit"), cx.file_of("a.ts"), cx.name("Kit")).unwrap())
        })
    };
    let two = [("b.ts", &*kit), ("c.ts", &*kit)];
    let names = |source: &str| list("imports", &[import("b.ts", ""), import(source, r#""specifiers":["Kit"]"#)]);
    assert_eq!(imported(BY_PATH, &names("c.ts"), &two), "c.ts");
    assert_eq!(imported(BY_PATH, &names("c.ts"), &two[1..]), "", "a name of one file is not asked");
    assert_eq!(imported(BY_PATH, &list("imports", &[import("c.ts", r#""isDefault":true"#)]), &two), "c.ts", "a default import may rename it");
    assert_eq!(imported(BY_PATH, &importing(&["c.ts"]), &two), "", "this import does not name it");
    // One that brings it under another name leaves the name to the class of the file, where it has one.
    let renamed = import("c.ts", r#""specifiers":["AwayKit"],"aliases":{"AwayKit":"Kit"}"#);
    let own = |import: &str| fields(&[&kit, &list("imports", &[import])]);
    assert_eq!(imported(BY_PATH, &own(&renamed), &two), "a.ts");
    assert_eq!(imported(BY_PATH, &list("imports", &[&renamed]), &two), "c.ts");
    // Where an import opens the whole file, the one that has the type, and else the one further on.
    assert_eq!(imported(OPEN, &importing(&["none.ts", "c.ts"]), &two), "c.ts");
    assert_eq!(imported(OPEN, &importing(&["b.ts", "c.ts"]), &two), "");
    let (one, both) = (importing(&["c.ts"]), importing(&["b.ts", "c.ts"]));
    assert_eq!(imported(OPEN, &importing(&["way.ts"]), &[two[0], two[1], ("way.ts", &one)]), "c.ts");
    assert_eq!(imported(OPEN, &importing(&["way.ts"]), &[two[0], two[1], ("way.ts", &both)]), "");
}

#[test]
fn a_type_is_of_the_nearest_package_around_its_writer() {
    const NESTED: &str = r#""nestedPackageLookup":true,"typesSpanFiles":true"#;
    let of = |package: &str, holds: &str| fields(&[&format!(r#""packageName":"{package}""#), holds]);
    let project = |id: &str, holds: &str| fields(&[&format!(r#""projectId":"{id}""#), holds]);
    let (own, inner, outer) = (of("league.cup", ""), of("league", &kit("")), of("away", &kit("")));
    let blocks = r#""packageBlocks":[{"name":"away","line":1,"endLine":5},{"name":"league","line":6,"endLine":9}]"#;
    let files = [("a.ts", project("one", &own)), ("b.ts", project("one", &inner)), ("c.ts", project("two", &outer)), ("d.ts", project("one", blocks))];
    let files = files.each_ref().map(|(path, holds)| (*path, &**holds));
    let found = |stated: &str, files: &[(&str, &str)], writer: (&str, Option<u32>), references: &[&str]| {
        let add = |run: &Run, tables: &mut Tables| {
            let mut stated = NumberTable::default();
            references.iter().for_each(|project| stated.set(run.texts.keep(project), ()));
            if !references.is_empty() {
                tables.declared_references.set(run.texts.keep("one"), stated);
            }
        };
        with_tables(Given::of(&HOOKS, stated, files), add, |cx| {
            let making = Making::new(cx).unwrap();
            let writer = Writer { file: cx.file_of(writer.0), line: writer.1 };
            path(&making, making.in_nested_package(cx.name("Kit"), writer).unwrap())
        })
    };
    assert_eq!(found(NESTED, &files, ("a.ts", None), &[]), "b.ts");
    assert_eq!(found("", &files, ("a.ts", None), &[]), "");
    assert_eq!(found(NESTED, &files[..2], ("a.ts", None), &[]), "", "one package leaves nothing to say");
    // A file of several packages: the one at the line.
    assert_eq!(found(NESTED, &files, ("d.ts", Some(2)), &[]), "c.ts");
    assert_eq!(found(NESTED, &files, ("d.ts", Some(7)), &[]), "b.ts");
    // A sub-project that is not referenced is not searched.
    assert_eq!(found(NESTED, &files, ("d.ts", Some(2)), &["none"]), "");
    assert_eq!(found(NESTED, &files, ("d.ts", Some(2)), &["two"]), "c.ts");
}

#[test]
fn a_file_asks_its_own_class_then_its_imports_then_the_distance() {
    let (plain, local, part) = (kit(""), kit(r#""fileLocal":true"#), kit(r#""extension":true"#));
    let names = list("imports", &[import("far/c.ts", r#""specifiers":["Kit"]"#)]);
    let found = |own: &str, others: &[(&str, &str)], outside: bool| {
        let files: Vec<(&str, &str)> = [("club/a.ts", own)].into_iter().chain(others.iter().copied()).collect();
        with_run(Given::of(&HOOKS, BY_PATH, &files), |cx| {
            let making = Making::new(cx).unwrap();
            path(&making, making.file_of(cx.name("Kit"), cx.file_of("club/a.ts"), outside, None, None).unwrap())
        })
    };
    let two = [("club/b.ts", &*plain), ("far/c.ts", &*plain)];
    assert_eq!(found("", &two, false), "club/b.ts");
    assert_eq!(found(&names, &two, false), "far/c.ts");
    assert_eq!(found(&fields(&[&names, &local]), &two, false), "club/a.ts", "a class of the file alone goes before an import");
    assert_eq!(found(&fields(&[&names, &local]), &two, true), "far/c.ts", "it is not the one that is asked for");
    assert_eq!(found(&fields(&[&names, &plain]), &two, false), "far/c.ts");
    assert_eq!(found(&plain, &two, false), "club/a.ts");
    assert_eq!(found(&part, &two[..1], false), "club/b.ts", "a part only adds to the type");
    // What another file keeps to itself is that of who includes the file.
    assert_eq!(found("", &[("club/b.ts", &local)], false), "");
    assert_eq!(found(&importing(&["club/b.ts"]), &[("club/b.ts", &local)], false), "club/b.ts");
}

#[test]
fn the_type_of_a_member_is_read_where_the_member_is_declared() {
    let (home, plain) = (kit(r#""namespace":"Home""#), kit(""));
    let names = |source: &str| list("imports", &[import(source, r#""specifiers":["Kit"]"#)]);
    let base = |space: &str, more: &str| fields(&[&list("classes", &[class("Base", [3, 9], &[], space)]), more]);
    let found = |heir: &str, base: &str, line: Option<u32>| {
        let files = [("heir/a.ts", heir), ("base/a.ts", base), ("heir/kit.ts", &*home), ("base/kit.ts", &*plain)];
        with_run(Given::of(&HOOKS, BY_PATH, &files), |cx| {
            let making = Making::new(cx).unwrap();
            path(&making, making.member_type_file(cx.name("Kit"), cx.file_of("heir/a.ts"), cx.file_of("base/a.ts"), line, None).unwrap())
        })
    };
    assert_eq!(found("", &base("", ""), None), "base/kit.ts");
    assert_eq!(found(&names("heir/kit.ts"), &base("", ""), None), "heir/kit.ts", "the base does not say it, what the heir includes does");
    assert_eq!(found(&names("heir/kit.ts"), &base("", r#""packageName":"base""#), None), "base/kit.ts");
    assert_eq!(found(&names("heir/kit.ts"), &base("", &names("base/kit.ts")), None), "base/kit.ts");
    // A class of a namespace that is not around the member's class is no answer.
    let around = |space: &str| found(&names("heir/kit.ts"), &base(&format!(r#""namespace":"{space}""#), ""), Some(3));
    assert_eq!([around("Away"), around("Home"), around("Home::Cup"), around("Homes")], ["base/kit.ts", "heir/kit.ts", "heir/kit.ts", "base/kit.ts"]);
}

#[test]
fn a_file_says_its_types_by_its_package_a_class_or_an_import() {
    let says = |holds: &str| {
        with_run(Given::of(&HOOKS, BY_PATH, &[("a.ts", holds), ("b.ts", &kit("")), ("c.ts", &kit(""))]), |cx| {
            Making::new(cx).unwrap().says_its_types(cx.name("Kit"), cx.file_of("a.ts"), cx.name("Shirt")).unwrap()
        })
    };
    assert!(says(r#""packageName":"league""#) && says(r#""declaredNamespace":"League""#));
    assert!(says(r#""packageBlocks":[{"name":"league","line":1,"endLine":5}]"#));
    assert!(says(&kit("")));
    assert!(says(&list("imports", &[import("b.ts", r#""isDefault":true"#)])));
    assert!(says(&list("imports", &[import("none.ts", r#""specifiers":["Shirt"]"#)])));
    assert!(says(&list("imports", &[import("none.ts", r#""specifiers":["Kit"],"aliases":{"Shirt":"Kit"}"#)])));
    assert!(!says("") && !says(r#""packageName":"","packageBlocks":[]"#));
    assert!(!says(&list("imports", &[import("none.ts", r#""specifiers":["Boot"]"#)])));
}

#[test]
fn a_class_behind_its_owner_is_the_one_that_the_owner_names() {
    let held = |owner: &str, more: &str| list("classes", &[class(owner, [1, 9], &[], more), class("Entry", [2, 3], &[], "")]);
    let types = |to: &str| list("classes", &[class("Types", [1, 9], &[], &format!(r#""typeMembers":{{"Player":"{to}"}}"#))]);
    let found = |to: &str, path: &str| {
        let files = [("a.ts", ""), ("home.ts", &*held("Home", "")), ("away.ts", &*held("Away", "")), ("types.ts", &*types(to)), ("kit.ts", &*kit(""))];
        with_run(Given::of(&HOOKS, r#""ownerPathTypes":true"#, &files), |cx| {
            let (making, a) = (Making::new(cx).unwrap(), cx.file_of("a.ts"));
            let found = making.owned_member_type(path, Some(path), a, a).unwrap();
            found.map_or(String::new(), |found| format!("{}:{}", cx.run.path(found.file), cx.run.texts.get(found.name)))
        })
    };
    assert_eq!(found("Kit", "Away.Entry"), "away.ts:Entry");
    assert_eq!(found("Kit", "Away.Row"), "");
    assert_eq!(found("Kit", "Types.Player"), "kit.ts:Kit");
    assert_eq!(found("Home.Entry", "Types.Player"), "home.ts:Entry", "an owner may name a class of another owner");
    assert_eq!(found("Types.Player", "Types.Player"), "", "one that names itself leads nowhere");
}

#[test]
fn the_base_of_a_class_is_the_one_its_name_finds() {
    let heir = |base: &str, more: &str| fields(&[&list("classes", &[class("Heir", [1, 2], &[], &format!(r#""extends":"{base}""#))]), more]);
    let base = |own: &str| {
        with_run(Given::of(&HOOKS, BY_PATH, &[("club/a.ts", own), ("club/kit.ts", &kit("")), ("far/kit.ts", &kit(""))]), |cx| {
            let (making, file) = (Making::new(cx).unwrap(), cx.file_of("club/a.ts"));
            let found = making.base_of(making.declared(file, cx.name("Heir")).unwrap(), file).unwrap();
            found.map_or(String::new(), |found| format!("{}:{}", cx.run.path(found.file), cx.run.texts.get(found.name)))
        })
    };
    assert_eq!(base(&heir("Kit", "")), "club/kit.ts:Kit");
    assert_eq!(base(&heir("Kit<Shirt>", "")), "club/kit.ts:Kit");
    assert_eq!([base(&heir("", "")), base(&heir("<Shirt>", "")), base(&heir("Boot", ""))], [""; 3]);
    let renames = list("imports", &[import("far/kit.ts", r#""specifiers":["Shirt"],"aliases":{"Shirt":"Kit"}"#)]);
    assert_eq!(base(&heir("Shirt", &renames)), "far/kit.ts:Kit");
}

#[test]
fn a_bare_name_is_the_class_of_the_scopes_around_it() {
    /// A class goes by its name behind that of its namespace, and the classes around a line are open there.
    static LEXICAL: Hooks = Hooks {
        lexical_constants: &Lexical {
            path_of: Some(|class, _, run| {
                let space = run.class_namespace(class).map_or(String::new(), |space| [run.texts.get(space), "::"].concat());
                space + run.texts.get(run.class_name(class))
            }),
            nesting: Some(|classes, line, run| {
                let open = classes.iter().rev().filter(|class| class.line <= line && line <= class.end_line);
                open.map(|class| run.texts.get(run.class_name(class)).to_string()).collect()
            }),
        },
        ..PATH_HOOKS
    };
    let own = list("classes", &[class("Cup", [1, 9], &[], ""), class("Club", [11, 12], &[], "")]);
    let named = |name: &str, others: &[(&str, &str)], line: u32| {
        let kits: Vec<(&str, String)> = others.iter().map(|(path, space)| (*path, kit(space))).collect();
        let files: Vec<(&str, &str)> = [("a.rb", &*own)].into_iter().chain(kits.iter().map(|(path, holds)| (*path, &**holds))).collect();
        let given = Given { language: "ruby", hooks: &LEXICAL, stated: r#""has":{"lexicalConstants":true}"#, files: &files, ..Given::default() };
        with_run(given, |cx| {
            let making = Making::new(cx).unwrap();
            let found = cx.constant_ref_in(making.classes(), cx.name(name), cx.run.analysis(cx.file_of("a.rb")), line).unwrap();
            path(&making, found.map(|found| found.file))
        })
    };
    let two = [("cup.rb", r#""namespace":"Cup""#), ("kit.rb", "")];
    assert_eq!([named("Kit", &two, 5), named("Kit", &two, 11)], ["cup.rb", "kit.rb"]);
    assert_eq!(named("Kit", &two[1..], 5), "", "a name of one file is not asked");
    assert_eq!(named("Cup::Kit", &two, 5), "", "nor is a path");
    assert_eq!(named("Kit", &[("one.rb", ""), ("two.rb", "")], 5), "", "two at one path decide nothing");
}
