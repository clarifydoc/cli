use super::{having, holds, linked, or_miss, package, playing, Rule};
use crate::tests::{classes, fields, function, import, imports, list, BY_PATH, PATH_HOOKS};
use link_api::Hooks;
use model::{Confidence, SymbolLinkStrategy};

fn of(rule: Rule, stated: &str, own: &str, others: &[(&str, &str)]) -> String {
    let files: Vec<(&str, &str)> = [("a.scala", own)].into_iter().chain(others.iter().copied()).collect();
    linked(rule, (&PATH_HOOKS, stated, ""), "play", &files)
}

fn clock(line: u32) -> String {
    classes(&[having("Clock", line, &["tick"], "")])
}

#[test]
fn an_import_of_a_package_names_its_class() {
    let clock = package("league.time", &clock(20));
    let of = |target: &'static str, name: &str| {
        let rule: Rule = match target {
            "league.time.Clock" => |cx, site, parts| cx.packaged_type_member(site, cx.name("league.time.Clock"), parts),
            _ => |cx, site, parts| cx.packaged_type_member(site, cx.name("leagueClock"), parts),
        };
        of(rule, r#""importsDeclaredPackages":true"#, &playing(name, ""), &[("b.scala", &clock)])
    };
    assert_eq!(of("league.time.Clock", "Clock.tick"), "b Clock.tick:21 ImportFile Extracted");
    assert_eq!(of("league.time.Clock", "Clock.stop"), "none");
    assert_eq!([of("leagueClock", "Clock.tick"), of("league.time.Clock", "Kit.tick"), of("league.time.Clock", "Clock.hand.tick")], ["none"; 3]);
}

