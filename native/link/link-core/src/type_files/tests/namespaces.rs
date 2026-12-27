//! Classes that stand in namespaces and packages, and constants that are looked up lexically.

use super::*;
use crate::tests::{fields, with_run};
use crate::type_files::namespaced::NamespaceScope;
use link_api::Lexical;

const PLAIN: &str = r#""has":{"importedFile":true}"#;

/// The class `name` of a namespace.
fn in_space(name: &str, space: &str) -> String {
    classes(&[&row(name, space)])
}

fn row(name: &str, space: &str) -> String {
    format!(r#"{{"name":"{name}","line":1,"endLine":2,"namespace":"{space}"}}"#)
}

fn includes(sources: &[&str]) -> String {
    let rows: Vec<String> = sources.iter().map(|source| format!(r#"{{"source":"{source}"}}"#)).collect();
    format!(r#""imports":[{}]"#, rows.join(","))
}

/// The class that `user.x` means on a line inside the namespaces `chain`, the innermost first, with those of its `using` lines.
fn seen(written: &str, chain: &[&str], usings: &[&str], files: &[(&str, &str)]) -> String {
    with(PLAIN, files, |cx| {
        let texts = |all: &[&str]| all.iter().map(|text| cx.name(text)).collect();
        let scope = || Ok(NamespaceScope { chain: texts(chain), usings: texts(usings) });
        told(cx.run, cx.namespaced_type_ref(written, cx.file_of("user.x"), Some(&scope)).unwrap())
    })
}

/// The same where nobody knows the line.
fn anywhere(written: &str, files: &[(&str, &str)]) -> String {
    with(PLAIN, files, |cx| told(cx.run, cx.namespaced_type_ref(written, cx.file_of("user.x"), None).unwrap()))
}

#[test]
fn a_bare_name_is_the_class_of_the_innermost_namespace_that_has_one() {
    let (home, away, top) = (in_space("Club", "league::home"), in_space("Club", "league"), classes(&[r#"{"name":"Club","line":1,"endLine":2}"#]));
    let files = [("user.x", ""), ("home.x", home.as_str()), ("away.x", &away), ("top.x", &top)];
    assert_eq!(seen("Club", &["league::home", "league"], &[], &files), "home.x Club");
    assert_eq!(seen("Club", &["league::cup", "league"], &[], &files), "away.x Club");
    assert_eq!([seen("Club", &["cup"], &[], &files), seen("::Club", &[], &[], &files)], ["top.x Club"; 2]);
    assert_eq!(seen("Kit", &["league"], &[], &files), "unsaid");
    assert_eq!(seen("Club", &[], &[], &[("user.x", ""), ("top.x", &top)]), "unsaid", "no declaration has a namespace");
}

#[test]
fn a_using_line_brings_the_names_of_a_namespace_or_one_class() {
    let (home, away) = (in_space("Club", "league::home"), in_space("Club", "league::away"));
    let files = [("user.x", ""), ("home.x", home.as_str()), ("away.x", &away)];
    for using in ["league::home", "league::home::Club"] {
        assert_eq!(seen("Club", &["cup"], &[using], &files), "home.x Club", "{using}");
    }
    assert_eq!(seen("Club", &["league"], &["home"], &files), "home.x Club", "read from the namespace around the code");
    assert_eq!(seen("Club", &["cup"], &["home"], &files), "nothing", "out of sight, so that both stay possible");
    assert_eq!(seen("Club", &[], &["league::home", "league::away"], &files), "nothing");
}

#[test]
fn of_several_the_one_that_the_code_includes_is_meant() {
    let (home, away) = (in_space("Club", "home"), in_space("Club", "away"));
    let of = |includes: &str| anywhere("Club", &[("user.x", includes), ("home.x", &home), ("away.x", &away), ("mid.x", &self::includes(&["away"]))]);
    assert_eq!([of(&includes(&["home"])), of(&includes(&["mid"]))], ["home.x Club", "away.x Club"]);
    assert_eq!([of(""), of(&includes(&["home", "mid"]))], ["nothing"; 2]);
    assert_eq!(anywhere("Club", &[("user.x", ""), ("home.x", &home)]), "home.x Club", "the only one");
    // A part that extends a class in place declares none.
    let part = classes(&[r#"{"name":"Club","line":1,"endLine":2,"namespace":"away","extension":true}"#]);
    assert_eq!(anywhere("Club", &[("user.x", ""), ("home.x", &home), ("away.x", &part)]), "home.x Club");
}

#[test]
fn a_qualifier_says_the_namespace() {
    let (home, away) = (in_space("Club", "league::home"), in_space("Club", "away"));
    let files = [("user.x", ""), ("home.x", home.as_str()), ("away.x", &away)];
    assert_eq!([anywhere("league::home::Club", &files), anywhere("::away::Club", &files)], ["home.x Club", "away.x Club"]);
    assert_eq!(seen("home::Club", &["league"], &[], &files), "home.x Club", "relative to the namespace around it");
    assert_eq!(anywhere("home::Club", &files), "nothing", "a foreign namespace is no bare name");
    assert_eq!(anywhere("home::Kit", &files), "unsaid", "no such class");
    // A nested class behind its owner is that of the longest front that is a namespace.
    let nested = in_space("Club::Kit", "league");
    assert_eq!(anywhere("league::Club::Kit", &[("user.x", ""), ("nested.x", &nested), ("kit.x", &in_space("Kit", "cup"))]), "nested.x Club::Kit");
}

#[test]
fn an_alias_of_a_namespace_is_that_namespace() {
    let (home, away) = (in_space("Club", "home"), in_space("Club", "away"));
    let alias = r#""typeAliases":[{"name":"lib","type":"home","line":1}]"#;
    let files = |user| [("user.x", user), ("home.x", home.as_str()), ("away.x", &away)];
    assert_eq!([anywhere("lib::Club", &files(alias)), anywhere("lib::Club", &files(""))], ["home.x Club", "nothing"]);
}

#[test]
fn what_an_inline_namespace_declares_is_the_outer_one_s_too() {
    let (club, away) = (in_space("Club", "league::v2::home"), in_space("Club", "away"));
    let opens = fields(&[r#""inlineNamespaces":["league::v2"]"#, &club]);
    let of = |home: &str, written: &str| anywhere(written, &[("user.x", ""), ("home.x", home), ("away.x", &away)]);
    assert_eq!([of(&opens, "league::home::Club"), of(&opens, "league::v2::home::Club")], ["home.x Club"; 2]);
    assert_eq!(of(&club, "league::home::Club"), "nothing", "it is not inline");
}

#[test]
fn a_file_with_two_classes_of_a_name_has_them_by_their_whole_path() {
    let both = classes(&[&row("home::Club", "home"), &row("away::Club", "away")]);
    let files = [("user.x", ""), ("both.x", both.as_str())];
    assert_eq!(anywhere("home::Club", &files), "both.x home::Club");
    assert_eq!([seen("Club", &["away"], &[], &files), seen("Club", &[], &["home"], &files)], ["both.x away::Club", "both.x home::Club"]);
    assert_eq!([seen("Club", &["cup"], &[], &files), anywhere("Club", &files)], ["unsaid"; 2], "no namespace of the code explains it");
    // From the namespaces around the code outward.
    let deep = classes(&[&row("league::home::Club", "league::home"), &row("league::away::Club", "league::away")]);
    let files = [("user.x", includes(&["both"])), ("both.x", both), ("deep.x", deep.clone()), ("deeper.x", deep)];
    let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
    assert_eq!(seen("home::Club", &["league"], &[], &files), "nothing", "two files declare it, and neither is included");
    assert_eq!(seen("home::Club", &["cup"], &[], &files), "both.x home::Club");
    // A nested class has the path of its owner, which is no namespace.
    assert_eq!(anywhere("Club::Kit", &[("user.x", ""), ("club.x", &in_space("Club::Kit", "league"))]), "unsaid");
}

const EVIDENCE: &str = r#""classNamesByEvidence":{"separator":"\\"},"has":{"importedFile":true}"#;

fn spaced(space: &str, more: &str) -> String {
    fields(&[&format!(r#""declaredNamespace":"{space}""#), &classes(&[&format!(r#"{{"name":"Club","line":1,"endLine":2{more}}}"#)])])
}

fn by_import(import: &str, name: &str, written: &str, files: &[(&str, &str)]) -> String {
    let user = format!(r#""imports":[{import}]"#);
    with(EVIDENCE, &[&[("user.x", user.as_str())], files].concat(), |cx| {
        match cx.type_file_by_imported_namespace(cx.name(name), cx.file_of("user.x"), cx.name(written)).unwrap() {
            Told::Is(file) => cx.run.path(file).to_string(),
            Told::Nothing => "nothing".to_string(),
            Told::Unsaid => "unsaid".to_string(),
        }
    })
}

#[test]
fn a_type_import_names_the_class_of_exactly_its_namespace() {
    let (home, away) = (spaced(r"League\\Home", ""), spaced(r"League\\Away", ""));
    let files = [("far/a.x", home.as_str()), ("far/b.x", &away)];
    let import = r#"{"source":"League\\Away\\Club","specifiers":["Club"],"isType":true}"#;
    assert_eq!(by_import(import, "Club", "Club", &files), "far/b.x");
    let renamed = r#"{"source":"League\\Home\\Club","specifiers":["Side"],"isType":true,"aliases":{"Side":"Club"}}"#;
    assert_eq!(by_import(renamed, "Club", "Side", &files), "far/a.x", "an alias is read through its own import");
    let rooted = renamed.replace(r#""League"#, r#""\\League"#);
    assert_eq!(by_import(&rooted, "Club", "Side", &files), "far/a.x");
    let vendor = import.replace("League", "Vendor");
    assert_eq!(by_import(&vendor, "Club", "Club", &files), "nothing", "a package's");
    // A file that states no namespace may hold it, and so may two of one namespace.
    assert_eq!(by_import(&vendor, "Club", "Club", &[("far/a.x", &home), ("far/c.x", &spaced("", ""))]), "unsaid");
    assert_eq!(by_import(import, "Club", "Club", &[("far/a.x", &away), ("far/b.x", &away)]), "unsaid");
    let own = spaced("", r#","namespace":"League\\Home""#);
    assert_eq!(by_import(&vendor, "Club", "Club", &[("far/a.x", &home), ("far/c.x", &own)]), "nothing", "its class states one");
}

#[test]
fn no_type_import_of_the_name_says_nothing() {
    let home = spaced(r"League\\Home", "");
    let files = [("far/a.x", home.as_str())];
    let import = r#"{"source":"League\\Home\\Club","specifiers":["Club"],"isType":true}"#;
    assert_eq!([by_import("", "Club", "Club", &files), by_import(import, "Kit", "Kit", &files)], ["unsaid"; 2]);
    assert_eq!(by_import(&import.replace("true", "false"), "Club", "Club", &files), "unsaid", "it imports a function");
    assert_eq!(by_import(import, r"League\\Club", r"League\\Club", &files), "unsaid", "a path is no name of an import");
    assert_eq!(by_import(import, "Club", "Club", &[]), "unsaid", "no class of the project");
    let part = classes(&[r#"{"name":"Club","line":1,"endLine":2,"extension":true}"#]);
    assert_eq!(by_import(import, "Club", "Club", &[("far/a.x", &part)]), "unsaid");
    with(PLAIN, &[("user.x", &format!(r#""imports":[{import}]"#)), ("far/a.x", &home)], |cx| {
        let asked = cx.type_file_by_imported_namespace(cx.name("Club"), cx.file_of("user.x"), cx.name("Club")).unwrap();
        assert_eq!(asked, Told::Unsaid, "the language finds no class by its namespace");
    });
}

#[test]
fn a_file_finds_a_type_in_the_packages_around_its_own() {
    const NESTED: &str = r#""nestedPackageLookup":true"#;
    let packaged = |package: &str| fields(&[&format!(r#""packageName":"{package}""#), &classes(&[r#"{"name":"Club","line":1,"endLine":2}"#])]);
    let find = |stated: &str, own: &str, files: &[(&str, &str)]| {
        let own = format!(r#""packageName":"{own}""#);
        with(stated, &[&[("user.x", own.as_str())], files].concat(), |cx| {
            let declaring: Vec<FileId> = files.iter().map(|(path, _)| cx.file_of(path)).collect();
            cx.nested_package_file(cx.file_of("user.x"), cx.name("Club"), &declaring).unwrap().map(|file| cx.run.path(file).to_string())
        })
    };
    let (league, home, cup) = (packaged("league"), packaged("league.home"), packaged("cup"));
    let files = [("a.x", league.as_str()), ("b.x", &home), ("c.x", &cup)];
    assert_eq!([find(NESTED, "league.home", &files).unwrap(), find(NESTED, "league.home.kit", &files).unwrap()], ["b.x"; 2]);
    assert_eq!(find(NESTED, "league.away", &files).unwrap(), "a.x");
    assert_eq!([find(NESTED, "garage", &files), find("", "league.home", &files), find(NESTED, "league.home", &files[1..2])], [None, None, None]);
}

/// A class goes by its name as it is written, and the names of the classes around a line are open there.
static LEXICAL: Hooks = Hooks {
    lexical_constants: &Lexical {
        path_of: Some(|class, _, run| run.texts.get(run.class_name(class)).to_string()),
        nesting: Some(|classes, line, run| {
            let open = classes.iter().rev().filter(|class| class.line <= line && line <= class.end_line);
            open.map(|class| run.texts.get(run.class_name(class)).to_string()).collect()
        }),
    },
    ..Hooks::NONE
};

fn lexical<T>(files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
    with_run(Given { language: "ruby", hooks: &LEXICAL, stated: r#""has":{"lexicalConstants":true}"#, files, ..Given::default() }, ask)
}

/// One class around another, each with a method.
fn opens(rows: &[(&str, u32, u32, &str)]) -> String {
    let rows: Vec<String> = rows
        .iter()
        .map(|(name, line, end, more)| {
            format!(r#"{{"name":"{name}","line":{line},"endLine":{end},"methods":[{{"name":"play","line":{line},"endLine":{line}}}]{more}}}"#)
        })
        .collect();
    classes(&rows.iter().map(String::as_str).collect::<Vec<_>>())
}

#[test]
fn a_constant_is_the_one_of_the_innermost_namespace_that_the_file_opens() {
    // The path of a class is the names of the classes around it.
    static NESTED: Hooks = Hooks {
        lexical_constants: &Lexical {
            path_of: Some(|class, classes, run| {
                let name = |class: &ClassInfo| run.texts.get(run.class_name(class));
                let around = classes.iter().filter(|other| other.line < class.line && class.end_line < other.end_line);
                around.chain([class]).map(name).collect::<Vec<_>>().join("::")
            }),
            nesting: Some(|classes, line, run| {
                let open: Vec<&str> =
                    classes.iter().filter(|class| class.line <= line && line <= class.end_line).map(|class| run.texts.get(run.class_name(class))).collect();
                (1..=open.len()).rev().map(|length| open[..length].join("::")).collect()
            }),
        },
        ..Hooks::NONE
    };
    let files = |user: &str, name: &str| {
        let kit = |around: &str| opens(&[(around, 1, 9, ""), ("Kit", 2, 3, "")]);
        let (cup, away) = (kit("Cup"), kit("Away"));
        let deep = opens(&[("Cup", 1, 9, ""), ("Home", 2, 8, ""), ("Kit", 3, 4, "")]);
        let top = opens(&[("Kit", 1, 2, "")]);
        let given = [("user.rb", user), ("top.rb", &top), ("cup.rb", &cup), ("away.rb", &away), ("deep.rb", &deep)];
        let stated = r#""has":{"lexicalConstants":true}"#;
        with_run(Given { language: "ruby", hooks: &NESTED, stated, files: &given, ..Given::default() }, |cx| {
            cx.lexical_name_files(cx.name(name), cx.file_of("user.rb")).unwrap().map(|files| paths(cx, &files).join(" "))
        })
    };
    assert_eq!(files("", "Kit").unwrap(), "top.rb", "no namespace is open");
    assert_eq!(files(&opens(&[("Garage", 1, 9, "")]), "Kit").unwrap(), "top.rb");
    assert_eq!(files(&opens(&[("Cup", 1, 9, "")]), "Kit").unwrap(), "cup.rb");
    assert_eq!(files(&opens(&[("Cup", 1, 9, ""), ("Home", 2, 8, "")]), "Kit").unwrap(), "deep.rb", "the innermost");
    assert_eq!(files(&opens(&[("Cup", 1, 9, ""), ("Away", 11, 19, "")]), "Kit").unwrap(), "cup.rb away.rb", "side by side both take part");
    assert_eq!(files(&opens(&[("Garage", 1, 9, r#","extends":"Away""#)]), "Kit").unwrap(), "away.rb", "what the class inherits");
    assert_eq!([files("", "Cup::Kit"), files("", "Garage")], [None, None], "a path, and no class");
}

#[test]
fn the_base_of_a_class_is_never_that_class() {
    let (home, away) = (opens(&[("Club", 1, 2, "")]), opens(&[("Club", 1, 2, ""), ("Scarf", 4, 5, "")]));
    let base = |written: &str, files: &[(&str, &str)], within: &str| {
        lexical(files, |cx| cx.lexical_base(written, cx.file_of("user.rb"), cx.name(within)).unwrap().map(|class| shown(cx.run, class)))
    };
    let user = opens(&[("Cup::Club", 1, 9, r#","extends":"Club""#)]);
    assert_eq!(base("Club", &[("user.rb", &user), ("home.rb", &home)], "Cup::Club").unwrap(), "home.rb Club");
    assert_eq!(base("Club", &[("user.rb", &user), ("home.rb", &home)], "Nobody"), None);
    assert_eq!(base("Badge", &[("user.rb", &user), ("home.rb", &home)], "Cup::Club"), None);
    // The file with the most of a class that several open equally near stands for it.
    let full = classes(&[r#"{"name":"Club","line":1,"endLine":9,"methods":[{"name":"play","line":2},{"name":"win","line":3}]}"#]);
    let several = [("user.rb", user.as_str()), ("b/one.rb", &home), ("c/two.rb", &full), ("d/three.rb", &away)];
    assert_eq!(base("Club", &several, "Cup::Club").unwrap(), "c/two.rb Club");
    with(PLAIN, &[("user.x", &user), ("home.x", &home)], |cx| {
        assert_eq!(cx.lexical_base("Club", cx.file_of("user.x"), cx.name("Cup::Club")).unwrap(), None, "no language of it");
    });
}
