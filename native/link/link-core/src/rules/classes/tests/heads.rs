use super::super::heads::last_identifier;
use super::{package, plain, BY_PATH_OF_NAME};
use crate::tables::TypeRef;
use crate::tests::{borrowed, calls, class, classes, fields, function, import, importing, imports, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use link_api::Hooks;

fn over<T>(stated: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
    with_run(Given { language: "scala", hooks: &PATH_HOOKS, stated, files, ..Given::default() }, ask)
}

/// A file whose one function `play` is on lines 1 to 9.
fn playing(more: &str) -> String {
    list("functions", &[function("play", [1, 9], more)])
}

fn typed(name: &str, stated: &str) -> String {
    format!(r#""params":[{{"name":"{name}","type":"{stated}"}}]"#)
}

#[test]
fn a_call_without_its_first_names_can_name_no_type() {
    let of = |stated: &str, more: &str| {
        let own = playing(&calls("Club.find", 3, more));
        over(stated, &[("a.scala", &own)], |cx| cx.cut_name_names_no_type(cx.site("a.scala", "play", 3)).unwrap())
    };
    let (stated, cut) = (r#""valuePathsNameNoType":true"#, r#""receiverCut":true"#);
    assert_eq!([of(stated, cut), of(stated, ""), of("", cut)], [true, false, false]);
}

#[test]
fn a_class_goes_by_the_last_name_where_files_say_who_it_is() {
    let of = |stated: &str, written: &str| {
        over(stated, &[("a.scala", "")], |cx| cx.run.texts.get(cx.simple_class_name(cx.file_of("a.scala"), cx.name(written)).unwrap()).to_string())
    };
    let evidence = r#""classNamesByEvidence":{"separator":"/"}"#;
    assert_eq!([of(evidence, "/App/Garage"), of(evidence, "Garage"), of("", "/App/Garage")], ["Garage", "Garage", "/App/Garage"]);
    assert_eq!(of(r#""classNamesByEvidence":{"separator":""}"#, "/App/Garage"), "/App/Garage");
}

#[test]
fn a_name_from_the_top_keeps_its_colons() {
    let of = |stated: &str, more: &str| {
        let own = playing(&calls("Club.find", 3, more));
        with_run(Given { language: "scala", hooks: &BY_PATH_OF_NAME, stated, files: &[("a.scala", &own)], ..Given::default() }, |cx| {
            let names = cx.scoped_head(cx.site("a.scala", "play", 3), &[cx.name("Club"), cx.name("find")]).unwrap();
            names.iter().map(|name| cx.run.texts.get(*name)).collect::<Vec<_>>().join(".")
        })
    };
    let (lexical, top) = (r#""has":{"lexicalConstants":true}"#, r#""globalScope":true"#);
    assert_eq!([of(lexical, top), of(lexical, ""), of("", top)], ["::Club.find", "Club.find", "Club.find"]);
    let own = playing(&calls("Club.find", 3, ""));
    assert!(over("", &[("a.scala", &own)], |cx| cx.scoped_head(cx.site("a.scala", "play", 3), &[]).unwrap().is_empty()));
}

#[test]
fn a_class_is_declared_under_the_end_of_its_namespace() {
    let of = |namespace: &str, qualifier: &str| {
        let own = classes(&[class("Club", [1, 9], &[], namespace)]);
        over("", &[("a.scala", &own)], |cx| cx.declared_under(cx.name("Club"), qualifier))
    };
    let league = r#""namespace":"home::league""#;
    assert_eq!(["league", "home::league", "eague", "away::league"].map(|qualifier| of(league, qualifier)), [true, true, false, false]);
    assert!(!of("", "league"));
}

/// Whether a parameter, a local or an untyped local of `play` is before the class `Club`.
fn hides(stated: &str, more: &str) -> bool {
    let (own, club) = (playing(more), classes(&[class("Club", [1, 9], &[], r#""extends":"Team""#)]));
    over(stated, &[("a.scala", &own), ("b.scala", &club)], |cx| cx.local_hides_class_head(cx.file_of("a.scala"), cx.name("play"), cx.name("Club")).unwrap())
}

#[test]
fn a_value_of_another_type_hides_the_class_of_its_name() {
    let local = |stated: &str| format!(r#""localTypes":[{{"name":"Club","type":"{stated}"}}]"#);
    assert_eq!([hides("", ""), hides("", &typed("Club", "Kit")), hides("", &local("Kit"))], [false, true, true]);
    assert_eq!([hides("", &typed("Club", "Club")), hides("", &local("Club")), hides("", &typed("other", "Kit"))], [false; 3]);
    assert!(!hides("", &typed("Club", "Team")), "the class is a team");
    assert!(!hides("", r#""params":[{"name":"Club"}]"#), "a parameter without a type says nothing");
    let untyped = r#""untypedLocals":["Club"]"#;
    assert!(hides("", untyped) && !hides("", r#""untypedLocals":["other"]"#));

    let bare = r#""bareMemberReceivers":true"#;
    assert!(hides(bare, r#""params":[{"name":"Club"}]"#) && hides(bare, &typed("Club", "Team")) && hides(bare, &local("Kit")) && hides(bare, untyped));
    assert!(!hides(bare, &typed("Club", "Club")) && !hides(bare, ""));
}

#[test]
fn a_parameter_typed_through_a_path_of_no_class_hides_it() {
    let of = |written: &str, namespace: &str| {
        let own = playing(&format!(r#""params":[{{"name":"Club","type":"Club","typeAsWritten":"{written}"}}]"#));
        let club = classes(&[class("Club", [1, 9], &[], namespace)]);
        let given = Given { language: "cpp", files: &[("a.cpp", &own), ("b.cpp", &club)], ..Given::default() };
        with_run(given, |cx| cx.param_typed_through_foreign_path(cx.file_of("a.cpp"), cx.name("play"), cx.name("Club")).unwrap())
    };
    let league = r#""namespace":"league""#;
    assert!(of("const garage::bench::Club&", league));
    assert!(!of("const league::Club&", league) && !of("Club&", league) && !of("", league));
}

/// Whether `Club.find` in `play` begins with the class of a library.
fn of_library(stated: &str, own: &str, more: &str) -> bool {
    let own = fields(&[&playing(&fields(&[&calls("Club.find", 3, more)])), own]);
    let club = package("home.cup", &classes(&[plain("Club")]));
    let stated = fields(&[r#""importsDeclaredPackages":true"#, stated]);
    over(&stated, &[("a.scala", &own), ("b.scala", &club)], |cx| cx.names_library_class_head(cx.site("a.scala", "play", 3), cx.name("Club")).unwrap())
}

#[test]
fn an_import_of_a_library_names_the_first_class_of_a_call() {
    let from = |source: &str| imports(&[import(source, r#""specifiers":["Club"]"#)]);
    assert!(of_library("", &from("org.garage.Club"), ""));
    assert!(!of_library("", "", "") && !of_library("", &from("home.cup.Club"), ""));
    assert!(!of_library("", &from("org.garage.Club"), r#""receiverCut":true"#), "the first names are gone");

    let renames = r#""valuesRenameTypes":true"#;
    assert!(of_library(renames, &from("org.garage.Club"), ""), "two packages that are none of the project's");
    assert!(!of_library(renames, &from("org.Garage.Club"), ""), "one of them is a type");
    assert!(!of_library(renames, &from("cup.garage.Club"), ""), "a package of the project has that name inside");
    assert!(!of_library(renames, &from("garage.Club"), ""), "one package can be a value");
    let listed = fields(&[renames, r#""externalModulePrefixes":["garage."]"#]);
    assert!(of_library(&listed, &from("garage.Club"), ""), "the language lists it");
    let field = classes(&[class("Kit", [20, 29], &[], r#""properties":[{"name":"org"}]"#)]);
    assert!(!of_library(renames, &fields(&[&from("org.garage.Club"), &field]), ""), "a field begins the path");
}

#[test]
fn a_value_of_the_caller_or_of_an_imported_type_is_nearer() {
    let kit = package("home.cup", &classes(&[class("Kit", [1, 9], &[], r#""properties":[{"name":"ball"}]"#)]));
    let of = |more: &str, own: &str| {
        let own = fields(&[&playing(more), own]);
        over("", &[("a.scala", &own), ("b.scala", &kit)], |cx| cx.value_named_nearer(cx.file_of("a.scala"), cx.name("play"), cx.name("ball")).unwrap())
    };
    assert_eq!([of("", ""), of(&typed("ball", "Kit"), ""), of(r#""untypedLocals":["ball"]"#, "")], [false, true, true]);
    let glob = |source: &str, more: &str| imports(&[import(source, more)]);
    assert!(of("", &glob("home.cup.Kit", r#""glob":true"#)));
    assert!(!of("", &glob("home.cup.Kit", "")) && !of("", &glob("away.Kit", r#""glob":true"#)));
}

/// What `Home.play` finds under `ball`: the type of a field of a base, and whether the name is shadowed.
fn inherits(base: &str, field: &str) -> (Option<String>, bool) {
    let home = class("Home", [1, 9], &[function("play", [2, 8], "")], r#""extends":"Club""#);
    let own = classes(&[home, class("Club", [10, 19], &[], base), class("Team", [20, 29], &[], &fields(&[field, r#""extends":"Club""#]))]);
    over("", &[("a.scala", &own)], |cx| {
        let file = cx.file_of("a.scala");
        let class = cx.class_of(TypeRef { name: cx.name("Home"), file }).unwrap();
        let field = cx.inherited_field((file, class), cx.name("ball")).unwrap();
        (field.map(|field| cx.run.text(field.r#type.unwrap()).to_string()), cx.shadowed_by_scope(file, cx.name("Home.play"), cx.name("ball")).unwrap())
    })
}

#[test]
fn a_field_comes_from_the_nearest_base_that_declares_it() {
    let field = |more: &str| format!(r#""properties":[{{"name":"ball","type":"Kit"{more}}}]"#);
    let kit = (Some("Kit".to_string()), true);
    assert_eq!(inherits(&field(""), ""), kit);
    assert_eq!(inherits(r#""extends":"Team""#, &field("")), kit, "of a base of the base");
    let nothing = (None, false);
    assert_eq!(inherits("", ""), nothing);
    assert_eq!(inherits(r#""extends":"Team""#, ""), nothing, "bases in a circle");
    assert_eq!(inherits(&field(r#","visibility":"private""#), ""), nothing);
    assert_eq!(inherits(&field(r#","isStatic":true"#), ""), nothing);
    assert_eq!(inherits(r#""properties":[{"name":"ball"}]"#, ""), nothing, "it has no type");
    assert_eq!(inherits(&fields(&[&field(""), r#""typeParameterNames":["Kit"]"#]), ""), nothing, "its type is a parameter of the base");
}

#[test]
fn a_used_module_gives_its_aliases() {
    let uses = r#""mixins":[{"name":"Timed","kind":"include","injectedOnly":true}]"#;
    let timed = class("Timed", [20, 29], &[], r#""injectedAliases":{"K":"Kit"}"#);
    let of = |mixins: &str, line: u32| {
        let own = classes(&[class("Club", [1, 9], &[], mixins), timed.clone()]);
        over("", &[("a.scala", &own)], |cx| {
            cx.injected_alias(cx.file_of("a.scala"), cx.name("K"), line).unwrap().map(|name| cx.run.texts.get(name).to_string())
        })
    };
    assert_eq!(of(uses, 5).as_deref(), Some("Kit"));
    assert_eq!([of(uses, 15), of("", 5), of(r#""mixins":[{"name":"Timed","kind":"include"}]"#, 5)], [None, None, None]);
}

#[test]
fn a_file_that_imports_no_file_of_the_project_imports_nothing() {
    let files = [("a.scala", importing(&["b.scala"])), ("b.scala", importing(&["elsewhere"]))];
    let of = |stated: &'static str, hooks: &'static Hooks, path: &str| {
        with_run(Given { language: "scala", hooks, stated, files: &borrowed(&files), ..Given::default() }, |cx| cx.imports_nothing(cx.file_of(path)).unwrap())
    };
    assert_eq!([of(BY_PATH, &PATH_HOOKS, "a.scala"), of(BY_PATH, &PATH_HOOKS, "b.scala")], [false, true]);
    assert!(!of(r#""has":{"autoloadedFiles":true}"#, &Hooks::NONE, "b.scala"), "the loader reaches files by their names");
}

#[test]
fn the_last_identifier_of_a_text() {
    assert_eq!(["const basic_gear&", "Club", "a.$kit ", "&*", ""].map(last_identifier), ["basic_gear", "Club", "$kit", "", ""]);
}
