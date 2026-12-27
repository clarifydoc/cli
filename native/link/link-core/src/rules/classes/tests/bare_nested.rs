use super::{having, holds, linked, playing, Rule};
use crate::tests::{calls, class, classes, function};
use link_api::Hooks;

const BARE: &str = r#""nestedTypesScopeBare":true"#;
const NAMES: &str = r#""constructorNames":["init"],"typesSpanFiles":true"#;

fn built(files: &[(&str, &str)], caller: &str) -> String {
    let rule: Rule = |cx, site, _| cx.bare_nested_construction(site, cx.shape(site.name));
    linked(rule, (&Hooks::NONE, NAMES, BARE), caller, files)
}

/// `Match` on lines 1 to 40, whose method `show` calls `name` on line 5, with what it nests.
fn show(name: &str, of_method: &str, bases: &str) -> String {
    class("Match", [1, 40], &[function("show", [2, 8], &crate::tests::fields(&[&calls(name, 5, r#""argCount":1"#), of_method]))], bases)
}

fn constructor(line: u32, params: &str) -> String {
    function("init", [line; 2], &format!(r#""params":[{params}]"#))
}

fn nested(name: &str) -> String {
    class(name, [20, 28], &[constructor(21, r#"{"name":"side"}"#)], "")
}

const HEADER: &str = "a Match::Header.init:21 Constructor Inferred";

#[test]
fn a_nested_type_is_built_by_its_last_name_in_its_class() {
    let top = having("Header", 60, &["init"], "");
    let of = |name: &str, of_method: &str| built(&[("a.scala", &classes(&[show(name, of_method, ""), nested("Match::Header"), top.clone()]))], "Match.show");
    assert_eq!([of("Header", ""), of("Header.init", "")], [HEADER; 2]);
    assert_eq!([of("Header.open", ""), of("Badge", ""), of("header", "")], ["none"; 3]);
    assert_eq!(of("Header", r#""params":[{"name":"Header","type":"Kit"}]"#), "none", "a parameter has the name");
    assert_eq!(of("Header", r#""typeParameterNames":["Header"]"#), "none", "a type parameter has it");
    let plain = classes(&[show("Header", "", ""), class("Match::Header", [20, 28], &[], "")]);
    assert_eq!(built(&[("a.scala", &plain)], "Match.show"), "a Match::Header:20 Constructor Inferred", "it writes no constructor");
    let outside = holds(&[nested("Match::Header"), top.clone()], &playing("Header", ""));
    assert_eq!(built(&[("a.scala", &outside)], "play"), "none", "no class is around the call");
}

#[test]
fn a_function_of_the_class_is_nearer() {
    let with = |method: &str| {
        let show = function("show", [2, 8], &calls("Header", 5, ""));
        classes(&[class("Match", [1, 40], &[show, method.to_string()], ""), class("Match::Row", [30, 38], &[], ""), nested("Match::Header")])
    };
    assert_eq!(built(&[("a.scala", &with(&function("other", [10, 11], "")))], "Match.show"), HEADER);
    assert_eq!(built(&[("a.scala", &with(&function("Header", [4, 4], "")))], "Match.show"), "none", "the function itself declares it");
}

#[test]
fn a_type_that_a_base_nests_is_in_scope() {
    let cup = classes(&[show("Header", "", r#""extends":"League""#)]);
    let league = |more: &str| {
        let header = class("League::Header", [20, 28], &[constructor(21, r#"{"name":"side"}"#)], more);
        classes(&[class("League", [1, 40], &[], ""), header])
    };
    assert_eq!(built(&[("a.scala", &cup), ("b.scala", &league(""))], "Match.show"), "b League::Header.init:21 Constructor Inferred");
    assert_eq!(built(&[("a.scala", &cup), ("b.scala", &league(r#""markers":["private"]"#))], "Match.show"), "none");
    let aliases = |target: &str| {
        classes(&[
            class("League", [1, 40], &[], &format!(r#""memberTypeAliases":{{"Header":"{target}"}}"#)),
            having("Kit", 60, &["init"], ""),
            class("Other::Header", [70, 78], &[], ""),
        ])
    };
    assert_eq!(built(&[("a.scala", &cup), ("b.scala", &aliases("Kit"))], "Match.show"), "b Kit.init:61 Constructor Inferred", "it names the type so");
    assert_eq!(built(&[("a.scala", &cup), ("b.scala", &aliases("vendor.Kit"))], "Match.show"), "none", "it names a type of a library");
}

#[test]
fn an_extension_adds_the_constructor_that_fits() {
    let of = |params: &str, visibility: &str| {
        let extension = class("Match::Header", [1, 9], &[function("init", [3, 3], &format!(r#""params":[{params}]{visibility}"#))], r#""extension":true"#);
        let own = classes(&[show("Header", "", ""), class("Match::Header", [20, 28], &[constructor(21, "")], "")]);
        built(&[("a.scala", &own), ("b.scala", &classes(&[extension]))], "Match.show")
    };
    let one = r#"{"name":"rank"}"#;
    assert_eq!(of(one, ""), "b Match::Header.init:3 Constructor Inferred");
    assert_eq!(of("", ""), HEADER, "neither takes the call: the declaration's own");
    assert_eq!(of(one, r#","visibility":"private""#), HEADER);
}
