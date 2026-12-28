//! What a value is declared as.

use super::*;
use link_api::ElementUse;

#[test]
fn a_field_of_the_callers_class_is_declared_as_written() {
    let of = |stated: &str, symbol: &str, chain: &str| {
        let squad = class("Squad", [1, 9], &[function("play", [2, 3], "")], &list("properties", &[typed("kits", "List<Kit>")]));
        let file = fields(&[&classes(&[squad]), &functions(&[function("rest", [20, 21], "")])]);
        declared(Given::of(&Hooks::NONE, stated, &[("a.ts", &file)]), symbol, chain)
    };
    assert_eq!([of("", "Squad.play", "this.kits"), of("", "Squad.play", "kits")], [ok("a.ts List<Kit>"), ok("a.ts List<Kit>")]);
    assert_eq!([of("", "Squad.play", "this.fans"), of("", "rest", "this.kits"), of("", "rest", "kits")], [ok("none"), ok("none"), ok("none")]);
    let explicit = r#""explicitSelfMembers":true"#;
    assert_eq!([of(explicit, "Squad.play", "this.kits"), of(explicit, "Squad.play", "kits")], [ok("a.ts List<Kit>"), ok("none")]);
}

#[test]
fn a_field_is_declared_by_the_class_of_the_receiver() {
    let play = function("play", [20, 29], &locals(&[typed("club", "Club"), typed("cup.kits", "List<Kit>")]));
    let file = fields(&[&classes(&[holds("Club", [1, 4], &[typed("kits", "Set<Kit>")])]), &functions(&[play])]);
    let of = |chain: &str| declared(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), "play", chain);
    assert_eq!([of("club.kits"), of("club.fans"), of("fans.kits")], [ok("a.ts Set<Kit>"), ok("none"), ok("none")]);
    assert_eq!(of("cup.kits"), ok("a.ts List<Kit>"), "a local that states the path");
}

