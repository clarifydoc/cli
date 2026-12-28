use super::*;
use crate::tests::{import, import_within, imports, renaming, BY_PATH, PATH_HOOKS};
use link_api::Hooks;

type Rule = for<'r, 'm> fn(Cx<'r, 'm>, Site<'m>, &Asked<'m>, Found) -> Res<Step<Found>>;

/// What the step says of the one call of `play` in the first file, where nothing is found yet: `on` with what it found where a
/// later rule goes on, `none` for no link, else the link with its strategy and the class that it says it is called on.
pub(super) fn step(cx: Cx, rule: Rule, change: impl FnOnce(Cx, &mut Found)) -> Res<String> {
    step_at(cx, cx.site(cx.run.path(cx.run.files()[0].file_path), "play", 5), rule, change)
}

pub(super) fn step_at<'r, 'm>(cx: Cx<'r, 'm>, site: Site<'m>, rule: Rule, change: impl FnOnce(Cx, &mut Found)) -> Res<String> {
    let ControlFlow::Continue(asked) = cx.asked(site)? else { panic!("the form of the name says it") };
    let mut found = Found {
        file: site.file,
        def: None,
        strategy: SymbolLinkStrategy::Direct,
        exported: None,
        renamed_there: false,
        owner_class: None,
        other_refused: false,
        bound_name: None,
        bound_default: false,
        lacked: None,
    };
    change(cx, &mut found);
    let text = |text: Text| cx.run.texts.get(text).to_string();
    Ok(match rule(cx, site, &asked, found)? {
        ControlFlow::Continue(Found { def: None, .. }) => "on".to_string(),
        ControlFlow::Continue(Found { def: Some(def), file, strategy, .. }) => {
            format!("on {} {}:{} {strategy:?}", cx.run.path(file), text(def.name), def.line)
        }
        ControlFlow::Break(None) => "none".to_string(),
        ControlFlow::Break(Some(link)) => {
            let on = link.via_type.map(|class| format!(" on {}", text(class))).unwrap_or_default();
            let confidence = link.confidence.expect("the step says it");
            format!("{} {}:{} {:?} {confidence:?}{on}", cx.run.path(link.target_file), text(link.target_symbol), link.target_line, link.strategy)
        }
    })
}

/// What `play` of `a.ts` holds: the one call of `name`, with the imports of the file.
pub(super) fn playing(name: &str, call: &str, rows: &[String]) -> String {
    fields(&[&list("functions", &[function("play", [4, 9], &calls(name, 5, call))]), &imports(rows)])
}

pub(super) fn said(said: &str) -> Res<String> {
    Ok(said.to_owned())
}

type Change = fn(Cx, &mut Found);
const AS_IT_IS: Change = |_, _| {};
const TO_KIT: &str = r#""kind":"cross-file","target":"kit.ts""#;
const REBOUND: &str = r#""kind":"cross-file","target":"kit.ts","receiverRebound":true"#;

/// What `name` finds in `kit.ts`: `Kit`, which extends `Cloth` of another file, `Shirt`, and `Sock` and `Glove` that both
/// have a `pair`.
fn in_kit(called: (&str, &str), bound: &str, more: &str, change: Change) -> Res<String> {
    in_kit_by(called, &[import("kit.ts", bound)], more, change)
}

fn in_kit_by((name, call): (&str, &str), rows: &[String], more: &str, change: Change) -> Res<String> {
    let members = [
        class("Kit", [1, 9], &[function("wear", [2, 3], "")], r#""extends":"Cloth""#),
        class("Shirt", [11, 19], &[function("fold", [12, 13], "")], ""),
        class("Sock", [21, 29], &[function("pair", [22, 23], "")], ""),
        class("Glove", [31, 39], &[function("pair", [32, 33], "")], ""),
    ];
    let kit = fields(&[
        &list("functions", &[function("wash", [50, 51], "")]),
        &list("classes", &members),
        &imports(&[import("cloth.ts", r#""specifiers":["Cloth"]"#)]),
        more,
    ]);
    let cloth = holding(&[&function("dry", [30, 31], "")], &[&class("Cloth", [1, 9], &[function("rinse", [4, 5], "")], "")], "");
    let play = playing(name, call, rows);
    with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &play), ("kit.ts", &kit), ("cloth.ts", &cloth)]), |cx| {
        let rule: Rule = |cx, site, asked, found| cx.in_the_other_file(site, asked, found);
        step(cx, rule, |cx, found| {
            found.file = cx.file_of("kit.ts");
            change(cx, found);
        })
    })
}

const KIT: &str = r#""specifiers":["Kit"]"#;

#[test]
fn only_a_dotted_name_that_leads_to_another_file_is_looked_up_there() {
    let of = |name: &str, call: &str| in_kit((name, call), KIT, "", AS_IT_IS);
    assert_eq!([of("Kit.wear", ""), of("wear", TO_KIT)], [said("on"), said("on")]);
    assert_eq!(of("Kit.wear", TO_KIT), said("on kit.ts Kit.wear:2 DeepQualified"));
    assert_eq!(of("Kit.wash", TO_KIT), said("on kit.ts wash:50 DeepQualified"));
    assert_eq!(of("Kit.lost", TO_KIT), said("on"));
}

