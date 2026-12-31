use super::{at, beside, declared, method, part, read, spanning};
use crate::tests::{borrowed, class, classes, fields, function, importing, with_run, with_tables, Given, BY_PATH, PATH_HOOKS};
use crate::{Cx, SymbolDef, TypeRef};
use link_api::{Hooks, Lexical};

/// The classes from line 100 on stand at another path.
static PATHS: Hooks = Hooks {
    lexical_constants: &Lexical {
        path_of: Some(|class, _, run| format!("{}::{}", if class.line < 100 { "Cup" } else { "Staff" }, run.texts.get(run.class_name(class)))),
        nesting: Some(|_, _, _| Vec::new()),
    },
    ..Hooks::NONE
};

/// A class whose parts are declared at one path, in a file beside one with these classes.
fn at_its_path<T>(rows: &[String], ask: impl FnOnce(Cx, TypeRef) -> T) -> T {
    let files = [("cup/a.rb", declared("")), ("cup/b.rb", classes(rows))];
    let stated = r#""typesSpanFiles":true,"has":{"lexicalConstants":true}"#;
    with_run(Given { language: "ruby", hooks: &PATHS, stated, files: &borrowed(&files), ..Given::default() }, |cx| ask(cx, at(cx, "cup/a.rb", "Club")))
}

fn club(line: u32, name: &str) -> String {
    class("Club", [line, line + 5], &[method(name, line + 1)], "")
}

#[test]
fn a_part_is_declared_at_the_path_of_the_class() {
    let of = |rows: &[String]| at_its_path(rows, |cx, class| cx.method_beside_class(class, cx.name("Play"), None).unwrap().map(|hit| read(cx, hit)));
    assert_eq!(of(&[club(2, "Play")]).as_deref(), Some("cup/b.rb Club.Play 3"));
    assert_eq!(of(&[club(102, "Play")]), None, "another path");
    assert_eq!(of(&[club(2, "Rest"), club(102, "Play")]), None, "the declaration at the path has no such method");
    assert_eq!(of(&[club(2, "Play"), club(102, "Play")]).as_deref(), Some("cup/b.rb Club.Play 3"), "the one at the path");
    assert_eq!(of(&[club(92, "Rest"), club(102, "Play"), club(80, "Play")]).as_deref(), Some("cup/b.rb Club.Play 81"));
}

