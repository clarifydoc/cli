//! The rules that find the file of a type, in the order in which they are asked.

use super::*;
use crate::tests::fields;

fn club(more: &str) -> String {
    classes(&[&format!(r#"{{"name":"Club","line":1,"endLine":9{more}}}"#)])
}

/// The file of `Club` where `user.x` holds this.
fn found(stated: &str, user: &str, others: &[(&str, &str)]) -> Option<String> {
    found_as("Club", "Club", stated, user, others)
}

fn found_as(name: &str, written: &str, stated: &str, user: &str, others: &[(&str, &str)]) -> Option<String> {
    with(stated, &[&[("user.x", user)], others].concat(), |cx| written_for(cx, name, written, "user.x").map(str::to_string))
}

fn is_at(found: Option<String>, path: &str) {
    assert_eq!(found.as_deref(), Some(path));
}

#[test]
fn a_type_with_members_goes_before_its_forward_declaration() {
    const HEADERS: &str = r#""importsShareScope":true,"declarationExtensions":[".x"],"has":{"importedFile":true}"#;
    let (bare, body) = (club(""), club(r#","properties":[{"name":"size"}]"#));
    let others = [("a.x", bare.as_str()), ("deep/b.x", &body), ("deep/c.x", &bare)];
    is_at(found(HEADERS, &importing(&["a"]), &others), "a.x");
    let through = fields(&[&bare, &importing(&["deep/b"])]);
    let others = [("a.x", through.as_str()), ("deep/b.x", &body), ("deep/c.x", &bare)];
    is_at(found(HEADERS, &importing(&["a"]), &others), "deep/b.x");
    is_at(found(BY_PATH, &importing(&["a"]), &others), "a.x");
    // None was found, for two headers declare it.
    is_at(found(HEADERS, &importing(&["a", "deep/c"]), &others), "deep/b.x");
    // The one with members is found first, and two such decide nothing.
    is_at(found(HEADERS, &importing(&["deep/b"]), &others), "deep/b.x");
    let twice = [("a.x", bare.as_str()), ("b.x", &body), ("c.x", &body)];
    is_at(found(HEADERS, &fields(&[&bare, &importing(&["a", "b", "c"])]), &twice), "user.x");
}

#[test]
fn a_type_behind_its_owner_is_the_one_that_the_owner_nests() {
    const OWNERS: &str = r#""ownerPathTypes":true,"has":{}"#;
    let owner = classes(&[r#"{"name":"Garage","line":1,"endLine":9}"#, r#"{"name":"Club","line":2,"endLine":3}"#]);
    let others = [("garage.x", owner.as_str()), ("club.x", &club(""))];
    let of = |name: &str, stated: &str| found_as(name, name, stated, "", &others);
    is_at(of("Garage.Club", OWNERS), "garage.x");
    assert_eq!([of("Vendor.Club", OWNERS), of("Garage.Club", BY_PATH)], [None, None]);
    // Where namespaces may stand before the owners, a type of no owner goes by its last name.
    let spaces = [OWNERS, r#","ownerPathNamespaces":true"#].concat();
    is_at(found_as("Vendor.Lib.Club", "Vendor.Lib.Club", &spaces, "", &others[1..]), "club.x");
    is_at(of("Garage.Club", &spaces), "garage.x");
}

#[test]
fn the_last_name_of_a_path_stands_for_a_type_that_no_owner_bears_out() {
    let leaf = |name: &str, stated: &str| {
        let owner = classes(&[r#"{"name":"Garage","line":1,"endLine":9}"#, r#"{"name":"Club","line":2,"endLine":3}"#]);
        with(stated, &[("user.x", ""), ("garage.x", &owner)], |cx| {
            cx.run.texts.get(cx.unowned_path_leaf(cx.name(name), cx.file_of("user.x"), None).unwrap()).to_string()
        })
    };
    const SPACES: &str = r#""ownerPathTypes":true,"ownerPathNamespaces":true,"has":{}"#;
    assert_eq!([leaf("Vendor.Lib.Widget", SPACES), leaf("Garage.Club", SPACES), leaf("Widget", SPACES)], ["Widget", "Garage.Club", "Widget"]);
    assert_eq!(leaf("Vendor.Lib.Widget", BY_PATH), "Vendor.Lib.Widget");
}

#[test]
fn an_import_of_a_namespace_has_the_first_word() {
    const EVIDENCE: &str = r#""classNamesByEvidence":{"separator":"\\"},"has":{}"#;
    let spaced = |space: &str| fields(&[&format!(r#""declaredNamespace":"League\\{space}""#), &club("")]);
    let import = |space: &str| imports(&[&format!(r#"{{"source":"League\\{space}\\Club","specifiers":["Club"],"isType":true}}"#)]);
    let (home, away) = (spaced("Home"), spaced("Away"));
    let others = [("a.x", home.as_str()), ("far/b.x", &away)];
    is_at(found(EVIDENCE, &import("Away"), &others), "far/b.x");
    assert_eq!(found(EVIDENCE, &fields(&[&import("Cup"), &spaced("Cup")]), &others[..1]), Some("user.x".to_string()));
    assert_eq!(found(EVIDENCE, &import("Cup"), &others), None);
}

#[test]
fn imports_that_are_confined_to_their_unit_name_no_class_outside_it() {
    const CONFINED: &str = r#""has":{"importConfinement":true,"resolveImport":true,"importedFile":true}"#;
    let declared = club("");
    let of = |stated: &str, source: &str, path: &str| {
        let user = imports(&[&format!(r#"{{"source":"{source}","specifiers":["Club"]}}"#)]);
        found(stated, &user, &[(path, &declared)])
    };
    assert_eq!(of(CONFINED, "kits/home", "far/club.x"), None);
    is_at(of(BY_PATH, "kits/home", "far/club.x"), "far/club.x");
    is_at(of(CONFINED, "kits/home", "kits/home.x"), "kits/home.x");
    is_at(of(CONFINED, "home", "far/club.x"), "far/club.x");
    is_at(found(CONFINED, "", &[("far/club.x", &declared)]), "far/club.x");
    let renamed = imports(&[r#"{"source":"kits/home","specifiers":["Side"],"aliases":{"Side":"Club"}}"#]);
    assert_eq!(found_as("Club", "Side", CONFINED, &renamed, &[("far/club.x", &declared)]), None);
    // One of two imports that may lead out of it is enough.
    let two = imports(&[r#"{"source":"kits/home","specifiers":["Club"]}"#, r#"{"source":"home","specifiers":["Club"]}"#]);
    is_at(found(CONFINED, &two, &[("far/club.x", &declared)]), "far/club.x");
}

#[test]
fn an_imported_class_of_a_library_is_none_of_the_project() {
    const BINDS: &str = r#""importsBindNames":{},"has":{"importedFile":true}"#;
    let import = |source: &str| imports(&[&format!(r#"{{"source":"{source}","specifiers":["Club"]}}"#)]);
    let others = [("far/club.x", club("")), ("home.x", club(""))];
    let others: Vec<(&str, &str)> = others.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
    assert_eq!(found(BINDS, &import("std"), &others), None);
    is_at(found(BINDS, &import("home"), &others), "home.x");
}

#[test]
fn an_import_that_names_the_type_leads_to_its_file() {
    let declared = club("");
    let others = [("home.x", declared.as_str()), ("away.x", &declared), ("empty.x", ""), ("deep/Club.x", &declared)];
    let of = |rows: &[&str]| found(BY_PATH, &imports(rows), &others);
    is_at(of(&[r#"{"source":"away","specifiers":["Club"]}"#]), "away.x");
    is_at(of(&[r#"{"source":"deep/Club","specifiers":["kit"]}"#]), "deep/Club.x");
    is_at(of(&[r#"{"source":"empty","specifiers":["Club"]}"#, r#"{"source":"away","specifiers":["Club"]}"#]), "away.x");
    is_at(of(&[r#"{"source":"lost","specifiers":["Club"]}"#, r#"{"source":"home","specifiers":["Club"]}"#]), "home.x");
    // The one that binds the name comes before one whose path ends in it, and an alias before the name it stands for.
    is_at(of(&[r#"{"source":"deep/Club","specifiers":["kit"]}"#, r#"{"source":"away","specifiers":["Club"]}"#]), "away.x");
    let two = [r#"{"source":"home","specifiers":["Club"]}"#, r#"{"source":"away","specifiers":["Side"],"aliases":{"Side":"Club"}}"#];
    is_at(found_as("Club", "Side", BY_PATH, &imports(&two), &others), "away.x");
    is_at(found_as("Club", "Club", BY_PATH, &imports(&two), &others), "home.x");
    let swapped = [r#"{"source":"home","specifiers":["Club"],"aliases":{"Side":"Club"}}"#, r#"{"source":"away","specifiers":["Club"]}"#];
    is_at(found(BY_PATH, &imports(&swapped), &others), "away.x");
}

#[test]
fn an_import_of_a_type_that_is_kept_from_the_file_leads_to_none() {
    const KEPT: &str = r#""has":{"importedFile":true,"seesRestrictedMember":true}"#;
    let (kept, open) = (club(r#","restrictedTo":"gear""#), club(""));
    let user = imports(&[r#"{"source":"home","specifiers":["Club"]}"#]);
    is_at(found(KEPT, &user, &[("home.x", &kept), ("far/club.x", &open)]), "far/club.x");
    is_at(found(BY_PATH, &user, &[("home.x", &kept), ("far/club.x", &open)]), "home.x");
}

#[test]
fn an_import_that_spells_another_path_names_a_namesake() {
    const PACKAGES: &str = r#""importsDeclaredPackages":true,"has":{"importedFile":true}"#;
    let packaged = |package: &str, rows: &[&str]| fields(&[&format!(r#""packageName":"{package}""#), &classes(rows)]);
    let own = r#"{"name":"Club","line":2,"endLine":3}"#;
    let (top, nested) = (packaged("league", &[own]), packaged("league", &[r#"{"name":"Outer","line":1,"endLine":9}"#, own]));
    let user = fields(&[r#""packageName":"cup""#, &imports(&[r#"{"source":"league.Outer.Club","specifiers":["Club"]}"#])]);
    // The import reaches the file by its name, and that declares `league.Club`.
    let others = [("league.Outer.Club.x", top.as_str()), ("nest.x", &nested)];
    is_at(found(PACKAGES, &user, &others), "nest.x");
    is_at(found(BY_PATH, &user, &others), "league.Outer.Club.x");
}

#[test]
fn a_glob_brings_what_its_module_hands_on() {
    const GLOBS: &str = r#""has":{"resolveImport":true}"#;
    let declared = club("");
    let others = [("home/Club.x", declared.as_str()), ("away/Club.x", &declared), ("home.x", ""), ("empty.x", "")];
    let glob = |source: &str| format!(r#"{{"source":"{source}","glob":true}}"#);
    let of = |stated: &str, sources: &[&str], more: &str| {
        let globs: Vec<String> = sources.iter().map(|source| glob(source)).collect();
        let user = fields(&[&imports(&globs.iter().map(String::as_str).collect::<Vec<_>>()), more]);
        found(stated, &user, &others)
    };
    is_at(of(GLOBS, &["home"], r#""exports":[]"#), "home/Club.x");
    is_at(of(GLOBS, &["empty", "home", "home"], r#""exports":[]"#), "home/Club.x");
    assert_eq!(of(GLOBS, &["home", "away"], r#""exports":[]"#), None);
    assert_eq!(of(r#""has":{}"#, &["home"], r#""exports":[]"#), None, "no rule of the language follows it");
    is_at(of(GLOBS, &["home"], &declared), "user.x");
}

#[test]
fn the_class_of_the_file_itself_is_meant() {
    let declared = club("");
    let others = [("away.x", declared.as_str())];
    is_at(found(BY_PATH, &declared, &others), "user.x");
    assert_eq!(found(BY_PATH, r#""localTypes":["Club"]"#, &others), None, "a function of the file holds it");
    // Not where a type spans files, unless it is private to the file.
    const SPANS: &str = r#""typesSpanFiles":true,"has":{}"#;
    let (small, full) = (club(""), club(r#","methods":[{"name":"play","line":2},{"name":"win","line":3}]"#));
    is_at(found(SPANS, &small, &[("full.x", &full)]), "full.x");
    is_at(found(SPANS, &club(r#","markers":["private"]"#), &[("full.x", &full)]), "user.x");
}

#[test]
fn a_nested_class_is_not_what_an_import_of_its_name_binds() {
    const NESTS: &str = r#""nestedClassesAreMembers":{},"has":{"importedFile":true}"#;
    let nested = classes(&[r#"{"name":"Garage","line":1,"endLine":9}"#, r#"{"name":"Club","line":2,"endLine":3}"#]);
    let bound = fields(&[&imports(&[r#"{"source":"lost","specifiers":["Club"]}"#]), &nested]);
    assert_eq!(found(NESTS, &bound, &[]), None);
    is_at(found(NESTS, &nested, &[]), "user.x");
}

#[test]
fn a_type_of_the_own_folder_is_the_one_with_the_most_parts() {
    const FOLDERS: &str = r#""typesSpanFiles":true,"importsNameDirectories":true,"directoryScope":true,"has":{}"#;
    let (part, full) = (club(""), club(r#","methods":[{"name":"play","line":2},{"name":"win","line":3}]"#));
    let files = |user: &str, stated: &str| {
        let rows = [("home/user.x", user), ("home/full.x", full.as_str()), ("away/a.x", &full), ("away/b.x", &full)];
        with(stated, &rows, |cx| file_for(cx, "Club", "home/user.x").map(str::to_string))
    };
    is_at(files(&part, FOLDERS), "home/full.x");
    let beside = [FOLDERS, r#","typePartsInDirectory":true"#].concat();
    is_at(files("", &beside), "home/full.x");
    // A part that only adds to a type of another folder is not it.
    let added = club(r#","extension":true"#);
    let rows = [("home/user.x", added.as_str()), ("away/a.x", &full)];
    with(&beside, &rows, |cx| assert_eq!(file_for(cx, "Club", "home/user.x"), Some("away/a.x")));
}

#[test]
fn an_own_declaration_wins_over_parts_elsewhere() {
    let (part, full) = (club(""), club(r#","methods":[{"name":"play","line":2},{"name":"win","line":3}]"#));
    let of = |more: &str, user: &str| found(&[r#""typesSpanFiles":true,"has":{}"#, more].concat(), user, &[("full.x", &full)]);
    is_at(of("", &part), "full.x");
    is_at(of(r#","importsShareScope":true"#, &part), "user.x");
    is_at(of(r#","memberBlocks":{"self":"self","selfType":"Self"}"#, &part), "user.x");
    is_at(of(r#","importsShareScope":true"#, &club(r#","extension":true"#)), "full.x");
}

#[test]
fn of_several_namespaces_the_one_that_the_file_can_see_is_meant() {
    let (home, away) = (club(r#","namespace":"home""#), club(r#","namespace":"away""#));
    let others = [("home.x", home.as_str()), ("away.x", &away)];
    assert_eq!(found(BY_PATH, "", &others), None);
    is_at(found_as("away::Club", "away::Club", BY_PATH, "", &others), "away.x");
    is_at(found(BY_PATH, "", &others[..1]), "home.x");
}

#[test]
fn the_one_import_that_declares_the_type_leads_to_it() {
    let declared = club("");
    let others = [("home.x", declared.as_str()), ("away.x", &declared), ("empty.x", ""), ("far/deep.x", &declared)];
    let exports = r#""exports":[]"#;
    let of = |sources: &[&str]| found(BY_PATH, &fields(&[&importing(sources), exports]), &others);
    is_at(of(&["empty", "far/deep"]), "far/deep.x");
    assert_eq!(of(&["home", "far/deep"]), None);
    // A part of it is no declaration.
    let part = club(r#","extension":true"#);
    is_at(found(BY_PATH, &importing(&["home", "far/deep"]), &[("home.x", &part), ("far/deep.x", &declared)]), "far/deep.x");
}

#[test]
fn an_import_that_brings_only_the_members_of_the_type_gives_its_name_up() {
    const PACKAGES: &str = r#""importsDeclaredPackages":true,"has":{"importedFile":true}"#;
    let packaged = |package: &str| fields(&[&format!(r#""packageName":"{package}""#), &club("")]);
    let (home, away) = (packaged("home"), packaged("away"));
    let others = [("home.Club.x", home.as_str()), ("away.Club.x", &away)];
    let of = |rows: &[&str]| found(PACKAGES, &fields(&[r#""packageName":"cup""#, &imports(rows)]), &others);
    let members = r#"{"source":"home.Club","glob":true}"#;
    is_at(of(&[members]), "home.Club.x");
    is_at(of(&[members, r#"{"source":"away.Club","specifiers":["Club"]}"#]), "away.Club.x");
    is_at(of(&[members, r#"{"source":"away.Club"}"#]), "away.Club.x");
}

#[test]
fn an_include_reaches_through_headers() {
    let declared = club("");
    let mid = importing(&["deep/home"]);
    let others = [("squad.x", mid.as_str()), ("deep/home.x", &declared), ("away.x", &declared)];
    const SHARES: &str = r#""importsShareScope":true,"has":{"importedFile":true}"#;
    is_at(found(SHARES, &importing(&["squad"]), &others), "deep/home.x");
    is_at(found(BY_PATH, &importing(&["squad"]), &others), "away.x");
}

/// A file of a package and a sub-project.
fn placed(package: &str, project: &str, more: &str) -> String {
    fields(&[&format!(r#""packageName":"{package}","projectId":"{project}""#), more])
}

#[test]
fn a_bare_name_is_the_class_of_the_own_package() {
    let declared = club("");
    let of = |stated: &str, user: &str, rows: &[(&str, &str, &str)]| {
        let rows: Vec<(&str, String)> = rows.iter().map(|(path, package, project)| (*path, placed(package, project, &declared))).collect();
        found(stated, user, &rows.iter().map(|(path, holds)| (*path, holds.as_str())).collect::<Vec<_>>())
    };
    let user = placed("league", "app", "");
    let rows = [("near.x", "cup", "app"), ("far/deep/club.x", "league", "app"), ("far/other.x", "league", "site")];
    for stated in [r#""packageScope":true,"has":{}"#, r#""importsDeclaredPackages":true,"has":{}"#] {
        is_at(of(stated, &user, &rows), "far/deep/club.x");
    }
    is_at(of(r#""has":{}"#, &user, &rows), "near.x");
    // A test's class is that of the tests of the package.
    let rows = [("near.x", "cup", "app"), ("tests/club.x", "league", "app")];
    is_at(of(r#""packageScope":true,"has":{}"#, &user, &rows), "near.x");
    is_at(of(r#""importsDeclaredPackages":true,"has":{}"#, &user, &rows), "tests/club.x");
}

#[test]
fn a_nested_class_of_the_own_package_is_named_through_its_owner() {
    const PACKAGES: &str = r#""importsDeclaredPackages":true,"has":{}"#;
    let nested = classes(&[r#"{"name":"Garage","line":1,"endLine":9}"#, r#"{"name":"Club","line":2,"endLine":3}"#]);
    let (garage, cup) = (placed("league", "app", &nested), placed("cup", "app", &club("")));
    let others = [("garage.x", garage.as_str()), ("far/cup.x", &cup)];
    let import = imports(&[r#"{"source":"cup","glob":true}"#]);
    is_at(found(PACKAGES, &placed("league", "app", &import), &others), "far/cup.x");
    let heir = fields(&[&import, &classes(&[r#"{"name":"Heir","line":1,"endLine":9,"extends":"Garage"}"#])]);
    is_at(found(PACKAGES, &placed("league", "app", &heir), &others), "garage.x");
    is_at(found(PACKAGES, &placed("league", "app", ""), &others[..1]), "garage.x");
}

#[test]
fn a_type_of_the_packages_around_goes_before_a_nearer_one() {
    const NESTED: &str = r#""nestedPackageLookup":true,"has":{}"#;
    let (near, around) = (placed("cup", "app", &club("")), placed("league", "app", &club("")));
    let others = [("near.x", near.as_str()), ("far/around.x", &around)];
    let user = placed("league.home", "app", "");
    is_at(found(NESTED, &user, &others), "far/around.x");
    is_at(found(r#""has":{}"#, &user, &others), "near.x");
}

#[test]
fn the_closest_of_the_own_sub_project_is_meant() {
    let of_project = |project: &str| fields(&[&format!(r#""projectId":"{project}""#), &club("")]);
    let (app, site) = (of_project("app"), of_project("site"));
    let user = r#""projectId":"app""#;
    let files = [("home/user.x", user), ("home/near.x", site.as_str()), ("home/kit/a.x", &app), ("away/b.x", &app)];
    with(BY_PATH, &files, |cx| assert_eq!(file_for(cx, "Club", "home/user.x"), Some("home/kit/a.x")));
    // Where none can be reached by a name that no import binds, it is none.
    const BINDS: &str = r#""importsBindNames":{},"has":{}"#;
    let module = |more: &str| fields(&[r#""exports":[{"name":"play","kind":"function","line":1}]"#, more]);
    let (user, away) = (module(user), module(&app));
    assert_eq!(found(BINDS, &user, &[("away.x", &away)]), None);
    is_at(found(BINDS, &user, &[("away.x", &app)]), "away.x");
}

#[test]
fn a_type_of_another_sub_project_is_meant_where_it_is_the_only_one() {
    let of_project = |project: &str| fields(&[&format!(r#""projectId":"{project}""#), &club("")]);
    let (site, shop) = (of_project("site"), of_project("shop"));
    let user = |more: &str| fields(&[r#""projectId":"app""#, more]);
    is_at(found(BY_PATH, &user(""), &[("site/a.x", &site)]), "site/a.x");
    assert_eq!(found(BY_PATH, &user(""), &[("site/a.x", &site), ("shop/b.x", &shop)]), None);
    // One type that is split across the files of a folder is one.
    let beside = [("site/a.x", site.as_str()), ("site/b.x", &shop)];
    is_at(found(r#""typesSpanFiles":true,"has":{}"#, &user(""), &beside), "site/a.x");
    assert_eq!(found(BY_PATH, &user(""), &beside), None);
    // An import of the namespace that is the folder of one of them.
    let import = user(&importing(&["League.Clubs"]));
    is_at(found(BY_PATH, &import, &[("League/Clubs/a.x", &site), ("shop/b.x", &shop)]), "League/Clubs/a.x");
}

#[test]
fn a_class_of_a_package_that_the_file_does_not_import_is_not_meant() {
    const PACKAGES: &str = r#""importsDeclaredPackages":true,"has":{}"#;
    let (cup, league) = (placed("cup", "app", &club("")), placed("league", "app", &club("")));
    let user = |rows: &[&str]| placed("home", "app", &imports(rows));
    assert_eq!(found(PACKAGES, &user(&[]), &[("near.x", &cup), ("far/a.x", &league)]), None);
    is_at(found(PACKAGES, &user(&[r#"{"source":"league","glob":true}"#]), &[("near.x", &cup), ("far/a.x", &league)]), "far/a.x");
    // A nested class that an import names by its path goes before the top-level ones.
    let nested = placed("garage", "app", &classes(&[r#"{"name":"Outer","line":1,"endLine":9}"#, r#"{"name":"Club","line":2,"endLine":3}"#]));
    let both = user(&[r#"{"source":"league","glob":true}"#, r#"{"source":"garage.Outer.Club"}"#]);
    is_at(found(PACKAGES, &both, &[("far/a.x", &league), ("deep/nest.x", &nested)]), "deep/nest.x");
}

#[test]
fn of_namesakes_with_hidden_ones_the_modules_around_the_file_decide() {
    const KEPT: &str = r#""pathCallTypesNeedScope":{"separator":"::"},"has":{"resolveImport":true,"seesRestrictedMember":true}"#;
    // The empty module is the test's word for the file that every other one lies under.
    static AROUND: Hooks = Hooks {
        sees_restricted_member: Some(|file, module, from, imports| match module {
            "" => imports.path(from).starts_with(imports.path(file).trim_end_matches(".x")),
            _ => imports.path(from).starts_with(module),
        }),
        ..HOOKS
    };
    let (open, kept) = (club(""), club(r#","restrictedTo":"gear""#));
    let of = |files: &[(&str, &str)]| {
        let files = [&[("home/user.x", ""), ("gear/lost.x", kept.as_str())], files].concat();
        with_shared(
            SHARED,
            Given { language: "java", hooks: &AROUND, stated: KEPT, files: &files, ..Given::default() },
            |_, _| (),
            |cx| file_for(cx, "Club", "home/user.x").map(str::to_string),
        )
    };
    is_at(of(&[("home.x", &open), ("home/near.x", &open), ("home/next.x", &open)]), "home.x");
    let import = |source: &str| imports(&[&format!(r#"{{"source":"{source}","specifiers":["Club"]}}"#)]);
    let (far, near) = (import("far"), import("home/near"));
    is_at(of(&[("home.x", &far), ("far.x", &open), ("home/near.x", &open)]), "far.x");
    is_at(of(&[("home.x", &near), ("far.x", &open), ("home/near.x", &open)]), "home/near.x");
    is_at(of(&[("far.x", &open), ("home/near.x", &open)]), "home/near.x");
}

#[test]
fn a_long_list_of_hidden_namesakes_does_not_crowd_out_the_type() {
    const KEPT: &str = r#""has":{"seesRestrictedMember":true}"#;
    let (open, kept) = (club(""), club(r#","restrictedTo":"gear""#));
    let hidden: Vec<String> = (0..70).map(|at| format!("gear/{at:02}.x")).collect();
    let mut files: Vec<(&str, &str)> = hidden.iter().map(|path| (path.as_str(), kept.as_str())).collect();
    files.push(("open.x", &open));
    is_at(found(KEPT, "", &files), "open.x");
}

#[test]
fn a_question_that_leads_back_to_itself_finds_nothing() {
    // The owner is an alias of the path that is asked for.
    const OWNERS: &str = r#""ownerPathTypes":true,"has":{}"#;
    let types = fields(&[&classes(&[r#"{"name":"Types","line":1,"endLine":9}"#]), r#""typeAliases":[{"name":"Club","type":"Types.Club","line":2}]"#]);
    assert_eq!(found_as("Types.Club", "Types.Club", OWNERS, "", &[("types.x", &types)]), None);
}

#[test]
fn an_import_that_brings_a_namesake_under_another_name_leaves_the_own_type() {
    let own = |import: &str| fields(&[&club(""), &imports(&[import])]);
    let house = r#"{"source":"house","specifiers":["HouseClub"],"aliases":{"HouseClub":"Club"}}"#;
    let away = club("");
    let others = [("house.x", away.as_str())];
    is_at(found(BY_PATH, &own(house), &others), "user.x");
    is_at(found_as("Club", "HouseClub", BY_PATH, &own(house), &others), "house.x");
    // Without one of its own, the import is still the trace of the type.
    is_at(found(BY_PATH, &imports(&[house]), &others), "house.x");
    // An import that lists the plain name beside the other one brings it.
    let both = r#"{"source":"house","specifiers":["Club","HouseClub"],"aliases":{"HouseClub":"Club"}}"#;
    is_at(found_as("Club", "HouseClub", BY_PATH, &own(both), &others), "house.x");
}