#[test]
fn a_member_that_another_class_of_the_file_has_is_not_taken_for_that_of_the_class_that_is_written() {
    assert_eq!(in_kit(("Kit.fold", TO_KIT), KIT, "", AS_IT_IS), said("on"));
    assert_eq!(in_kit(("Kit.fold", REBOUND), KIT, "", AS_IT_IS), said("on kit.ts Shirt.fold:12 DeepQualified"), "the head is another value by then");
    let module = r#""specifiers":["Kit"],"isNamespace":true"#;
    assert_eq!(in_kit(("Kit.fold", TO_KIT), module, "", AS_IT_IS), said("on kit.ts Shirt.fold:12 DeepQualified"), "it writes the module and no class");
}

#[test]
fn a_member_that_the_file_lacks_can_be_inherited() {
    let rinse = "cloth.ts Cloth.rinse:4 Inheritance Inferred on Kit";
    let of = |name: &str, bound: &str, more: &str, change: Change| in_kit((name, TO_KIT), bound, more, change);
    assert_eq!(of("Kit.rinse", KIT, "", AS_IT_IS), said(rinse));
    assert_eq!(of("Gear.rinse", r#""specifiers":["Gear"],"aliases":{"Gear":"Kit"}"#, "", AS_IT_IS), said(rinse));
    assert_eq!(of("gear.rinse", r#""specifiers":["gear"]"#, "", AS_IT_IS), said("on"), "no class is called like that");
    assert_eq!(of("gear.rinse", r#""specifiers":["gear"]"#, "", |cx, found| found.bound_name = Some(cx.name("Kit"))), said(rinse));
    let guess = r#""kind":"cross-file","target":"kit.ts","confidence":"AMBIGUOUS""#;
    assert_eq!(in_kit(("Kit.rinse", guess), KIT, "", AS_IT_IS), said("cloth.ts Cloth.rinse:4 Inheritance Ambiguous on Kit"));
}

#[test]
fn the_default_of_a_module_can_be_an_instance_of_a_class() {
    let instance = |of: &str| format!(r#""exports":[{{"name":"default","kind":"default","line":60,"instanceOf":"{of}"}}]"#);
    let default = r#""specifiers":["gear"],"isDefault":true"#;
    let of = |bound: &str, class: &str, change: Change| in_kit(("gear.rinse", TO_KIT), bound, &instance(class), change);
    let rinse = said("cloth.ts Cloth.rinse:4 Inheritance Inferred on Kit");
    assert_eq!(of(default, "Kit", AS_IT_IS), rinse);
    assert_eq!(of(default, "Lost", AS_IT_IS), said("on"), "the class is of another file");
    let named = r#""specifiers":["gear"]"#;
    assert_eq!([of(named, "Kit", AS_IT_IS), of(named, "Kit", |_, found| found.bound_default = true)], [said("on"), rinse]);
}

#[test]
fn a_longer_path_is_followed_from_a_head_that_is_bound() {
    let of = |name: &str, bound: &str| in_kit((name, REBOUND), bound, "", AS_IT_IS);
    let league = r#""specifiers":["league"]"#;
    assert_eq!(of("league.Kit.wear", league), said("on kit.ts Kit.wear:2 DeepQualified"));
    assert_eq!(of("league.lost.wear", league), said("on kit.ts Kit.wear:2 DeepQualified"), "no class is written");
    assert_eq!([of("league.lost.pair", league), of("league.Glove.of().pair", league)], [said("on"), said("on kit.ts Glove.pair:32 DeepQualified")]);
    assert_eq!(of("league.lost.wash", KIT), said("on kit.ts wash:50 DeepQualified"));
    // The file is a guess from the head: no member is found by the leaf, nor by the end of the path alone.
    assert_eq!([of("league.lost.wear", KIT), of("league.Kit.wear", KIT)], [said("on"), said("on kit.ts Kit.wear:2 DeepQualified")]);
    assert_eq!(of("league.lost.lost", KIT), said("on"));
}

#[test]
fn the_class_that_the_path_ends_with_gives_its_own_member() {
    let given = |name: &str, line: u32| function(name, [line, line], "");
    let two = [class("Kit", [1, 9], &[given("make", 2), given("Shirt", 3)], ""), class("Shirt", [11, 19], &[given("make", 12)], "")];
    let kit = holding(&[&given("make", 30)], &[&two[0], &two[1]], "");
    let of = |path: &str, bound: &str| {
        let play = playing(path, REBOUND, &[import("kit.ts", bound)]);
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &play), ("kit.ts", &kit)]), |cx| {
            step(cx, |cx, site, asked, found| cx.in_the_other_file(site, asked, found), |cx, found| found.file = cx.file_of("kit.ts"))
        })
    };
    let league = r#""specifiers":["league"]"#;
    assert_eq!(of("league.Shirt.of().make", league), said("on kit.ts Shirt.make:12 DeepQualified"));
    assert_eq!(of("league.lost.make", league), said("on kit.ts make:30 DeepQualified"));
    assert_eq!(of("league.Shirt.of().make", KIT), said("on kit.ts make:30 DeepQualified"), "the file is a guess from the head");
}

#[test]
fn of_a_class_that_the_file_declares_twice_the_path_names_one() {
    let twice = |path: &str| {
        let kit = |[line, end]: [u32; 2]| class("Kit", [line, end], &[function("wear", [line + 1, line + 2], "")], "");
        let cup = class("Cup", [1, 10], &[], "");
        let kit = holding(&[], &[&cup, &kit([2, 9]), &kit([11, 19])], "");
        let play = playing(path, REBOUND, &[import("kit.ts", KIT)]);
        with_run(Given::of(&PATH_HOOKS, &fields(&[BY_PATH, r#""lexicalClassRanges":true"#]), &[("a.ts", &play), ("kit.ts", &kit)]), |cx| {
            step(cx, |cx, site, asked, found| cx.in_the_other_file(site, asked, found), |cx, found| found.file = cx.file_of("kit.ts"))
        })
    };
    assert_eq!([twice("Kit.wear"), twice("Cup.Kit.wear")], [said("on kit.ts Kit.wear:12 DeepQualified"), said("on kit.ts Kit.wear:3 DeepQualified")]);
    assert_eq!(twice("Kit[0].wear"), said("on kit.ts Kit.wear:3 DeepQualified"), "that is no path");
}

#[test]
fn a_name_that_the_file_passes_on_is_the_definition_it_leads_to() {
    let gives = r#""exports":[{"name":"dry","kind":"re-export","line":60,"source":"cloth.ts"}]"#;
    assert_eq!(in_kit(("kit.dry", TO_KIT), r#""specifiers":["kit"],"isNamespace":true"#, gives, AS_IT_IS), said("on cloth.ts dry:30 DeepQualified"));
}

#[test]
fn a_function_that_a_package_hands_on_has_no_functions_of_its_file() {
    static PACKAGES: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(source)), ..PATH_HOOKS };
    let with_rows = |head: &str, rows: &[String], stated: &str, index: &str| {
        let kit = holding(&[&function("kit", [1, 2], ""), &function("wash", [4, 5], "")], &[], "");
        let play = playing(&format!("{head}.wash"), TO_KIT, rows);
        let stated = fields(&[r#""has":{"importedFile":true,"resolveImport":true},"directoryIndexStems":["index"]"#, stated]);
        with_run(Given::of(&PACKAGES, &stated, &[("a.ts", &play), ("kit.ts", &kit), ("index.ts", index)]), |cx| {
            step(cx, |cx, site, asked, found| cx.in_the_other_file(site, asked, found), |cx, found| found.file = cx.file_of("kit.ts"))
        })
    };
    let with = |head: &str, stated: &str, index: &str| with_rows(head, &[import("kit.ts", &format!(r#""specifiers":["{head}"]"#))], stated, index);
    let (members, wash) = (r#""submodulesAreMembers":true"#, said("on kit.ts wash:4 DeepQualified"));
    let hands_on = imports(&[import("kit.ts", r#""specifiers":["kit"]"#)]);
    assert_eq!(with("kit", members, &hands_on), said("on"));
    assert_eq!([with("kit", members, ""), with("gear", members, &hands_on), with("kit", "", &hands_on)], [wash.clone(), wash.clone(), wash]);
    let another = [import("kit.ts", r#""specifiers":["kit"],"aliases":{"kit":"shirt"}"#), renaming("cup.ts", "kit")];
    assert_eq!(with_rows("kit", &another, members, &hands_on), said("on kit.ts wash:4 DeepQualified"), "the function renames it, and it is `shirt` here");
}

#[test]
fn a_head_that_only_other_functions_import_is_bound_by_none() {
    let of = |rows: &[String]| in_kit_by(("league.lost.wear", REBOUND), rows, "", AS_IT_IS);
    let rows = [renaming("cup.ts", "league"), import_within([30, 40], "cup.ts", r#""specifiers":["league"]"#)];
    assert_eq!([of(&rows), of(&rows[..1])], [said("on"), said("on kit.ts Kit.wear:2 DeepQualified")], "the caller renames it");
}

#[test]
fn the_class_that_a_head_names_is_told_by_the_import_that_binds_it() {
    let rows = [import("kit.ts", r#""specifiers":["Kit"],"aliases":{"Kit":"Shirt"}"#), renaming("kit.ts", "Kit")];
    assert_eq!(in_kit_by(("Kit.rinse", TO_KIT), &rows, "", AS_IT_IS), said("on"), "`Shirt` inherits nothing");
    assert_eq!(in_kit_by(("Kit.rinse", TO_KIT), &rows[1..], "", AS_IT_IS), said("cloth.ts Cloth.rinse:4 Inheritance Inferred on Kit"));
}