#[test]
fn a_bare_call_is_declared_as_its_function_says() {
    let play = function("play", [20, 29], &calls("allKits", 21, ""));
    let of = |more: &str| {
        let file = functions(&[play.clone(), function("allKits", [30, 31], more)]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
            let found = cx.chain_declared_type(place(cx, "a.ts", "play"), &steps(cx, "allKits()"), 0).unwrap();
            found.map(|found| {
                let parameters = found.type_parameters.unwrap().iter().map(|name| cx.run.texts.get(*name).to_string()).collect::<Vec<_>>();
                (cx.run.texts.get(found.written).to_string(), parameters.join(" "), found.by.unwrap().line)
            })
        })
    };
    assert_eq!(of(r#""returnType":"List<Kit>""#), Some(("List<Kit>".into(), String::new(), 30)));
    assert_eq!(of(r#""returnType":"List<T>","typeParameterNames":["T"]"#), Some(("List<T>".into(), "T".into(), 30)));
    assert_eq!(of(r#""returnType":"""#), None, "an empty type is none");
}

#[test]
fn a_call_on_a_class_is_declared_as_its_method_says() {
    let of = |chain: &str| {
        let methods = [function("allKits", [2, 3], r#""returnType":"List<Kit>""#), function("play", [4, 9], &locals(&[typed("squad", "Squad")]))];
        let file = classes(&[class("Squad", [1, 9], &methods, ""), holds("Kit", [10, 12], &[])]);
        declared(Given::of(&ELEMENTS, COLLECTIONS, &[("a.ts", &file)]), "Squad.play", chain)
    };
    assert_eq!([of("this.allKits()"), of("allKits()"), of("squad.allKits()")], [ok("a.ts List<Kit>"), ok("a.ts List<Kit>"), ok("a.ts List<Kit>")]);
    assert_eq!([of("this.play()"), of("squad.play()")], [ok("none"), ok("none")]);
}

fn variable(given: Given) -> String {
    with_run(given, |cx| {
        let found = cx.module_variable_type(cx.file_of("cup/a.go"), cx.name("kits")).unwrap();
        found.map_or("none".into(), |found| format!("{} {}", cx.run.path(found.file), cx.run.texts.get(found.text)))
    })
}

#[test]
fn a_variable_outside_of_every_function_is_one_of_the_package() {
    let binds = |of: &str| list("moduleBindings", &[format!(r#"{{"name":"kits","type":"{of}","line":1}}"#)]);
    let (kit, fan, untyped) = (binds("[]Kit"), binds("[]Fan"), binds(""));
    let of = |stated: &str, files: &[(&str, &str)]| variable(Given { stated, files, ..Given::default() });
    let package = r#""typesSpanFiles":true"#;
    assert_eq!(of("", &[("cup/a.go", &kit), ("cup/b.go", &fan)]), "cup/a.go []Kit");
    assert_eq!(of(package, &[("cup/a.go", &untyped), ("cup/b.go", &fan)]), "none", "the file's own comes first");
    assert_eq!(of("", &[("cup/a.go", ""), ("cup/b.go", &kit)]), "none");
    assert_eq!(of(package, &[("cup/a.go", ""), ("cup/b.go", &kit), ("cup/c.go", &untyped)]), "cup/b.go []Kit");
    assert_eq!(of(package, &[("cup/a.go", ""), ("cup/b.go", &kit), ("cup/c.go", &fan)]), "none", "two that differ");
    assert_eq!(of(package, &[("cup/a.go", ""), ("squad/b.go", &kit)]), "none", "another directory");
}

#[test]
fn an_element_is_taken_as_the_code_takes_it() {
    let of = |hooks: &'static Hooks, stated: &str, written: &str, taken: Option<ElementUse>| {
        with_run(Given::of(hooks, stated, &[("a.ts", "")]), |cx| {
            let language = cx.run.language_of(cx.file_of("a.ts"));
            let found = cx.declared_element_in(language, cx.name(written), cx.file_of("a.ts"), taken).unwrap();
            found.map(|found| cx.run.texts.get(found.text).to_string())
        })
    };
    let kit = Some("Kit".to_string());
    assert_eq!(
        [of(&ELEMENTS, COLLECTIONS, " List<Kit> ", None), of(&ELEMENTS, COLLECTIONS, "chan Kit", Some(ElementUse::Received))],
        [kit.clone(), kit.clone()]
    );
    assert_eq!(
        [of(&ELEMENTS, COLLECTIONS, "List<Kit>", Some(ElementUse::Iterated)), of(&ELEMENTS, COLLECTIONS, "List<Kit>", Some(ElementUse::Dereferenced))],
        [kit.clone(), kit]
    );
    assert_eq!(
        [of(&ELEMENTS, COLLECTIONS, "List<Kit>", Some(ElementUse::Received)), of(&ELEMENTS, COLLECTIONS, "chan Kit", Some(ElementUse::Dereferenced))],
        [None, None]
    );
    assert_eq!([of(&Hooks::NONE, "", "List<Kit>", None), of(&ELEMENTS, COLLECTIONS, "List<>", None)], [None, None]);
}

#[test]
fn a_named_type_is_the_collection_that_it_is_declared_as() {
    let alias = list("collectionTypes", &[r#"{"name":"Kits","type":"List<Kit>","line":1}"#]);
    let of = |written: &str, taken: Option<ElementUse>| {
        with_run(Given::of(&ELEMENTS, COLLECTIONS, &[("a.ts", &alias)]), |cx| {
            let file = cx.file_of("a.ts");
            let found = cx.declared_element_in(cx.run.language_of(file), cx.name(written), file, taken).unwrap();
            found.map(|found| cx.run.texts.get(found.text).to_string())
        })
    };
    assert_eq!([of("Kits", None), of("*Kits", None)], [Some("Kit".into()), Some("Kit".into())]);
    assert_eq!([of("Fans", None), of("cup.Kits", None), of("Kits", Some(ElementUse::Iterated))], [None, None, None]);
}
