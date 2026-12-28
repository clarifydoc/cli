//! What the name of a type may mean where a call stands.

use super::*;
use crate::name_set::NameSet;
use crate::tail::overloads::CallSite;
use crate::tests::{call, class, classes, fields, function, functions, list, method, package, params, typed_with};
use link_api::CallHooks;
use std::rc::Rc;

const CLUB: &str = "src/club.go";

fn asked<T>(files: &[(&str, &str)], ask: impl FnOnce(&Picking) -> T) -> T {
    picking(stating("", files), ask)
}

fn at(line: u32) -> String {
    list("calls", &[call("pass", line, r#""argCount":1"#)])
}

fn site<'m>(picking: &Picking<'_, '_, 'm>, line: u32) -> Rc<CallSite<'m>> {
    picking.sites_at(picking.cx.file_of(CLUB), line, picking.cx.name("pass")).unwrap()[0].clone()
}

/// Which of these names are in the set.
fn among(picking: &Picking, names: &NameSet, asked: &str) -> String {
    asked.split(' ').filter(|name| names.has_text(&picking.cx.run.texts, name)).collect::<Vec<_>>().join(" ")
}

const PASSES: [[u32; 2]; 2] = [[91, 91], [92, 92]];

#[test]
fn a_call_sees_the_type_parameters_of_all_that_holds_it() {
    let own = |names: &str| format!(r#""typeParameterNames":[{names}]"#);
    let holds = fields(&[
        &functions(&[
            function("play", [2, 9], &fields(&[&at(5), &own(r#""P""#)])),
            function("inner", [6, 8], &fields(&[&at(7), &own(r#""I""#)])),
            function("rest", [11, 19], &at(12)),
            method("pass", PASSES[0][0]),
            method("pass", PASSES[1][0]),
        ]),
        &classes(&[
            class(
                "Cup",
                [21, 49],
                &[function("play", [22, 29], &fields(&[&at(23), &own(r#""M""#)])), function("rest", [31, 39], &at(32))],
                &fields(&[&own(r#""C""#), r#""extends":"League""#]),
            ),
            class(
                "Club",
                [51, 59],
                &[function("play", [52, 58], &fields(&[&at(53), r#""localTypes":[{"name":"lap","type":"int","line":55,"endLine":56}]"#]))],
                &own(r#""K""#),
            ),
        ]),
    ]);
    let above = classes(&[class("League", [1, 9], &[], &own(r#""L""#)), class("Unknown", [11, 19], &[], &own(r#""U""#))]);
    asked(&[(CLUB, &holds), ("src/league.go", &above)], |picking| {
        let seen = |line| among(picking, &picking.type_parameters_at(&site(picking, line)).unwrap(), "P I M C L K U");
        assert_eq!([5, 7, 12, 23, 32].map(seen), ["P", "P I", "", "M C L", "C L"]);
        // A caller some of whose locals the call does not see is another object: nothing is known of that.
        assert_eq!(seen(53), "");
    });
}

fn aliasing() -> String {
    let members = r#""memberTypeAliases":{"Rank":"int"}"#;
    fields(&[
        r#""tupleTypeAliases":["Pair"],"functionTypeAliases":["Action"],"otherTypeAliases":["Lap"]"#,
        &functions(&[
            function("play", [1, 9], &fields(&[&at(5), r#""typeParameterNames":["P"]"#])),
            method("pass", PASSES[0][0]),
            method("pass", PASSES[1][0]),
        ]),
        &classes(&[
            class(
                "League.Cup",
                [11, 19],
                &[function("play", [12, 14], &fields(&[&at(13), r#""typeParameterNames":["M"]"#]))],
                &fields(&[members, r#""typeParameterNames":["C"]"#]),
            ),
            class("League::Kit", [21, 29], &[], r#""typeParameters":["K"]"#),
            class("Shirt", [31, 39], &[], r#""extension":true"#),
            class("League.Cup.Rank", [41, 42], &[], ""),
            class("League.Goal", [43, 44], &[], ""),
        ]),
    ])
}

#[test]
fn the_names_of_a_project_are_those_of_its_aliases_its_classes_and_its_type_parameters() {
    asked(&[(CLUB, &aliasing())], |picking| {
        let aliases = picking.project_aliases().unwrap();
        assert_eq!(among(picking, &aliases.names, "Pair Action Lap Rank Cup P"), "Pair Action Lap Rank");
        assert_eq!(among(picking, &aliases.members, "League::Cup::Rank League.Cup.Rank Rank"), "League::Cup::Rank");
        let names = picking.project_type_names().unwrap();
        assert_eq!(among(picking, &names, "Pair Rank Cup Kit League::Kit Shirt P M C K Player"), "Pair Rank Cup Kit P M C K");
    });
}

#[test]
fn a_short_name_means_what_is_nested_in_what_holds_the_call() {
    asked(&[(CLUB, &aliasing())], |picking| {
        let aliases = picking.project_aliases().unwrap();
        let nested = |line, path: &str| picking.is_nested_around(&site(picking, line), &aliases, path).unwrap();
        // An alias of the class goes before a class of the name.
        assert_eq!(["Kit", "Cup", "Goal", "Rank", "Player"].map(|path| nested(13, path)), [true, true, true, false, false]);
        assert_eq!(["Kit", "League::Kit"].map(|path| nested(5, path)), [false, false]);
    });
}

#[test]
fn a_type_is_declared_for_a_call_that_can_mean_it() {
    let source = fields(&[
        &functions(&[function("play", [1, 9], &at(5)), method("pass", PASSES[0][0]), method("pass", PASSES[1][0])]),
        &classes(&[class("Own", [11, 12], &[], r#""markers":["private"]"#)]),
    ]);
    let other = classes(&[
        class("League.Cup", [1, 2], &[], ""),
        class("Hidden", [3, 4], &[], r#""markers":["private"]"#),
        class("Part", [5, 6], &[], r#""extension":true"#),
    ]);
    let far = fields(&[r#""projectId":"other""#, &classes(&[class("Far", [1, 2], &[], "")])]);
    let files = [(CLUB, source.as_str()), ("src/league.go", other.as_str()), ("far/league.go", far.as_str())];
    let declared = |given: Given| {
        picking(given, |picking| {
            let site = site(picking, 5);
            ["Own", "League::Cup", "League.Cup", "Cup", "Hidden", "Part", "Far", "Player"].map(|path| picking.declared_for(&site, path).unwrap())
        })
    };
    assert_eq!(declared(stating("", &files)), [true, true, false, false, false, false, false, false]);
    // Where an import names a package, one of another package that the file does not import is out of sight.
    let named = |name: &str, holds: &str| fields(&[&package(name), holds]);
    let [own, league] = [named("club", &source), named("league", &other)];
    let packages = Given { language: "java", stated: r#""importsNamePackages":true"#, ..stating("", &[]) };
    let files = [(CLUB, own.as_str()), ("src/league.go", league.as_str())];
    assert_eq!(declared(Given { files: &files, ..packages })[..2], [true, false]);
}

#[test]
fn a_call_that_passes_no_type_is_refused_nothing() {
    let holds = functions(&[function("play", [1, 9], &at(5)), method("pass", PASSES[0][0]), method("pass", PASSES[1][0])]);
    asked(&[(CLUB, &holds)], |picking| {
        let group = picking.group(picking.cx.file_of(CLUB), picking.cx.name("pass")).unwrap();
        assert!(!picking.refuses_type_argument(group[0], &site(picking, 5), &group, link_on(picking, 5, "pass")).unwrap());
    });
}

/// Refuses another declared type than the one that is written, unless one of the two may stand for any.
const REFUSING: Hooks = Hooks {
    calls: &CallHooks {
        refuses_argument: Some(|kind, written, sight| {
            let names = [kind, written].map(|of| of.trim_end_matches(".Type"));
            Some(names[0] != names[1] && names.iter().all(|name| !(sight.open)(name) && (sight.declared)(name)))
        }),
        ..TYPE_KEYS
    },
    ..Hooks::NONE
};

/// Whether each of the two overloads, which take a type as a value, refuses the kind that a call passes.
fn refusing(kind: &str, takes: [&str; 2], caller: &str, more: &str) -> [bool; 2] {
    let passes = list("calls", &[call("pass", 5, &format!(r#""argCount":1,"argKinds":["{kind}"]"#))]);
    let taking = |line: u32, of: &str| function("pass", [line, line], &params(&[typed_with("kit", of, r#""argumentLabel":"_""#)]));
    let holds = fields(&[
        &functions(&[function("play", [1, 9], &fields(&[&passes, caller])), taking(91, takes[0]), taking(92, takes[1])]),
        &classes(&[class("Kit", [11, 12], &[], ""), class("Cup", [13, 14], &[], "")]),
        more,
    ]);
    let loaded = r#""calls":{"has":{"overloadTypeKey":true,"refusesArgument":true}}"#;
    picking(Given { hooks: &REFUSING, stated: r#""bindingLabels":true"#, ..stating(loaded, &[(CLUB, &holds)]) }, |picking| {
        let group = picking.group(picking.cx.file_of(CLUB), picking.cx.name("pass")).unwrap();
        let link = link_on(picking, 5, "pass");
        [group[0], group[1]].map(|one| picking.refuses_type_argument(one, &site(picking, 5), &group, link).unwrap())
    })
}

#[test]
fn a_type_that_is_passed_as_a_value_is_refused_where_another_one_is_taken() {
    let takes = ["Kit.Type", "Cup.Type"];
    assert_eq!(refusing("Kit.Type", takes, "", ""), [false, true]);
    // What is no type, one that the project does not declare, and a parameter that states none are left alone.
    assert_eq!(refusing("Kit", takes, "", ""), [false, false]);
    assert_eq!(refusing("Lib.Type", takes, "", ""), [false, false]);
    assert_eq!(refusing("Kit.Type", ["Lib.Type", ""], "", ""), [false, false]);
    // A type parameter that the call sees, or an alias, stands for any type.
    assert_eq!(refusing("Kit.Type", takes, r#""typeParameterNames":["Kit"]"#, ""), [false, false]);
    assert_eq!(refusing("Kit.Type", takes, "", r#""otherTypeAliases":["Cup"]"#), [false, false]);
}
