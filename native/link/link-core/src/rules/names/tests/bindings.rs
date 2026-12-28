//! `bindings.rs`

use super::*;
use crate::tests::{functions, import, imports, list, params};

fn binds(name: &str, line: u32, more: &str) -> String {
    list("moduleBindings", &[crate::tests::object(&[&format!(r#""name":"{name}","type":"Kit","line":{line}"#), more])])
}

/// An import that puts the names of the file in scope.
fn in_scope(source: &str, more: &str) -> String {
    import(source, &format!(r#""inScope":{}"#, crate::tests::object(&[&format!(r#""module":"{source}""#), more])))
}

/// The files with a binding of `kits` that `user.x` sees, each with its line.
fn seen(stated: &str, files: &[(&str, &str)]) -> Vec<String> {
    with(stated, files, |cx| {
        let found = cx.in_scope_module_bindings(cx.file_of("user.x"), cx.name("kits")).unwrap();
        found.iter().map(|found| format!("{} {}", cx.run.path(found.holder), found.binding.of(cx.run.model()).line)).collect()
    })
}

#[test]
fn an_import_without_a_name_of_its_own_puts_what_a_file_exports_in_scope() {
    let (open, own) = (binds("kits", 3, r#""exported":true"#), binds("kits", 4, ""));
    let of = |more: &str| seen("", &[("user.x", &fields(&[&imports(&[in_scope("club.x", more)]), &own])), ("club.x", &open), ("cup.x", &open)]);
    assert_eq!(of(""), ["club.x 3"], "the own binding is not one of them");
    assert_eq!([of(r#""names":["kits"]"#), of(r#""except":["badges"]"#)], [["club.x 3"]; 2]);
    let none: [&str; 0] = [];
    assert_eq!([of(r#""names":["badges"]"#), of(r#""except":["kits"]"#), of(r#""shared":true"#)], [none; 3]);
    let user = imports(&[in_scope("club.x", "")]);
    assert_eq!(seen("", &[("user.x", &user), ("club.x", &own)]), none, "the file keeps it to itself");
    assert_eq!(seen("", &[("user.x", &imports(&[in_scope("club.x", ""), in_scope("user.x", ""), in_scope("lost.x", "")])), ("club.x", &open)]), ["club.x 3"]);
}

#[test]
fn what_a_file_passes_on_is_seen_through_it() {
    let open = binds("kits", 3, r#""exported":true"#);
    let passes = |name: &str, kind: &str| list("exports", &[format!(r#"{{"name":"{name}","kind":"{kind}","line":1,"source":"club.x"}}"#)]);
    let of = |club: &str| seen("", &[("user.x", &imports(&[in_scope("barrel.x", "")])), ("barrel.x", club), ("club.x", &open)]);
    assert_eq!([of(&passes("*", "re-export")), of(&passes("kits", "re-export"))], [["club.x 3"]; 2]);
    let none: [&str; 0] = [];
    assert_eq!([of(&passes("badges", "re-export")), of(&passes("*", "variable")), of(&imports(&[in_scope("club.x", "")]))], [none; 3]);
    assert_eq!(of(&imports(&[in_scope("club.x", r#""shared":true"#)])), ["club.x 3"], "a part of the same library");
    // A ring ends where it began, and a long row of barrels after eight.
    let ring = fields(&[&passes("*", "re-export"), &open]);
    assert_eq!(seen("", &[("user.x", &imports(&[in_scope("club.x", "")])), ("club.x", &ring)]), ["club.x 3"]);
}

#[test]
fn a_library_and_its_parts_have_one_scope() {
    let hidden = binds("kits", 5, "");
    let league = fields(&[&imports(&[in_scope("user.x", r#""shared":true"#), in_scope("part.x", r#""shared":true"#)]), &binds("kits", 2, "")]);
    let files = [("user.x", ""), ("league.x", &*league), ("part.x", &*hidden)];
    assert_eq!(seen("", &files), ["league.x 2", "part.x 5"], "what it keeps to itself too");
}

/// A variable of a file outside of every function.
fn variable(name: &str, written: &str, more: &str) -> String {
    param(name, &fields(&[&format!(r#""type":"{written}","line":1"#), more]))
}

fn variables(rows: &[String]) -> String {
    list("moduleBindings", rows)
}

/// What `kits` is on line `at` of `user.x`, which declares it nowhere else.
fn module(stated: &str, files: &[(&str, &str)], at: Option<u32>) -> String {
    let kinds = classes(&["Kit", "Shirt"]);
    with(stated, &[files, &[("kinds.x", &*kinds)]].concat(), |cx| {
        let point = cx.module_binding_point(cx.file_of("user.x"), cx.name("Match"), cx.name("kits"), at);
        if let Ok(Some(point)) = point {
            assert_eq!((point.member, point.consumer, point.container), (cx.name("kits"), cx.name("Match"), Some(false)));
        }
        told_type(cx, point)
    })
}

#[test]
fn a_variable_of_the_file_comes_before_that_of_an_import() {
    let shares = r#""importsShareScope":true"#;
    let user = |own: &[String]| fields(&[&importing_names(&["club.x"]), &variables(own)]);
    let club = |more: &str| variables(&[variable("kits", "Shirt", more)]);
    let of = |stated: &str, own: &[String], more: &str| module(stated, &[("user.x", &user(own)), ("club.x", &club(more))], None);
    let exported = r#""exported":true"#;
    assert_eq!(of(shares, &[variable("kits", "Kit", "")], exported), "kinds.x Kit");
    assert_eq!(of(shares, &[], exported), "kinds.x Shirt");
    assert_eq!([of(shares, &[], ""), of("", &[], exported)], ["nothing"; 2]);
    assert_eq!(of(shares, &[variable("kits", "", "")], exported), "nothing", "its own without a type hides the other");
    assert_eq!(of(shares, &[variable("kits", "Trophy", "")], ""), "- Trophy");
}

#[test]
fn two_files_that_type_a_variable_differently_decide_nothing() {
    let user = importing_names(&["club.x", "cup.x"]);
    let exported = |written: &str| variables(&[variable("kits", written, r#""exported":true"#)]);
    let of = |second: &str| module(r#""importsShareScope":true"#, &[("user.x", &user), ("club.x", &exported("Kit")), ("cup.x", &exported(second))], None);
    assert_eq!([of("Kit"), of("Shirt"), of("")], ["kinds.x Kit", "nothing", "nothing"]);
}

#[test]
fn a_variable_in_the_body_of_a_namespace_is_that_of_the_innermost_body() {
    let inside = |written: &str, [line, end]: [u32; 2]| {
        variable(&format!("Cup{line}::kits"), written, &format!(r#""lexical":{{"name":"kits","line":{line},"endLine":{end}}}"#))
    };
    let user = variables(&[inside("Kit", [10, 40]), inside("Shirt", [20, 30]), variable("kits", "Trophy", "")]);
    let of = |at: Option<u32>| module("", &[("user.x", &user)], at);
    assert_eq!([of(Some(10)), of(Some(20)), of(Some(30)), of(Some(40))], ["kinds.x Kit", "kinds.x Shirt", "kinds.x Shirt", "kinds.x Kit"]);
    assert_eq!([of(Some(41)), of(None)], ["- Trophy"; 2]);
}

#[test]
fn a_variable_of_a_package_is_one_of_all_its_files() {
    let shares = r#""directoryNamesShared":true,"testFilePatterns":[{"source":"_test\\.x$","flags":""}]"#;
    let kits = |written: &str| variables(&[variable("kits", written, "")]);
    let of = |user: &str, files: &[(&str, &str)]| {
        let kinds = classes(&["Kit", "Shirt"]);
        with(shares, &[&[(user, "")], files, &[("kinds.x", &*kinds)]].concat(), |cx| {
            told_type(cx, cx.module_binding_point(cx.file_of(user), cx.name(""), cx.name("kits"), None))
        })
    };
    assert_eq!(of("squad/user.x", &[("squad/club.x", &kits("Kit"))]), "kinds.x Kit", "nobody has to export it");
    assert_eq!(of("squad/user.x", &[("cup/club.x", &kits("Kit"))]), "nothing");
    assert_eq!(of("squad/user.x", &[("squad/club_test.x", &kits("Kit"))]), "nothing", "that of a test");
    assert_eq!(of("squad/user_test.x", &[("squad/club_test.x", &kits("Kit"))]), "kinds.x Kit");
    assert_eq!(of("squad/user.x", &[("squad/club.x", &kits("Kit")), ("squad/cup.x", &kits("Shirt"))]), "nothing");
}

#[test]
fn a_language_without_an_import_rule_follows_the_paths() {
    let follows = r#""moduleBindingsFollowImports":true"#;
    let club = |more: &str| variables(&[variable("kits", "Kit", more)]);
    let user = importing_names(&["club.x"]);
    let of = |user: &str, more: &str| module(follows, &[("user.x", user), ("club.x", &club(more))], None);
    assert_eq!([of(&user, r#""exported":true"#), of(&user, ""), of("", r#""exported":true"#)], ["kinds.x Kit", "nothing", "nothing"]);
}

#[test]
fn a_variable_that_a_call_makes_is_what_the_call_gives() {
    let made = |name: &str, from: &str| variable(name, "", &format!(r#""from":"{from}""#));
    let gives = |class: &str| functions(&[crate::tests::function("draw", [30, 31], &format!(r#""returnType":"{class}""#))]);
    let of = |rows: &[String], class: &str| module("", &[("user.x", &fields(&[&gives(class), &variables(rows)]))], None);
    assert_eq!([of(&[made("kits", "draw()")], "Kit"), of(&[made("kits", "draw()")], "void")], ["kinds.x Kit", "nothing"]);
    assert_eq!(of(&[made("kits", "cup.draw()"), made("cup", "kits.draw()")], "Kit"), "nothing", "one that reads itself again");
}

#[test]
fn a_local_that_an_imported_function_makes_is_no_owner_of_the_functions_behind_its_name() {
    let user = |locals: &[String], functions: &[&str], import: &str| {
        let play = crate::tests::function("play", [1, 9], &list("localTypes", locals));
        let rows: Vec<String> = [play].into_iter().chain(functions.iter().map(|name| crate::tests::function(name, [20, 21], ""))).collect();
        fields(&[&list("functions", &rows), &imports(&[crate::tests::import("cup.x", import)])])
    };
    let of = |locals: &[String], functions: &[&str], import: &str| {
        with("", &[("user.x", &user(locals, functions, import))], |cx| {
            let found = cx.local_factory_binding(cx.file_of("user.x"), cx.name("play"), cx.name("cup"));
            found.map(|found| [found.factory, found.source].map(|text| cx.run.texts.get(text).to_string()))
        })
    };
    let made = |from: &str| param("cup", &format!(r#""type":"","from":"{from}""#));
    let names = r#""specifiers":["useCup"]"#;
    assert_eq!(of(&[made("useCup(1)")], &["cup.draw"], names).unwrap(), ["useCup", "cup.x"]);
    assert_eq!(of(&[made("useCup(1)")], &["league.draw"], names), None, "no function stands behind the name");
    assert_eq!(of(&[made("useCup(1)")], &["cup.draw", "cup"], names), None, "the name is a function too");
    assert_eq!(of(&[made("useCup(1)"), made("useCup(2)")], &["cup.draw"], names), None);
    assert_eq!([of(&[made("cups.use(1)")], &["cup.draw"], names), of(&[made("useCup")], &["cup.draw"], names)], [None, None]);
    assert_eq!([of(&[made("useCup(1)")], &["cup.draw"], ""), of(&[], &["cup.draw"], names)], [None, None]);
    let as_type = format!(r#"{names},"isType":true"#);
    assert_eq!(of(&[made("useCup(1)")], &["cup.draw"], &as_type), None, "a type makes nothing");
}

#[test]
fn a_class_read_off_a_value_or_a_class_is_the_one_nested_there() {
    const NESTS: &str = r#""nestedClassesAreMembers":{}"#;
    let club = crate::tests::classes(&[
        crate::tests::class("Club", [1, 19], &[crate::tests::function("play", [10, 15], &params(&[typed("side", "Club")]))], ""),
        crate::tests::class("Kit", [2, 5], &[], ""),
        crate::tests::class("Cup", [30, 40], &[], ""),
    ]);
    let of = |stated: &str, written: &str| {
        with(stated, &[("user.x", &club)], |cx| match cx.member_construction_point(place(cx, "Club.play"), cx.name(written), 0).unwrap() {
            Told::Is(point) => told_type(cx, Ok(Some(point))),
            Told::Nothing => "nothing".to_string(),
            Told::Unsaid => "unsaid".to_string(),
        })
    };
    assert_eq!([of(NESTS, "Club.Kit"), of(NESTS, "self.Kit"), of(NESTS, "side.Kit")], ["user.x Kit"; 3]);
    assert_eq!([of(NESTS, "Cup.Kit"), of(NESTS, "self.Badge"), of(NESTS, "side.Badge")], ["nothing"; 3], "the owner nests none of the name");
    assert_eq!([of("", "Club.Kit"), of(NESTS, "Kit"), of(NESTS, "Club.Kit[]"), of(NESTS, "Trophy.Kit2")], ["unsaid"; 4]);
}

/// Its requires name the files by their path without the ending.
static REQUIRES: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(&format!("{source}.x"))), ..PATH_HOOKS };

/// What `kits` is in `user.x`, whose requires bring the variables of a file in scope.
fn required(user: &str, files: &[(&str, &str)]) -> String {
    let kinds = classes(&["Kit", "Shirt"]);
    let files = [&[("user.x", user)], files, &[("kinds.x", &*kinds)]].concat();
    let stated = r#""moduleBindingsFollowImports":true,"has":{"resolveImport":true}"#;
    with_run(Given { hooks: &REQUIRES, stated, files: &files, ..Given::default() }, |cx| {
        told_type(cx, cx.module_binding_point(cx.file_of("user.x"), cx.name("Match"), cx.name("kits"), None))
    })
}

#[test]
fn a_require_brings_the_variables_of_what_that_file_requires_too() {
    let requires = importing_names;
    let kits = |written: &str, more: &str| variables(&[variable("kits", written, more)]);
    let open = kits("Kit", r#""exported":true"#);
    assert_eq!(required(&requires(&["club"]), &[("club.x", &open)]), "kinds.x Kit");
    assert_eq!(required(&requires(&["club"]), &[("club.x", &kits("Kit", ""))]), "nothing", "the file keeps it to itself");
    assert_eq!(required(&requires(&["club.x"]), &[("club.x", &open)]), "kinds.x Kit", "what the rule does not know is read as a path");
    let row = [("a.x", &*requires(&["user", "b"])), ("b.x", &*requires(&["c"])), ("c.x", &*open)];
    assert_eq!(required(&requires(&["a"]), &row), "kinds.x Kit");
    let far = [("a.x", &*requires(&["b"])), ("b.x", &*requires(&["c"])), ("c.x", &*requires(&["d"])), ("d.x", &*open)];
    assert_eq!(required(&requires(&["a"]), &far), "nothing", "three files deep");
    let other = kits("Shirt", r#""exported":true"#);
    let two = [("club.x", &*fields(&[&requires(&["cup"]), &open])), ("cup.x", &*other)];
    assert_eq!(required(&requires(&["club"]), &two), "nothing", "they type it differently");
}
