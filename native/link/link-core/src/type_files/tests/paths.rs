//! The type of a path where paths bind types by the scopes around them (`crate::spare::Store`).

use super::*;
use crate::tests::fields;
use crate::type_files::paths::{written_head, written_name_of};

const PATHS: &str = r#""pathCallTypesNeedScope":{"separator":"::","selfTypes":["Self"],"parentModule":"super","ownModule":"self"},
    "directoryIndexStems":["mod"],"has":{"resolveImport":true,"importedFile":true,"seesRestrictedMember":true}"#;

fn class(name: &str) -> String {
    classes(&[&format!(r#"{{"name":"{name}","line":1,"endLine":2}}"#)])
}

/// A class that only the files under a directory see.
fn kept(name: &str, directory: &str) -> String {
    classes(&[&format!(r#"{{"name":"{name}","line":1,"endLine":2,"restrictedTo":"{directory}"}}"#)])
}

fn uses(rows: &[&str]) -> String {
    format!(r#""imports":[{}]"#, rows.join(","))
}

fn aliases(rows: &[&str]) -> String {
    format!(r#""typeAliases":[{}]"#, rows.join(","))
}

/// The file of the type `Store` that `user.x` writes so on a line.
fn type_at(written: &str, line: Option<u32>, files: &[(&str, &str)]) -> String {
    with(PATHS, files, |cx| match cx.path_type_ref(written, cx.name("Store"), cx.file_of("user.x"), line).unwrap() {
        Told::Is(file) => cx.run.path(file).to_string(),
        Told::Nothing => "nothing".to_string(),
        Told::Unsaid => "unsaid".to_string(),
    })
}

fn type_of(written: &str, files: &[(&str, &str)]) -> String {
    type_at(written, None, files)
}

#[test]
fn the_first_word_of_the_name_counts_with_the_path_before_it() {
    let of = |written, name| written_name_of(written, name, "::");
    assert_eq!(of("Result<spare::Store, Store>", "Store"), Some("spare::Store"));
    assert_eq!(of("Result<Store, spare::Store>", "Store"), Some("Store"));
    assert_eq!([of("spare::Stores", "Store"), of("Store::Kit", "Store"), of("", "Store"), of("&[]", "Store")], [None; 4]);
    assert_eq!(of("&crate::a_1::Store::", "Store"), Some("crate::a_1::Store"), "a path that ends in its separator");
    assert_eq!(of("élan::Store", "Store"), Some("lan::Store"), "a letter of another alphabet is no word");
}

#[test]
fn the_head_of_a_type_has_no_signs_and_no_arguments() {
    assert_eq!(["&* mut::Kit<Club>", " Kit ", "Kit", "", "<Kit>"].map(written_head), ["mut::Kit", "Kit", "Kit", "", ""]);
}

#[test]
fn a_path_leads_to_the_declaration_of_its_module() {
    let store = class("Store");
    let files = [("user.x", ""), ("spare.x", store.as_str()), ("cup.x", &store)];
    assert_eq!([type_of("crate::spare::Store", &files), type_of("&Vec<spare::Store>", &files)], ["spare.x"; 2]);
    assert_eq!([type_of("Store", &files), type_of("spare::Kit", &files), type_of("Self::Store", &files)], ["unsaid"; 3]);
    assert_eq!(type_of("::Store", &files), "unsaid");
    assert_eq!(type_of("lost::Store", &files), "unsaid", "every one of the name can be seen, so that the bare name decides");
    with(r#""has":{}"#, &files, |cx| {
        assert_eq!(cx.path_type_ref("spare::Store", cx.name("Store"), cx.file_of("user.x"), None).unwrap(), Told::Unsaid, "paths bind nothing");
    });
    // The path that leads out of a file is never the file's own type.
    assert_eq!(type_of("lost::Store", &[("user.x", &store), ("cup.x", &store)]), "nothing");
}

#[test]
fn a_path_through_an_import_leads_where_the_import_does() {
    let store = class("Store");
    let bound = uses(&[r#"{"source":"crate::parts","specifiers":["gear"]}"#]);
    assert_eq!(type_of("gear::Store", &[("user.x", &bound), ("parts/gear.x", &store), ("cup.x", &store)]), "parts/gear.x");
    let renamed = uses(&[r#"{"source":"crate::parts","specifiers":["g"],"aliases":{"g":"gear"}}"#]);
    let files = [("user.x", renamed.as_str()), ("parts/gear.x", &store), ("parts/gear/box.x", &store)];
    assert_eq!([type_of("g::Store", &files), type_of("g::box::Store", &files)], ["parts/gear.x", "parts/gear/box.x"]);
    // Two that the path reaches decide nothing: the module of the name and the one that is imported under it.
    assert_eq!(type_of("gear::Store", &[("user.x", &bound), ("parts/gear.x", &store), ("gear.x", &store)]), "unsaid");
}

#[test]
fn a_step_up_out_of_an_inline_module_stays_in_the_file() {
    let around = r#""inlineModules":[{"name":"tests","line":10,"endLine":20},{"name":"deep","line":12,"endLine":18}]"#;
    let user = fields(&[around, &class("Store")]);
    let files = [("user.x", user.as_str()), ("cup.x", &user)];
    assert_eq!([type_at("super::Store", Some(11), &files), type_at("super::super::Store", Some(13), &files)], ["user.x"; 2]);
    assert_eq!(type_at("super::Store", None, &files), "unsaid", "the line is not known");
    assert_eq!(type_at("super::Store", Some(13), &files), "unsaid", "the module between holds it");
    assert_eq!(type_at("super::super::super::Store", Some(13), &files), "nothing", "a path out of the file");
    assert_eq!(type_at("super::Store", Some(11), &[("user.x", around), ("cup.x", &user)]), "unsaid", "the file has none");
    assert_eq!(type_at("super::spare::Store", Some(11), &[("user.x", around), ("spare.x", &class("Store"))]), "spare.x");
}

#[test]
fn a_module_that_the_file_writes_out_holds_the_type_itself() {
    let inside = r#""inlineModules":[{"name":"parts","line":1,"endLine":5},{"name":"empty","line":6,"endLine":7}]"#;
    let store = class("Store");
    let user = fields(&[inside, &store]);
    let files = [("user.x", user.as_str()), ("parts.x", &store), ("empty.x", &store)];
    assert_eq!([type_of("parts::Store", &files), type_of("self::parts::Store", &files)], ["user.x"; 2]);
    assert_eq!(type_of("empty::Store", &files), "unsaid", "no other file answers for it");
    assert_eq!(type_of("self::Store", &files), "unsaid", "its own module is no path");
}

#[test]
fn a_path_that_leads_nowhere_ends_in_the_module_it_names_where_some_are_hidden() {
    let (store, hidden) = (class("Store"), kept("Store", "gear"));
    let of = |written: &str, imports: &[&str], open: &[&str]| {
        let user = uses(imports);
        let mut files = vec![("user.x", user.as_str()), ("gear/lost.x", hidden.as_str())];
        files.extend(open.iter().map(|path| (*path, store.as_str())));
        type_of(written, &files)
    };
    assert_eq!(of("deep::spare::Store", &[], &["far/spare.x", "far/cup.x"]), "far/spare.x", "the file is called so");
    assert_eq!(of("deep::spare::Store", &[], &["far/spare/mod.x", "far/cup.x"]), "far/spare/mod.x");
    assert_eq!(of("deep::spare::Store", &[], &["spare/one.x", "far/cup.x"]), "spare/one.x", "a directory above it is");
    assert_eq!(of("deep::spare::Store", &[], &["spare/one.x", "spare/two.x"]), "unsaid", "two are");
    assert_eq!(of("deep::spare::Store", &[], &["far/cup.x"]), "unsaid", "nobody is");
    let renamed = r#"{"source":"deep","specifiers":["s"],"aliases":{"s":"spare"}}"#;
    assert_eq!(of("s::Store", &[renamed], &["far/spare.x", "far/cup.x"]), "far/spare.x", "the import says what the head means");
    // A library's type is none of the project but for a part that extends it.
    assert_eq!(of("std::Store", &[], &["far/cup.x"]), "nothing");
    let part = classes(&[r#"{"name":"Store","line":1,"endLine":2,"extension":true}"#]);
    let extended = [("user.x", ""), ("gear/lost.x", hidden.as_str()), ("far/part.x", &part), ("far/cup.x", &store)];
    assert_eq!(type_of("std::Store", &extended), "nothing", "a part is no declaration beside another one");
}

#[test]
fn a_module_that_hands_on_a_library_s_type_leads_to_none_of_the_project() {
    let hidden = kept("Store", "gear");
    let of = |spare: &str| type_of("spare::Store", &[("user.x", ""), ("gear/lost.x", &hidden), ("spare.x", spare), ("spare/cup.x", &class("Store"))]);
    assert_eq!(of(&uses(&[r#"{"source":"std","specifiers":["Store"]}"#])), "nothing");
    assert_eq!(of(&uses(&[r#"{"source":"std","specifiers":["Store"],"aliases":{"Store":"Shop"}}"#])), "nothing");
    let both = [r#"{"source":"std","specifiers":["Store"]}"#, r#"{"source":"lost","specifiers":["Store"]}"#];
    assert_eq!([of(&uses(&both)), of("")], ["spare/cup.x"; 2]);
}

/// The files that `barrel.x` passes the type `Club` on from.
fn passed(barrel: &str, written: &str, others: &[(&str, &str)]) -> Vec<String> {
    with(PATHS, &[&[("barrel.x", barrel)], others].concat(), |cx| {
        let files = cx.passed_on(cx.file_of("barrel.x"), cx.name("Club"), cx.name(written), "::").unwrap();
        paths(cx, &files).iter().map(|path| path.to_string()).collect()
    })
}

#[test]
fn a_module_passes_on_what_it_imports_and_exports() {
    let club = class("Club");
    let clubs = [("club.x", club.as_str()), ("cup.x", &club)];
    assert_eq!(passed("", "Club", &clubs), ["barrel.x"], "itself alone");
    for import in [r#""specifiers":["Club"]"#, r#""specifiers":["*"]"#, r#""isNamespace":true"#] {
        assert_eq!(passed(&uses(&[&format!(r#"{{"source":"club",{import}}}"#)]), "Club", &clubs), ["barrel.x", "club.x"], "{import}");
    }
    assert_eq!(passed(&uses(&[r#"{"source":"club","specifiers":["Kit"]}"#]), "Club", &clubs), ["barrel.x"]);
    let export = r#""exports":[{"name":"Club","kind":"re-export","source":"./club"}]"#;
    assert_eq!(passed(export, "Club", &clubs), ["barrel.x", "club.x"]);
}

#[test]
fn a_type_passes_through_three_modules_and_never_round() {
    let next = |source: &str| uses(&[&format!(r#"{{"source":"{source}","specifiers":["Club"]}}"#)]);
    let [one, two, three, four] = ["b", "c", "d", "e"].map(next);
    let chain = [("a.x", one.as_str()), ("b.x", &two), ("c.x", &three), ("d.x", &four), ("e.x", "")];
    assert_eq!(passed(&next("a"), "Club", &chain), ["barrel.x", "a.x", "b.x", "c.x"]);
    assert_eq!(passed(&next("a"), "Club", &[("a.x", &next("barrel"))]), ["barrel.x", "a.x"]);
    // A module that a longer way reached first is walked again from the shorter one, which leads further.
    let both = uses(&[r#"{"source":"a","specifiers":["Club"]}"#, r#"{"source":"c","specifiers":["Club"]}"#]);
    assert_eq!(passed(&both, "Club", &chain), ["barrel.x", "a.x", "b.x", "c.x", "d.x", "e.x"]);
}

#[test]
fn an_alias_of_a_type_passes_on_its_target() {
    let club = class("Club");
    let clubs = [("squad.x", club.as_str()), ("deep/squad.x", &club)];
    let alias = |name: &str, target: &str| aliases(&[&format!(r#"{{"name":"{name}","type":"{target}","line":1}}"#)]);
    assert_eq!(passed(&alias("Club", "squad::Club<Kit>"), "Club", &clubs), ["barrel.x", "squad.x"]);
    assert_eq!(passed(&alias("Side", " squad::Club "), "Side", &clubs), ["barrel.x", "squad.x"], "the path calls it so");
    assert_eq!(passed(&alias("Side", "squad::Club"), "Club", &clubs), ["barrel.x"]);
    assert_eq!([passed(&alias("Club", "Squad"), "Club", &clubs), passed(&alias("Club", "::Squad"), "Club", &clubs)], [["barrel.x"]; 2], "no path");
    // The target has another name, which a further module gives back.
    let back = alias("Squad", "deep::squad::Club");
    let renamed = [("side.x", back.as_str()), ("deep/squad.x", &club)];
    assert_eq!(passed(&alias("Club", "side::Squad"), "Club", &renamed), ["barrel.x", "deep/squad.x"]);
    // The path starts at a module that the file imports.
    let through = |import: &str, target: &str| fields(&[&uses(&[import]), &alias("Club", target)]);
    let module = r#"{"source":"deep","specifiers":["squad"]}"#;
    let deep = [("deep/squad.x", club.as_str()), ("deep/squad/kit.x", &club)];
    assert_eq!(passed(&through(module, "squad::Club"), "Club", &deep), ["barrel.x", "deep/squad.x"]);
    let further = r#"{"source":"deep::squad","specifiers":["squad"]}"#;
    assert_eq!(passed(&through(further, "squad::kit::Club"), "Club", &deep), ["barrel.x", "deep/squad/kit.x"]);
}

#[test]
fn a_type_is_in_scope_where_it_is_declared_imported_or_written_with_its_module() {
    let club = class("Club");
    let sees = |receiver: &str, user: &str, barrel: &str| {
        with(PATHS, &[("user.x", user), ("barrel.x", barrel), ("club.x", &club)], |cx| {
            cx.path_in_scope(cx.file_of("user.x"), receiver, at(cx, "club.x", "Club")).unwrap()
        })
    };
    let from = |source: &str| uses(&[&format!(r#"{{"source":"{source}","specifiers":["Club"]}}"#)]);
    assert!(!sees("Club", "", ""));
    assert!(sees("Club", &club, "") && sees("Club", &from("club"), "") && sees("Club", &from("barrel"), &from("club")));
    assert!(sees(" crate::club::Club ", "", "") && sees("barrel::Club", "", &from("club")) && !sees("barrel::Club", "", ""));
    with(PATHS, &[("club.x", &club)], |cx| assert!(cx.path_in_scope(cx.file_of("club.x"), "Club", at(cx, "club.x", "Club")).unwrap()));
}

/// Whether the one `Club` that `user.x` sees can be what the bare name means there. It lies in `far/<module>.x`.
fn survives(module: &str, user: &str, others: &[(&str, &str)]) -> bool {
    let (path, club, hidden) = (format!("far/{module}.x"), class("Club"), kept("Club", "gear"));
    with(PATHS, &[&[("user.x", user), (&path, club.as_str()), ("gear/lost.x", &hidden)], others].concat(), |cx| {
        cx.survivor_in_scope(cx.file_of("user.x"), at(cx, &path, "Club")).unwrap()
    })
}

#[test]
fn the_last_namesake_is_meant_unless_an_import_says_another() {
    let import = |source: &str| uses(&[&format!(r#"{{"source":"{source}","specifiers":["Club"]}}"#)]);
    assert!(survives("squad", "", &[]), "the file says nothing");
    assert!(survives("squad", &import("lost::squad"), &[]) && survives("squad", &import("lost::cup"), &[]));
    assert!(!survives("squad", &import("std"), &[]), "a library's");
    let renamed = uses(&[r#"{"source":"std","specifiers":["Side"],"aliases":{"Side":"Club"}}"#]);
    assert!(!survives("squad", &renamed, &[]));
    // The module that the import ends in is that of another one, which the file can see.
    let (open, hidden) = (class("Club"), kept("Club", "gear"));
    assert!(!survives("squad", &import("lost::cup"), &[("away/cup.x", &open)]));
    assert!(survives("squad", &import("lost::cup"), &[("away/cup.x", &hidden)]));
    // The import leads to the class by another module.
    let barrel = import("far::squad");
    assert!(survives("squad", &import("cup"), &[("cup.x", &barrel), ("away/cup.x", &open)]));
}

#[test]
fn an_alias_of_its_own_says_what_the_name_means() {
    let alias = |target: &str| aliases(&[&format!(r#"{{"name":"Club","type":"{target}","line":1}}"#)]);
    let open = class("Club");
    assert!(!survives("squad", &alias("Side"), &[]), "something else");
    assert!(survives("squad", &alias("&crate::far::squad::Club<Kit>"), &[]), "the same type by its path");
    assert!(!survives("squad", &alias("cup::Club"), &[("cup.x", &open)]), "the type of another file");
    assert!(survives("squad", &alias("nowhere::cup::Club"), &[]), "a path that says nothing");
    assert!(!survives("squad", &alias("std::Club"), &[]), "a library's");
}

#[test]
fn nothing_is_asked_where_nothing_is_hidden_or_the_type_is_the_file_s_own() {
    let club = class("Club");
    let user = fields(&[&aliases(&[r#"{"name":"Club","type":"Side","line":1}"#]), &club]);
    with(PATHS, &[("user.x", &user), ("club.x", &club)], |cx| {
        let user = cx.file_of("user.x");
        assert!(cx.survivor_in_scope(user, at(cx, "club.x", "Club")).unwrap() && cx.survivor_in_scope(user, at(cx, "user.x", "Club")).unwrap());
    });
}
