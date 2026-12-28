use super::other_file::{said, step};
use super::*;
use crate::tests::{with_shared, BY_PATH, PATH_HOOKS};
use std::ops::ControlFlow::Break;

const ONE_FAMILY: &str = r#""languageOfExtension":{".ts":"typescript"},"familyOfExtension":{"ts":"js"}"#;

/// What the end of the rules makes of the one call of `play` in `club.ts`, where nothing is found for it. `play` and the file
/// hold more, and there are other files.
fn end(stated: &str, (name, call): (&str, &str), play: &str, club: &str, more: &[(&str, &str)]) -> Res<String> {
    let play = function("play", [1, 9], &fields(&[&calls(name, 5, call), play]));
    let club = club.replace("[PLAY]", &play);
    let files: Vec<(&str, &str)> = [("club.ts", club.as_str())].into_iter().chain(more.iter().copied()).collect();
    with_shared(
        ONE_FAMILY,
        Given::of(&PATH_HOOKS, stated, &files),
        |_, _| (),
        |cx| step(cx, |cx, site, asked, found| cx.end(site, asked, found).map(Break), |_, _| ()),
    )
}

const PLAY: &str = r#""functions":[[PLAY]]"#;

#[test]
fn a_type_argument_is_the_only_class_of_the_name() {
    let kit = list("classes", &[class("Kit", [3, 9], &[], "")]);
    let of = |name: &str, more: &[(&str, &str)]| end("", (name, ""), "", PLAY, more);
    let one = [("kit.ts", kit.as_str())];
    let is = said("kit.ts Kit:3 TypeArgument Inferred");
    for name in ["bag.set<Kit>", "bag.set< Kit >", "bag.set<league.Kit>", "set<Kit[]>", "set<Kit, Shirt>"] {
        assert_eq!(of(name, &one), is, "{name}");
    }
    for name in ["bag.set", "bag.set<Shirt>", "bag.set<play>", "bag.set<league.Shirt>", "bag.set<Kit.Shirt>", "bag.set<'Kit'>", "bag.set<>"] {
        assert_eq!(of(name, &one), said("none"), "{name}");
    }
    assert_eq!(of("bag.set<Kit>", &[one[0], ("shirt.ts", &kit)]), said("none"), "two classes have the name");
}

#[test]
fn a_type_argument_that_is_constructed_ends_at_the_constructor() {
    let kit = list("classes", &[class("Kit", [3, 9], &[function("constructor", [4, 5], "")], "")]);
    assert_eq!(end("", ("bag.set<Kit>", ""), "", PLAY, &[("kit.ts", &kit)]), said("kit.ts Kit.constructor:4 TypeArgument Inferred"));
}