#[test]
fn an_alias_of_a_class_has_its_members() {
    let rule: Rule = |cx, site, parts| cx.aliased_class_member(site, parts[0], parts[1]);
    let aliases = holds(&[having("Clock", 20, &["tick"], "")], r#""typeAliases":[{"name":"Timer","type":"Clock"}]"#);
    assert_eq!(of(rule, "", &playing("Timer.tick", ""), &[("b.scala", &aliases)]), "b Clock.tick:21 ClassName Inferred");
    assert_eq!(of(rule, "", &playing("Clock.tick", ""), &[("b.scala", &aliases)]), "none", "it is no alias");
}

#[test]
fn a_class_is_built_bare_where_the_package_or_an_import_has_it() {
    let (home, own) = (package("home", &clock(20)), |package_of: &str, more: &str| package(package_of, &fields(&[&playing("Clock", ""), more])));
    let rule: Rule = |cx, site, _| {
        let built = cx.bare_constructed_class(site.file, site.symbol, site.name)?;
        built
            .map(|built| cx.make_link(site, (built.file, site.name, u32::from(built.is_abstract)), Confidence::Inferred, SymbolLinkStrategy::Constructor))
            .transpose()
    };
    let packages = r#""importsDeclaredPackages":true"#;
    let found = "b Clock:0 Constructor Inferred";
    assert_eq!(of(rule, packages, &own("home", ""), &[("b.scala", &home)]), found);
    assert_eq!(of(rule, packages, &own("away", ""), &[("b.scala", &home)]), "none", "of another package");
    assert_eq!(of(rule, "", &own("home", ""), &[("b.scala", &home)]), "none", "a nested class needs no owner here");
    assert_eq!(of(rule, packages, &playing("Clock", ""), &[("b.scala", &home)]), "none", "the caller states no package");
    let interface = package("home", &classes(&[having("Clock", 20, &[], r#""kind":"interface""#)]));
    assert_eq!(of(rule, packages, &own("home", ""), &[("b.scala", &interface)]), "b Clock:1 Constructor Inferred");
}

#[test]
fn a_file_has_the_class_that_its_compiler_makes() {
    let rule: Rule = |cx, site, parts| cx.compiled_name_member(site, parts);
    let rank = |more: &str| fields(&[&list("functions", &[function("rank", [3, 4], "")]), r#""facadeClass":"ClubsKt""#, more]);
    let (near, far) = (rank(""), rank(r#""projectId":"away""#));
    let own = playing("ClubsKt.rank", "");
    assert_eq!(of(rule, "", &own, &[("b.scala", &near)]), "b rank:3 ClassName Inferred");
    assert_eq!(of(rule, "", &own, &[("b.scala", &near), ("c.scala", &near)]), "none", "two parts declare it");
    assert_eq!(of(rule, "", &own, &[("b.scala", &far), ("c.scala", &near)]), "c rank:3 ClassName Inferred", "the caller's own sub-project first");
    assert_eq!(of(rule, "", &playing("ClubsKt.lose", ""), &[("b.scala", &near)]), "none");

    let holders = r#""classMemberHolders":["INSTANCE"]"#;
    let held = |more: &str| classes(&[having("Clock", 20, &["tick"], more)]);
    let of = |stated: &str, more: &str, name: &str| of(rule, stated, &playing(name, ""), &[("b.scala", &held(more))]);
    let found = "b Clock.tick:21 ClassName Inferred";
    assert_eq!([of(holders, "", "Clock.INSTANCE.tick"), of("", "", "Clock.INSTANCE.tick")], [found, "none"]);
    let named = r#""memberHolder":"Hands""#;
    assert_eq!([of(holders, named, "Clock.Hands.tick"), of(holders, named, "Clock.INSTANCE.tick")], [found, "none"], "the class names its own");
    assert_eq!(of(holders, r#""properties":[{"name":"INSTANCE"}]"#, "Clock.INSTANCE.tick"), "none", "a field of the class");
}

#[test]
fn the_namespace_of_the_caller_completes_a_path() {
    let rule: Rule = |cx, site, parts| cx.namespace_head_member(site, parts);
    let own = |package_of: &str, more: &str| package(package_of, &fields(&[&playing("time.Clock.tick", ""), more]));
    let clock = package("league.time", &clock(20));
    let found = "b Clock.tick:21 ClassName Inferred";
    let of = |own: &str| of(rule, r#""nestedPackageLookup":true"#, own, &[("b.scala", &clock)]);
    assert_eq!([of(&own("league.cup", "")), of(&own("away", ""))], [found, "none"]);
    assert_eq!(of(&own("away", &imports(&[import("league", r#""isNamespace":true"#)]))), found);
    assert_eq!(of(&own("away", &imports(&[import("league", "")]))), "none");
    assert_eq!(of(&own("league", r#""projectId":"away""#)), "none", "another sub-project");
    assert_eq!([of(&playing("Clock.tick", "")), of(&playing("Kit.tick", ""))], [found, "none"]);
}

#[test]
fn a_path_from_the_root_is_certain() {
    let rule: Rule = |cx, site, parts| cx.package_path_member(site, parts);
    let clock = package("league.time", &clock(20));
    let of = |stated: &str, own: &str| of(rule, stated, own, &[("b.scala", &clock)]);
    let packages = r#""importsDeclaredPackages":true"#;
    assert_eq!(of(packages, &playing("league.time.Clock.tick", "")), "b Clock.tick:21 DeepQualified Extracted");
    assert_eq!(of(packages, &playing("away.time.Clock.tick", "")), "none");
}

#[test]
fn a_package_holds_functions_and_classes() {
    let rule: Rule = |cx, site, parts| cx.package_path_leaf(site, parts);
    let takes = |count: usize| format!(r#""params":[{}]"#, vec![r#"{"name":"side"}"#; count].join(","));
    let league = |more: &str| package("league.time", &fields(&[&list("functions", &[function("whistle", [3, 4], &fields(&[&takes(1), more]))]), &clock(20)]));
    let own = |name: &str, more: &str| fields(&[&playing(name, more), r#""packageHeads":["league"]"#]);
    let of = |own: &str, others: &[(&str, &str)]| of(rule, r#""importsDeclaredPackages":true"#, own, others);
    let (one, call) = (league(""), own("league.time.whistle", r#""argCount":1"#));
    assert_eq!(of(&call, &[("b.scala", &one)]), "b whistle:3 DeepQualified Extracted");
    assert_eq!(of(&call, &[("b.scala", &one), ("c.scala", &one)]), "b whistle:3 DeepQualified Ambiguous");
    assert_eq!(of(&call, &[("tests/b.scala", &one)]), "none", "production code reaches no test");
    assert_eq!(of(&call, &[("b.scala", &league(r#""visibility":"private""#))]), "none");
    assert_eq!(of(&own("league.time.whistle", r#""argCount":3"#), &[("b.scala", &one)]), "none", "it takes no three");
    assert_eq!(of(&playing("league.time.whistle", ""), &[("b.scala", &one)]), "none", "the file binds the head");
    assert_eq!(of(&own("league.time.Clock", ""), &[("b.scala", &one)]), "none", "a class behind two packages is a member too");
    let field = classes(&[having("Kit", 1, &[], r#""properties":[{"name":"league"}]"#)]);
    assert_eq!(of(&call, &[("b.scala", &one), ("c.scala", &field)]), "none", "some class has a member of that name");

    let league = package("league", &clock(20));
    assert_eq!(of(&own("league.Clock", ""), &[("b.scala", &league)]), "b Clock:20 Constructor Extracted");
}

#[test]
fn a_nested_type_heads_a_path() {
    let of = |loaded: &str, name: &str, bases: &str| {
        let miss: Rule = |cx, site, parts| {
            let mut miss = false;
            let link = cx.nested_head_member(site, parts, &mut miss)?;
            or_miss(cx, site, link, miss)
        };
        let play = function("play", [2, 8], &crate::tests::calls(name, 5, ""));
        let club = crate::tests::class("Club", [1, 40], &[play], "");
        let own = classes(&[club, having("Club::Sizes", 20, &["width"], bases)]);
        linked(miss, (&Hooks::NONE, BY_PATH, loaded), "Club.play", &[("a.scala", &own)])
    };
    let bare = r#""nestedTypesScopeBare":true"#;
    assert_eq!(of(bare, "Sizes.width", ""), "a Club::Sizes.width:21 ClassName Inferred");
    assert_eq!(of("", "Sizes.width", ""), "none", "a nested type is in scope by its path alone");
    assert_eq!([of(bare, "Sizes.lose", ""), of(bare, "Sizes.lose", r#""extends":"Kit""#)], ["a miss:0 Direct Inferred", "none"]);
    assert_eq!(of(bare, "Kit.width", ""), "none");
}