#[test]
fn the_base_is_that_of_a_part_at_the_same_path() {
    let of = |rows: &[String]| at_its_path(rows, |cx, class| cx.base_of_split_type(class).unwrap().map(|base| cx.run.texts.get(base).to_string()));
    let part = |line: u32, base: &str| class("Club", [line, line + 5], &[], &format!(r#""extends":"{base}""#));
    assert_eq!(of(&[part(102, "Fans"), part(2, "Team")]).as_deref(), Some("Team"));
    assert_eq!(of(&[part(102, "Fans"), club(2, "Play")]), None);
}

/// The answer for a class of a header whose parts are the other files; each file with what it includes.
fn including(files: &[(&str, &[&str], String)]) -> Option<String> {
    let holds: Vec<String> = files.iter().map(|(_, includes, holds)| fields(&[&importing(includes), holds])).collect();
    let files: Vec<(&str, &str)> = files.iter().zip(&holds).map(|((path, ..), holds)| (*path, holds.as_str())).collect();
    let stated = fields(&[r#""typesSpanFiles":true,"importsShareScope":true"#, BY_PATH]);
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &files, ..Given::default() }, |cx| {
        let hit = cx.method_beside_class(at(cx, files[0].0, "Club"), cx.name("Play"), None).unwrap();
        hit.map(|hit| read(cx, hit))
    })
}

#[test]
fn a_part_includes_the_declaration_that_it_adds_to() {
    let out_of_line = |line: u32| part(line, r#""extension":true"#);
    let none: &[&str] = &[];
    let header = || ("cup/club.h", none, declared(""));
    let first = |includes| ("cup/a.cpp", includes, out_of_line(2));
    let second = || ("cup/b.cpp", none, out_of_line(20));
    let rival = || ("cup/other.h", none, declared(""));
    let own: &[&str] = &["cup/club.h"];
    let others: &[&str] = &["cup/other.h"];
    assert_eq!(including(&[header(), first(own), second()]).as_deref(), Some("cup/a.cpp Club.Play 3"), "of two the one that includes it");
    assert_eq!(including(&[header(), first(none), second()]), None);
    assert_eq!(including(&[header(), first(others), rival()]), None, "it adds to the class of the other header");
    assert_eq!(including(&[header(), first(others)]).as_deref(), Some("cup/a.cpp Club.Play 3"), "no other header declares it");
    assert_eq!(including(&[header(), first(none), rival()]).as_deref(), Some("cup/a.cpp Club.Play 3"), "it includes neither");
    let both: &[&str] = &["cup/other.h", "cup/club.h"];
    assert_eq!(including(&[header(), first(both), rival()]).as_deref(), Some("cup/a.cpp Club.Play 3"));
    let whole = ("cup/a.cpp", others, part(2, ""));
    assert_eq!(including(&[header(), whole, rival()]).as_deref(), Some("cup/a.cpp Club.Play 3"), "a declaration of its own stays");
}

#[test]
fn a_part_that_no_call_means_leaves_the_other_one() {
    let files = [("cup/a.cs", declared("")), ("cup/b.cs", part(2, "")), ("cup/c.cs", part(20, ""))];
    let of = |uncallable: &[&str]| {
        let mark = |run: &link_api::Run, tables: &mut crate::Tables| {
            let name = run.texts.keep("Club.Play");
            uncallable.iter().for_each(|path| tables.symbols.declare(run.file(path).unwrap(), name, SymbolDef::new(name, 9, SymbolDef::UNCALLABLE)));
        };
        with_tables(spanning(&borrowed(&files)), mark, |cx| {
            let hit = cx.method_beside_class(at(cx, "cup/a.cs", "Club"), cx.name("Play"), None).unwrap();
            hit.map(|hit| read(cx, hit))
        })
    };
    assert_eq!(of(&["cup/b.cs"]).as_deref(), Some("cup/c.cs Club.Play 21"));
    assert_eq!([of(&[]), of(&["cup/b.cs", "cup/c.cs"])], [None, None], "both or none of them");
}

#[test]
fn a_part_is_of_the_package_of_the_class() {
    let package = |name: &str, holds: &str| fields(&[&format!(r#""packageName":"{name}""#), holds]);
    let of = |other: &str| {
        let club = package("league.cup", &declared(""));
        beside(r#""nestedPackageLookup":true"#, &[("cup/a.cs", &club), ("cup/b.cs", other)], None).is_some()
    };
    assert_eq!([of(&package("league.cup", &part(2, ""))), of(&package("league", &part(2, ""))), of(&part(2, ""))], [true, false, false]);
    let block = |name: &str| fields(&[&format!(r#""packageBlocks":[{{"name":"{name}","line":1,"endLine":30}}]"#), &part(2, "")]);
    assert_eq!([of(&block("league.cup")), of(&block("staff"))], [true, false], "the block around it says the package");
    let markup = package("staff", &fields(&[r#""language":"razor""#, &part(2, "")]));
    assert!(of(&markup), "a part in another language of the family");
}

#[test]
fn a_block_that_implements_an_interface_comes_from_any_sub_project() {
    let of = |more: &str| {
        let own = fields(&[r#""projectId":"league""#, &declared("")]);
        let other = fields(&[r#""projectId":"staff""#, &part(2, more)]);
        beside("", &[("league/a.cs", &own), ("staff/b.cs", &other)], None).is_some()
    };
    assert!(of(r#""extension":true,"implements":["Playable"]"#));
    assert_eq!([of(r#""extension":true"#), of(r#""implements":["Playable"]"#), of("")], [false; 3]);
}

#[test]
fn a_package_reaches_the_functions_of_its_other_directories() {
    let holds = |package: &str, name: &str| {
        let package = if package.is_empty() { String::new() } else { format!(r#""packageName":"{package}""#) };
        fields(&[&package, &crate::tests::list("functions", &[function(name, [2, 3], "")])])
    };
    let of = |stated: &str, own: &str, files: &[(&str, String)], name: &str| {
        let own = if own.is_empty() { String::new() } else { format!(r#""packageName":"{own}""#) };
        let mut given = vec![("cup/a.kt", own.as_str())];
        given.extend(files.iter().map(|(path, holds)| (*path, holds.as_str())));
        with_run(Given { language: "kotlin", stated, files: &given, ..Given::default() }, |cx| {
            let (file, name) = (cx.file_of("cup/a.kt"), cx.name(name));
            let found = cx.directory_function(file, name).map(|found| cx.run.path(found.file).to_string());
            assert_eq!(cx.own_directory_function(file, name), found.is_some());
            found
        })
    };
    let scope = r#""packageScope":true"#;
    let far = [("staff/b.kt", holds("league", "tally"))];
    assert_eq!(of(scope, "league", &far, "tally").as_deref(), Some("staff/b.kt"));
    assert_eq!([of("", "league", &far, "tally"), of(scope, "", &far, "tally"), of(scope, "squad", &far, "tally")], [None, None, None]);
    let two = [("cup/b.kt", holds("league", "tally")), ("staff/b.kt", holds("league", "tally"))];
    assert_eq!(of(scope, "league", &two, "tally"), None, "two files declare it");
    let other = [("cup/b.kt", holds("squad", "tally")), ("staff/b.kt", holds("league", "tally"))];
    assert_eq!(of(scope, "league", &other, "tally").as_deref(), Some("staff/b.kt"), "a file of another package beside it does not count");
}

#[test]
fn a_name_that_two_builds_declare_is_the_one_of_the_default_build() {
    let whistle = |file: &str, is_left_out: bool| {
        let left_out = if is_left_out { r#""excludedFromDefaultBuild":"kit""# } else { "" };
        (file.to_string(), fields(&[left_out, &crate::tests::list("functions", &[function("whistle", [2, 3], "")])]))
    };
    let of = |is_caller_out: bool, files: &[(String, String)]| {
        let own = if is_caller_out { r#""excludedFromDefaultBuild":"kit""# } else { "" };
        let mut given = vec![("cup/a.go", own)];
        given.extend(files.iter().map(|(path, holds)| (path.as_str(), holds.as_str())));
        with_run(Given { language: "go", files: &given, ..Given::default() }, |cx| {
            let found = cx.directory_function(cx.file_of("cup/a.go"), cx.name("whistle"));
            found.map(|found| cx.run.path(found.file).to_string())
        })
    };
    let two = [whistle("cup/b.go", true), whistle("cup/c.go", false)];
    assert_eq!(of(false, &two).as_deref(), Some("cup/c.go"));
    assert_eq!(of(true, &two), None, "a caller that is left out may run either");
    assert_eq!(of(false, &two[..1]).as_deref(), Some("cup/b.go"), "the only one stays");
    assert_eq!(of(false, &[whistle("cup/b.go", true), whistle("cup/c.go", true)]), None);
    assert_eq!(of(false, &[whistle("cup/b.go", false), whistle("cup/c.go", false)]), None);
}