#[test]
fn a_bare_type_argument_of_a_library_is_the_librarys() {
    let kit = list("classes", &[class("Kit", [3, 9], &[], "")]);
    let of = |stated: &str, name: &str| end(stated, (name, ""), "", PLAY, &[("kit.ts", &kit)]);
    let is = said("kit.ts Kit:3 TypeArgument Inferred");
    let reached = &fields(&[BY_PATH, r#""typesOnlyThroughImports":true"#]);
    assert_eq!([of("", "bag.set<Kit>"), of(reached, "bag.set<Kit>")], [is.clone(), said("none")], "no import of the file leads to it");
    assert_eq!(of(reached, "bag.set<league.Kit>"), is, "the path says whose it is");
}

/// `warmup` is what the imported `makeWarmup` gave, for a call in `club.ts`.
fn made(name: &str, call: &str, local: &str, club: &str) -> Res<String> {
    let make = list("functions", &[function("makeWarmup", [30, 39], "")]);
    let imports = r#""imports":[{"source":"kit.ts","specifiers":["makeWarmup"]}]"#;
    let club = fields(&[club, imports]);
    end(BY_PATH, (name, call), local, &club, &[("kit.ts", &make)])
}

#[test]
fn a_local_that_a_factory_made_reaches_the_factory() {
    let local = r#""localTypes":[{"name":"warmup","type":"","from":"makeWarmup({})"}]"#;
    let with_member = r#""functions":[[PLAY],{"name":"warmup.run","line":11,"endLine":12}]"#;
    assert_eq!(made("warmup", "", local, with_member), said("kit.ts makeWarmup:30 FactoryVia Inferred"));
    assert_eq!(made("warmup", "", local, PLAY), said("none"), "nothing says that it is called");
    assert_eq!(made("warmup", r#""member":"run""#, local, with_member), said("none"));
    assert_eq!(made("warmup", r#""via":"kit""#, local, with_member), said("none"), "the call says itself what made it");
    assert_eq!(made("warmup", "", &local.replace("makeWarmup", "makeCup"), with_member), said("none"), "nothing imports that");
    assert_eq!(made("warmup.run", "", local, with_member), said("none"));
}

/// The link of the one call of `name` by all the rules, as it is told.
fn whole(stated: &str, name: &str, club: &str, more: &[(&str, &str)], caller: &str) -> Res<String> {
    let club = club.replace("[PLAY]", &function("play", [1, 9], &calls(name, 5, "")));
    let files: Vec<(&str, &str)> = [("club.ts", club.as_str())].into_iter().chain(more.iter().copied()).collect();
    with_shared(
        ONE_FAMILY,
        Given::of(&PATH_HOOKS, stated, &files),
        |_, _| (),
        |cx| {
            let link = cx.resolve_call_to_definition_body(cx.site("club.ts", caller, 5))?;
            Ok(link.map_or("none".to_owned(), |link| {
                format!(
                    "{} {}:{} {:?} {:?}",
                    cx.run.path(link.target_file),
                    cx.run.texts.get(link.target_symbol),
                    link.target_line,
                    link.strategy,
                    link.confidence
                )
            }))
        },
    )
}

#[test]
fn an_export_that_a_factory_made_reaches_the_factory() {
    let make = list("functions", &[function("makeWarmup", [30, 39], "")]);
    let of = |functions: &str, factory: &str, classes: &str| {
        let club = fields(&[
            &format!(r#""functions":[[PLAY]{functions}]"#),
            r#""imports":[{"source":"kit.ts","specifiers":["makeWarmup"]}]"#,
            &format!(r#""exports":[{{"name":"warmup","kind":"variable","line":11{factory}}}]"#),
            classes,
        ]);
        whole(BY_PATH, "warmup", &club, &[("kit.ts", &make)], "play")
    };
    let member = r#",{"name":"warmup.run","line":11,"endLine":12}"#;
    let factory = r#","factoryOf":"makeWarmup""#;
    let itself = said("club.ts warmup:11 Direct Some(Extracted)");
    assert_eq!(of(member, factory, ""), said("kit.ts makeWarmup:30 FactoryVia Some(Inferred)"));
    assert_eq!(of(member, "", ""), itself);
    assert_eq!(of(member, r#","factoryOf":"makeCup""#, ""), itself, "nothing imports that");
    assert_eq!(of(r#",{"name":"warmup","line":11,"endLine":12}"#, factory, ""), itself, "it is a function");
    assert_eq!(of(member, factory, r#""classes":[{"name":"warmup","line":11,"endLine":12,"methods":[]}]"#), itself, "it is a class");
}

#[test]
fn a_function_that_an_unseen_base_may_hide_is_a_guess() {
    let of = |extends: &str, stated: &str, beside: &str| {
        let own = class("Club", [1, 9], &[function("run", [2, 6], &calls("warm", 5, ""))], extends);
        let club = format!(r#"{},"classes":[{own}{beside}]"#, list("functions", &[function("warm", [20, 21], "")]));
        whole(stated, "", &club, &[("team.ts", &list("classes", &[class("Team", [1, 9], &[], "")]))], "Club.run")
    };
    let [sure, guess] = ["Extracted", "Inferred"].map(|sure| said(&format!("club.ts warm:20 Direct Some({sure})")));
    let unseen = r#""extends":"Rival""#;
    assert_eq!([of("", "", ""), of(unseen, "", ""), of(r#""extends":"Team""#, "", "")], [sure.clone(), guess, sure.clone()]);
    assert_eq!(of(unseen, r#""explicitSelfMembers":true"#, ""), sure, "a bare name is no member there");
    assert_eq!(of(unseen, "", r#",{"name":"warm","line":20,"endLine":21,"methods":[]}"#), sure, "a class is made by its name");
}

#[test]
fn a_rule_that_knows_the_class_of_a_bare_name_says_whose_base_it_is() {
    let of = |owner: Option<&str>| {
        let club = fields(&[
            &list("functions", &[function("play", [1, 9], &calls("warm", 5, "")), function("warm", [20, 21], "")]),
            &list("classes", &[class("Club", [30, 39], &[], r#""extends":"Rival""#)]),
        ]);
        with_run(Given::of(&PATH_HOOKS, "", &[("club.ts", &club)]), |cx| {
            let change = |cx: Cx, found: &mut Found| {
                found.def = cx.tables.symbols.get(found.file, cx.name("warm")).copied();
                found.owner_class = owner.map(|owner| cx.name(owner));
            };
            step(cx, |cx, site, asked, found| cx.end(site, asked, found).map(Break), change)
        })
    };
    let [sure, guess] = ["Extracted", "Inferred"].map(|sure| said(&format!("club.ts warm:20 Direct {sure}")));
    assert_eq!([of(None), of(Some("Club"))], [sure, guess]);
}
