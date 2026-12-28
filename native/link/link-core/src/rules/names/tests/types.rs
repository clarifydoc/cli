//! `types.rs`

use super::*;
use crate::rules::names::memo::TypeRefKey;
use crate::tests::{import, importing, imports};
use crate::Res;

/// The class that `user.x` means by the name, and by the type it is written as.
fn asked(cx: Cx, name: &str, written: Option<&str>) -> Res<Option<String>> {
    let written = written.map_or(Told::Unsaid, |written| Told::Is(cx.name(written)));
    let found = cx.type_ref_for(cx.name(name), cx.file_of("user.x"), cx.name(""), None, written)?;
    Ok(found.map(|found| format!("{}{}", shown(cx.run, found.class), if found.by_owner { " by its owner" } else { "" })))
}

fn meant(stated: &str, files: &[(&str, &str)], name: &str, written: Option<&str>) -> Option<String> {
    with(stated, files, |cx| asked(cx, name, written).unwrap())
}

/// What is kept for the name in `user.x`: nothing, or whether it was found.
fn kept(cx: Cx, name: &str, written: &str, depth: u32) -> Option<bool> {
    let key = TypeRefKey { type_name: cx.name(name), file: cx.file_of("user.x"), project: cx.name(""), written: cx.name(written), depth };
    cx.caches.rules.names.type_refs.known(&key).map(|class| class.is_some())
}

const PATHS: &str = r#""pathCallTypesNeedScope":{"separator":"::","selfTypes":["Self"],"parentModule":"super","ownModule":"self"}"#;

