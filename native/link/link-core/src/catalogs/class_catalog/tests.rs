use super::parts::Declaration;
use super::*;
use crate::tests::{class, fields, function, list, with_run, Given};
use link_api::{Hooks, ImportedFile};
use std::slice::from_ref;

/// An import names the file of its path. With a rule for the names it lists, a name has a file of its own beside that.
static HOOKS: Hooks = Hooks {
    resolve_import: Some(|_, source, name, cx| name.and_then(|name| cx.file(&format!("{source}/{name}.x"))).or_else(|| cx.file(source))),
    imported_file: Some(|_, source, cx| cx.file(source).map_or(ImportedFile::Unknown, ImportedFile::At)),
    ..Hooks::NONE
};

fn over<T>(stated: &str, files: &[(&str, String)], test: impl FnOnce(Cx) -> T) -> T {
    let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
    with_run(Given { language: "swift", hooks: &HOOKS, stated, files: &files, ..Given::default() }, test)
}

fn classes(rows: &[String]) -> String {
    list("classes", rows)
}

fn part(name: &str, line: u32, more: &str) -> String {
    class(name, [line, line + 1], &[], &fields(&[r#""extension":true"#, more]))
}

fn import(source: &str, more: &str) -> String {
    list("imports", &[format!(r#"{{"source":"{source}"{}{more}}}"#, if more.is_empty() { "" } else { "," })])
}

/// The entry for all and those of the families: the file, the line, the constructor with its line, the count and whether parts
/// stand apart.
fn entries(cx: Cx, name: &str) -> Vec<String> {
    let catalog = class_catalog(cx).unwrap();
    let Some(found) = catalog.get(cx.name(name)) else { return Vec::new() };
    let told = |entry: &ClassEntry| {
        let made = entry.constructor.map_or(String::new(), |(symbol, line)| format!(" {}:{line}", cx.run.texts.get(symbol)));
        format!("{}:{}{made} x{}{}", cx.run.path(entry.file), entry.line, entry.count, if entry.parts_apart { " apart" } else { "" })
    };
    std::iter::once(told(&found.all)).chain(found.families.iter().map(|(family, entry)| format!("{} {}", cx.run.texts.get(*family), told(entry)))).collect()
}

const SPANS: &str = r#""typesSpanFiles":true"#;
const INCLUDES: &str = r#""typesSpanFiles":true,"importsShareScope":true,"has":{"importedFile":true}"#;
const IMPORTS: &str = r#""typesSpanFiles":true,"has":{"importedFile":true,"resolveImport":true}"#;

#[test]
fn a_class_is_made_by_the_constructor_it_declares() {
    let methods = |names: &[&str]| names.iter().map(|name| function(name, [2, 3], "")).collect::<Vec<_>>();
    let made = |class_name: &str, names: &[&str], spelled_new| {
        let holds = [("a.x", classes(&[class(class_name, [1, 9], &methods(names), "")]))];
        over(r#""constructorNames":["init"]"#, &holds, |cx| {
            let class = &cx.run.files()[0].classes.of(cx.run.model())[0];
            own_constructor(cx.run, class, cx.run.files()[0].language, spelled_new).map(|method| cx.run.text(method.name).to_string())
        })
    };
    for name in ["constructor", "__init__", "__construct", "New", "new", "init", "Kit", "Club::Kit"] {
        assert_eq!(made("Club::Kit", &["open", name], true).as_deref(), Some(name));
    }
    assert_eq!(made("Kit", &["initialize", "Club"], true), None);
    assert_eq!(made("Kit", &["new", "New", "Kit"], false).as_deref(), Some("Kit"));
    assert_eq!(made("new", &["new"], false).as_deref(), Some("new"), "the name of the class itself");
}

#[test]
fn a_name_has_its_first_class_and_a_count() {
    let made = class("Club", [4, 9], &[function("new", [5, 6], "")], "");
    let files = [("a/one.x", classes(&[class("Club", [1, 2], &[], ""), made.clone()])), ("a/two.x", classes(&[made]))];
    over("", &files, |cx| {
        assert_eq!(entries(cx, "Club"), ["a/one.x:1 x3", "swift a/one.x:1 x3"], "where a type is whole in its file, a later one adds nothing");
        assert_eq!(entries(cx, "Kit"), [""; 0]);
    });
}

#[test]
fn a_type_split_over_a_folder_is_one_and_the_part_with_the_constructor_stands_for_it() {
    let plain = |line| classes(&[class("Club", [line, line + 1], &[], "")]);
    let made = |line| classes(&[class("Club", [line, line + 5], &[function("new", [line + 1, line + 2], "")], "")]);
    let files = [("a/one.x", plain(1)), ("a/two.x", made(3)), ("a/three.x", made(7)), ("b/four.x", plain(9)), ("b/five.x", made(11))];
    over(SPANS, &files, |cx| {
        let two = "a/two.x:3 Club.new:4 x2";
        assert_eq!(entries(cx, "Club"), [two.to_string(), format!("swift {two}")], "the first constructor stays, and so does the folder");
    });
    over(SPANS, &[("a/one.x", plain(1)), ("b/four.x", plain(9)), ("b/five.x", made(11))], |cx| {
        assert_eq!(entries(cx, "Club")[0], "a/one.x:1 x2", "the entry stands for another folder");
    });
}

#[test]
fn each_language_family_counts_its_own() {
    let files = r#"[{"filePath":"a.go","language":"go","classes":[{"name":"Club","line":1}]},{"filePath":"b.java","language":"java","classes":[{"name":"Club","line":2}]},
        {"filePath":"c.kt","language":"kotlin","classes":[{"name":"Club","line":3}]}]"#;
    crate::tests::with_facts(files, [r#"{"java":{"has":{},"family":"jvm"},"kotlin":{"has":{},"family":"jvm"}}"#, r#"{"java":{},"kotlin":{}}"#], |run| {
        let mut building = crate::tables::Building::make(run, &mut ());
        building.caches = crate::Caches::new(run);
        assert_eq!(entries(building.cx(), "Club"), ["a.go:1 x3", "go a.go:1 x1", "jvm b.java:2 x2"]);
    });
}

#[test]
fn a_part_in_another_folder_is_no_second_class() {
    let club = classes(&[class("Club", [1, 2], &[], "")]);
    let entry = |stated: &str, more: &[(&str, String)]| over(stated, &[&[("a/club.x", club.clone())], more].concat(), |cx| entries(cx, "Club")[0].clone());
    let beside = |imports: String| [("b/part.x", fields(&[&classes(&[part("Club", 5, "")]), &imports]))];
    assert_eq!(entry(INCLUDES, &beside(import("a/club.x", ""))), "a/club.x:1 x1 apart");
    assert_eq!(entry(INCLUDES, &beside(String::new())), "a/club.x:1 x2", "a type that the file does not include is another one");
    assert_eq!(entry(IMPORTS, &beside(import("a/club.x", r#""specifiers":["Club"]"#))), "a/club.x:1 x1 apart");
    assert_eq!(entry(IMPORTS, &beside(import("a/club.x", ""))), "a/club.x:1 x2");
    let same_folder = [("a/part.x", classes(&[part("Club", 5, "")]))];
    assert_eq!(entry(INCLUDES, &same_folder), "a/club.x:1 x1", "a part beside its declaration is one with it");
}

#[test]
fn where_a_part_may_extend_a_library_the_file_has_to_see_the_declaration() {
    let stated = r#""typesSpanFiles":true,"partsExtendLibraryTypes":true"#;
    let club = |more: &str| fields(&[&classes(&[class("Club", [1, 2], &[], more)]), r#""projectId":"league""#]);
    let entry = |declared: String, part_in: &str| {
        let files = [("a/club.x", declared), ("b/part.x", fields(&[&classes(&[part("Club", 5, "")]), part_in]))];
        over(stated, &files, |cx| entries(cx, "Club")[0].clone())
    };
    let league = r#""projectId":"league""#;
    assert_eq!(entry(club(""), league), "a/club.x:1 x1 apart");
    assert_eq!(entry(club(""), r#""projectId":"cup""#), "a/club.x:1 x2", "it states no package, so only its own sub-project sees it");
    assert_eq!(entry(fields(&[&club(""), r#""packageName":"league""#]), r#""projectId":"cup""#), "a/club.x:1 x1 apart");
    assert_eq!(entry(club(r#""markers":["private"]"#), league), "a/club.x:1 x2");
}

/// The declaration that the part `Club` of the first file adds to, told by its file and its line.
fn declared(stated: &str, files: &[(&str, String)]) -> Option<String> {
    over(stated, files, |cx| {
        let file = cx.run.files()[0].file_path;
        let part = cx.run.files()[0].classes.ids().next().unwrap();
        let found = cx.declaration_part_names(part, file).unwrap();
        found.map(|Declaration { file, class }| format!("{}:{}", cx.run.path(file), class.of(cx.run.model()).line))
    })
}

#[test]
fn a_part_adds_to_the_class_of_its_file_or_of_the_header_it_pairs_with() {
    let club = |line| class("Club", [line, line + 1], &[], "");
    assert_eq!(declared("", &[("a.x", classes(&[part("Club", 1, ""), club(4)])), ("b.x", classes(&[club(1)]))]).as_deref(), Some("a.x:4"));
    let paired =
        class("Club", [1, 9], &[function("open", [2, 3], ""), function("play", [4, 5], r#""pairedWith":{"file":"b.x","line":2}"#)], r#""addsMethods":true"#);
    assert_eq!(declared("", &[("a.x", classes(from_ref(&paired))), ("b.x", classes(&[club(7)]))]).as_deref(), Some("b.x:7"));
    assert_eq!(declared("", &[("a.x", classes(from_ref(&paired))), ("b.x", classes(&[part("Club", 7, "")]))]), None);
    assert_eq!(declared("", &[("a.x", classes(from_ref(&paired)))]), None, "a header that is no file of the run");
}

#[test]
fn of_several_included_classes_the_one_that_holds_something_is_meant() {
    let includes = list("imports", &["b.x", "c.x"].map(|source| format!(r#"{{"source":"{source}"}}"#)));
    let first = |more: &str| ("a.x", fields(&[&classes(&[part("Club", 1, more)]), &includes]));
    let club =
        |methods: &[&str], more: &str| classes(&[class("Club", [3, 9], &methods.iter().map(|name| function(name, [4, 5], "")).collect::<Vec<_>>(), more)]);
    let found = |b: String, c: String| declared(INCLUDES, &[first(""), ("b.x", b), ("c.x", c)]);
    assert_eq!(found(club(&[], ""), club(&["open"], "")).as_deref(), Some("c.x:3"));
    assert_eq!(found(club(&[], r#""properties":[{"name":"kit"}]"#), club(&[], "")).as_deref(), Some("b.x:3"));
    assert_eq!(found(club(&["open"], ""), club(&["open"], "")), None);
    assert_eq!(found(club(&[], ""), club(&[], "")), None);
    let spaced = [first(r#""namespace":"cup""#), ("b.x", club(&[], r#""namespace":"league""#)), ("c.x", club(&[], r#""namespace":"cup::home""#))];
    assert_eq!(declared(INCLUDES, &spaced).as_deref(), Some("c.x:3"), "the namespace of the part leaves one");
}

#[test]
fn an_import_leads_through_files_that_hand_the_type_on() {
    let club = |line| classes(&[class("Club", [line, line + 1], &[], "")]);
    let imports = |rows: &[&str]| list("imports", &rows.iter().map(|row| format!("{{{row}}}")).collect::<Vec<_>>());
    let first = |rows: &[&str]| ("a.x", fields(&[&classes(&[part("Club", 1, "")]), &imports(rows)]));
    let stated = format!(r#"{IMPORTS},"relativeTypeQualifiers":["super","self"]"#);
    let found = |rows: &[&str], others: &[(&str, String)]| declared(&stated, &[&[first(rows)], others].concat());
    let binds = r#""source":"b.x","specifiers":["Club"]"#;

    let circle = [
        ("b.x", imports(&[r#""source":"c.x","specifiers":["Club"]"#])),
        ("c.x", imports(&[binds, r#""source":"d.x","specifiers":["Club"]"#])),
        ("d.x", club(6)),
    ];
    assert_eq!(found(&[binds], &circle).as_deref(), Some("d.x:6"));
    assert_eq!(
        found(&[r#""source":"b.x","specifiers":["Club"],"aliases":{"Club":"Side"}"#], &[("b.x", classes(&[class("Side", [8, 9], &[], "")]))]).as_deref(),
        Some("b.x:8")
    );
    assert_eq!(
        found(&[binds, r#""source":"c.x","specifiers":["*"]"#], &[("b.x", String::new()), ("c.x", club(2))]),
        None,
        "the import that binds the name decides alone"
    );
    for all in [r#""source":"c.x","specifiers":["*"]"#, r#""source":"c.x","glob":true"#, r#""source":"super::self.super""#] {
        assert_eq!(found(&[all], &[("c.x", club(2)), ("super::self.super", club(2))]).map(|at| at.ends_with(":2")), Some(true), "{all}");
    }
    assert_eq!(found(&[r#""source":"c.x""#], &[("c.x", club(2))]), None);
    let two = [binds, r#""source":"c.x","specifiers":["Club"]"#];
    assert_eq!(found(&two, &[("b.x", club(2)), ("c.x", club(2))]), None, "two classes decide nothing");
    assert_eq!(found(&[binds, binds], &[("b.x", club(2))]).as_deref(), Some("b.x:2"));
    assert_eq!(declared("", &[first(&[binds]), ("b.x", club(2))]), None, "the language has no rule for imports");
}