#[test]
fn an_imported_type_comes_before_one_that_is_only_called_so() {
    let club = classes(&["Club"]);
    let bound = imports(&[import("home.x", r#""specifiers":["Club"]"#)]);
    let files = |user| [("user.x", user), ("home.x", &*club), ("away.x", &*club)];
    assert_eq!(meant("", &files(&bound), "Club", None).unwrap(), "home.x Club");
    assert_eq!(meant("", &files(""), "Club", None), None, "two are called so");
    assert_eq!(meant("", &files("")[..2], "Club", None).unwrap(), "home.x Club");
    assert_eq!(meant("", &files(""), "Kit", None), None);
}

#[test]
fn a_type_is_found_behind_its_alias() {
    let files = [("user.x", &*alias("Side", "Club")), ("club.x", &*classes(&["Club"]))];
    assert_eq!(meant("", &files, "Side", None).unwrap(), "club.x Club");
}

#[test]
fn a_path_that_no_class_goes_by_loses_its_first_names() {
    let files = [("user.x", ""), ("club.x", &*classes(&["Club", "Club::Kit"]))];
    let of = |name: &str| meant("", &files, name, None);
    assert_eq!([of("league::Club").unwrap(), of("league::home::Club").unwrap(), of("Club::Kit").unwrap()], ["club.x Club", "club.x Club", "club.x Club::Kit"]);
    assert_eq!(of("league::Badge"), None);
}

#[test]
fn a_type_of_an_owner_is_the_one_that_this_holds() {
    let nested = |name: &str| format!(r#""classes":[{{"name":"{name}","line":1,"endLine":9}},{{"name":"Kit","line":2,"endLine":3}}]"#);
    let (club, cup) = (nested("Club"), nested("Cup"));
    let files = [("user.x", ""), ("club.x", &*club), ("cup.x", &*cup)];
    const OWNERS: &str = r#""ownerPathTypes":true"#;
    assert_eq!(meant(OWNERS, &files, "Club.Kit", None).unwrap(), "club.x Kit by its owner");
    assert_eq!(meant(OWNERS, &files, "Kit", None), None);
}

#[test]
fn a_path_of_modules_leads_to_one_class_or_to_none() {
    let store = classes(&["Store"]);
    let module = r#""inlineModules":[{"name":"gear","line":1,"endLine":5}]"#;
    let of = |user: &str| meant(PATHS, &[("user.x", user), ("cup.x", &store)], "Store", Some("gear::Store"));
    assert_eq!(of(&fields(&[module, &store])).unwrap(), "user.x Store");
    assert_eq!(of(&store), None, "its own is not in that module");
    assert_eq!(of("").unwrap(), "cup.x Store", "the path says nothing");
}

#[test]
fn a_step_out_of_an_inline_module_is_kept_by_its_depth() {
    let user = fields(&[r#""inlineModules":[{"name":"tests","line":10,"endLine":20}]"#, &classes(&["Store"])]);
    with(PATHS, &[("user.x", &user), ("cup.x", &classes(&["Store"]))], |cx| {
        let known = || [0, 1].map(|depth| kept(cx, "Store", "super::Store", depth));
        at_line(cx, "user.x", 11);
        assert_eq!(asked(cx, "Store", Some("super::Store")).unwrap().unwrap(), "user.x Store");
        assert_eq!(known(), [None, Some(true)]);
        at_line(cx, "user.x", 2);
        asked(cx, "Store", Some("super::Store")).unwrap();
        assert_eq!(known().map(|kept| kept.is_some()), [true; 2]);
    });
}

#[test]
fn what_hangs_on_the_reader_is_kept_for_nobody() {
    let club = |space: &str| crate::tests::classes(&[crate::tests::class("Club", [1, 2], &[], &format!(r#""namespace":"{space}""#))]);
    with("", &[("user.x", ""), ("home.x", &club("home")), ("away.x", &club("away"))], |cx| {
        let of = |space: &str, name: &str| {
            let chain = [cx.name(space)];
            let scope = || Ok(crate::type_files::namespaced::NamespaceScope { chain: chain.into(), usings: Vec::new().into() });
            let found = cx.type_ref_for(cx.name(name), cx.file_of("user.x"), cx.name(""), Some(&scope), Told::Unsaid).unwrap();
            found.map(|found| shown(cx.run, found.class))
        };
        assert_eq!([of("home", "Club").unwrap(), of("away", "Club").unwrap()], ["home.x Club", "away.x Club"]);
        assert_eq!((kept(cx, "Club", "", 0), of("home", "Club::Kit")), (None, None));
        assert_eq!((of("home", "Kit"), kept(cx, "Kit", "", 0)), (None, Some(false)), "nobody asked where it is read");
    });
}

#[test]
fn a_class_that_its_file_keeps_to_itself_is_none_of_another_namespace() {
    let valve = crate::tests::classes(&[crate::tests::class("Valve", [1, 2], &[], r#""fileLocal":true,"namespace":"engine""#)]);
    let of = |written: &str| meant("", &[("user.x", &valve)], "Valve", Some(written));
    assert_eq!((of("engine::Valve").unwrap(), of("other::Valve")), ("user.x Valve".to_string(), None));
}

#[test]
fn a_class_nested_beside_an_import_of_its_name_is_meant_by_its_path_alone() {
    let rows = [crate::tests::class("Club", [1, 9], &[], ""), crate::tests::class("Kit", [2, 3], &[], "")];
    let of = |source: &str, more: &str, written: Option<&str>| {
        let user = fields(&[&crate::tests::classes(&rows), &imports(&[import(source, &fields(&[r#""specifiers":["Kit"]"#, more]))])]);
        meant(r#""nestedClassesAreMembers":{}"#, &[("user.x", &user), ("kit.x", &classes(&["Kit"]))], "Kit", written)
    };
    assert_eq!(of("kit.x", "", None).as_deref(), Some("kit.x Kit"));
    assert_eq!(of("kit.x", "", Some("Club.Kit")).as_deref(), Some("user.x Kit"));
    assert_eq!(of("kits", "", Some("Club.Kit")).as_deref(), Some("user.x Kit"), "whatever the import names");
    assert_eq!(of("kits", "", None), None, "the class of a library");
}

/// The class that `user.go` means by a type of the package it imports.
fn of_package(files: &[(&str, &str)], written: &str) -> Option<String> {
    let user = importing_names(&["squad", "std"]);
    with_packages(&[&[("user.go", &*user)], files].concat(), |cx| {
        cx.package_type_ref(cx.name(written), cx.name("Kit"), cx.file_of("user.go"), 0).unwrap().map(|class| shown(cx.run, class))
    })
}

#[test]
fn a_type_behind_its_package_is_that_of_the_folder() {
    let kit = classes(&["Kit"]);
    let files = [("cup/kit.go", &*kit), ("squad/kit_test.go", &*kit), ("squad/kit.go", &*kit)];
    assert_eq!(of_package(&files, "*squad.Kit").unwrap(), "squad/kit.go Kit");
    assert_eq!([of_package(&files, "Kit"), of_package(&files, "cup.Kit"), of_package(&files, "std.Kit")], [None, None, None]);
    assert_eq!(of_package(&files[..1], "squad.Kit"), None);
}

#[test]
fn a_package_passes_the_type_of_another_one_on() {
    let kit = classes(&["Kit"]);
    let of = |target: &str, more: &[(&str, &str)]| {
        let passes = fields(&[&alias("Kit", target), &importing_names(&["cup", "squad"])]);
        of_package(&[&[("squad/kit.go", &*passes), ("cup/kit.go", &*kit)], more].concat(), "squad.Kit")
    };
    assert_eq!([of("cup.Kit", &[]).unwrap(), of(" *cup.Kit[Size] ", &[]).unwrap()], ["cup/kit.go Kit"; 2]);
    assert_eq!([of("cup.Shirt", &[]), of("[]cup.Kit", &[]), of("std.Kit", &[])], [None, None, None]);
    assert_eq!(of("squad.Kit", &[]), None, "it only leads to itself");
    // Two files of the package that agree are one answer.
    let (same, other) = (fields(&[&alias("Kit", "cup.Kit"), &importing_names(&["cup"])]), fields(&[&alias("Kit", "spare.Kit"), &importing_names(&["spare"])]));
    assert_eq!(of("cup.Kit", &[("squad/more.go", &same)]).unwrap(), "cup/kit.go Kit");
    assert_eq!(of("cup.Kit", &[("squad/more.go", &other), ("spare/kit.go", &kit)]), None);
}

#[test]
fn a_target_is_the_name_behind_one_package() {
    let pattern = js_regex::dynamic(r"^\*?[A-Za-z_]\w*\.Kit(?:\[.*\])?$", "s").unwrap();
    for target in
        ["cup.Kit", "*cup.Kit[a\nb]", "**cup.Kit", "cup.Kits", "a.cup.Kit", "9.Kit", ".Kit", "cup.Kit[", "cup.Kit]", "cup.Kit[]", "Kit", "cup.Kit [a]"]
    {
        assert_eq!(super::super::types::is_behind_package(target, "Kit"), pattern.is_match_from(target, 0), "{target}");
    }
}

#[test]
fn a_declaration_is_read_on_its_own_line() {
    with("", &[("user.x", ""), ("club.x", "")], |cx| {
        let line = || Ok(cx.caches.calls.line_in(cx.file_of("user.x")));
        let of = |file: &str, line_of: Option<u32>| cx.typed_at_line(cx.file_of(file), line_of, line).unwrap();
        assert_eq!(of("user.x", Some(3)), None, "no row is asked for");
        at_line(cx, "user.x", 7);
        assert_eq!([of("user.x", Some(3)), of("user.x", None), of("user.x", Some(0)), of("club.x", Some(3))], [Some(3), Some(7), Some(7), Some(7)]);
        assert_eq!((line().unwrap(), cx.caches.calls.line_in(cx.file_of("club.x"))), (Some(7), None), "it is set back");
    });
}

#[test]
fn an_import_inside_a_function_decides_before_the_one_of_the_file() {
    let rows = |own: &str| {
        imports(&[import("rally.x", &format!(r#""specifiers":["Kit"],"scope":{{"line":5,"endLine":9}}{own}"#)), import("club.x", r#""specifiers":["Kit"]"#)])
    };
    let of = |own: &str, line: u32| {
        with("", &[("user.x", &rows(own)), ("rally.x", &classes(&["Badge"])), ("club.x", &classes(&["Kit"]))], |cx| {
            at_line(cx, "user.x", line);
            let found = cx.imported_type_ref(cx.name("Kit"), cx.file_of("user.x"), link_api::Text::EMPTY).unwrap()?;
            Some(format!("{} {}", found.1.map_or("-", |file| cx.run.path(file)), cx.run.texts.get(found.0)))
        })
    };
    assert_eq!(of("", 7).unwrap(), "- Kit", "its module has no such class, and no namesake is meant");
    assert_eq!(of(r#","aliases":{"Kit":"Badge"}"#, 7).unwrap(), "rally.x Badge");
    assert_eq!(of("", 3).unwrap(), "club.x Kit", "outside of the function");
}

#[test]
fn only_an_import_inside_a_function_binds_for_a_line() {
    with("", &[("user.x", &importing(&["kit.x"]))], |cx| {
        let of = || cx.scoped_type_ref(cx.name("Kit"), cx.file_of("user.x")).unwrap();
        assert_eq!(of(), None);
        at_line(cx, "user.x", 7);
        assert_eq!(of(), None);
    });
}

/// The class that `Kit` is inside the consumer, and the class it was found in.
fn nested(stated: &str, files: &[(&str, &str)], [consumer, name]: [&str; 2], declared: bool) -> Option<(String, String)> {
    with(stated, files, |cx| {
        let found = cx.nested_type_ref(cx.name(consumer), cx.name(name), cx.file_of("user.x"), declared).unwrap();
        found.map(|found| (shown(cx.run, found.class), cx.run.texts.get(found.scope).to_string()))
    })
}

#[test]
fn a_nested_class_is_looked_for_in_the_class_first_and_then_around_it() {
    let club = classes(&["Club", "Club::Kit", "Club::Side"]);
    let files = [("user.x", ""), ("club.x", &*club)];
    let of = |consumer: &str, name: &str| nested("", &files, [consumer, name], true);
    let kit = Some(("club.x Club::Kit".to_string(), "Club".to_string()));
    assert_eq!([of("Club", "Kit"), of("Club::Side", "Kit"), of("Club::Side::Row", "Kit")], [kit.clone(), kit.clone(), kit]);
    let nones: [Option<(String, String)>; 5] = [None, None, None, None, None];
    assert_eq!([of("Cup", "Kit"), of("", "Kit"), of("Club", "Badge"), of("Club", "kit"), of("Club", "Side::Row")], nones);
}

#[test]
fn a_declared_type_that_the_same_file_nests_has_its_path_already() {
    let club = classes(&["Club", "Club::Kit"]);
    let of = |declared| nested("", &[("user.x", &club)], ["Club", "Kit"], declared).map(|found| found.0);
    assert_eq!((of(true), of(false).unwrap()), (None, "user.x Club::Kit".to_string()));
}

#[test]
fn an_empty_type_says_nothing() {
    let files = [("user.x", ""), ("club.x", &*classes(&["Club"]))];
    with("", &files, |cx| {
        assert_eq!(asked(cx, "Club", Some("")).unwrap().unwrap(), "club.x Club");
        assert_eq!(kept(cx, "Club", "", 0), Some(true));
    });
}
