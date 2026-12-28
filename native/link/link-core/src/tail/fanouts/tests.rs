//! The steps as they run, over a few small files.

use super::targets::Stated;
use super::*;
use crate::classes::Hit;
use crate::tail::{LinkId, Links, Tail};
use crate::tests::{class, classes, fields, function, method, params, typed, typed_with, with_run, Given, TYPE_KEYS};
use crate::{Cx, Link, Made, Res};
use link_api::Hooks;
use model::{SymbolLinkRelation, SymbolLinkStrategy};

const HOOKS: Hooks = Hooks { calls: &TYPE_KEYS, ..Hooks::NONE };

/// The class and its parts may overload a method, and the types of the parameters are held against each other.
const OVERLOADS: [&str; 2] = [r#""overloadedMembers":true"#, r#""calls":{"has":{"overloadTypeKey":true}}"#];

/// A class has one body for a name.
const ONE_BODY: [&str; 2] = ["", r#""calls":{"noOverloads":true}"#];

fn given<'a>([stated, loaded]: [&'a str; 2], files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language: "java", hooks: &HOOKS, stated, loaded, files, ..Given::default() }
}

/// The links of a list, each as `Squad.sign:2 > Club.sign:12`.
fn shown(tail: &Tail, links: &[LinkId]) -> Vec<String> {
    let texts = &tail.cx.run.texts;
    let one = |link: &Link| format!("{}:{} > {}:{}", texts.get(link.source_symbol), link.source_line, texts.get(link.target_symbol), link.target_line);
    links.iter().map(|link| one(tail.links.get(*link))).collect()
}

/// The links that the interfaces of the one file have to what implements them.
fn fanned(facts: [&str; 2], file: &str) -> Vec<String> {
    of_files(facts, &[("league/Club.java", file)])
}

fn of_files(facts: [&str; 2], files: &[(&str, &str)]) -> Vec<String> {
    let step = |tail: &mut Tail| interface_fanout(tail).map(|()| tail.fanout.clone());
    ran(facts, files, step)
}

/// The links from the abstract methods.
fn overridden(facts: [&str; 2], files: &[(&str, &str)]) -> Vec<String> {
    ran(facts, files, |tail| abstract_fanout(tail).map(|()| tail.overrides.clone()))
}

fn ran(facts: [&str; 2], files: &[(&str, &str)], step: impl FnOnce(&mut Tail) -> Res<Vec<LinkId>>) -> Vec<String> {
    with_run(given(facts, files), |cx| {
        let mut tail = Tail::new(cx, Links::default());
        let made = step(&mut tail).unwrap();
        assert!(tail.links.is_empty(), "the links stand beside the list");
        shown(&tail, &made)
    })
}

/// A method on the line with one parameter for each type.
fn sign(line: u32, types: &[&str]) -> String {
    function("sign", [line, line], &taking(types))
}

fn taking(types: &[&str]) -> String {
    params(&types.iter().map(|of| typed("player", of)).collect::<Vec<_>>())
}

const INTERFACE: &str = r#""kind":"interface""#;

fn interface(name: &str, line: u32, methods: &[String], more: &str) -> String {
    class(name, [line, line + 8], methods, &fields(&[INTERFACE, more]))
}

fn squad() -> String {
    interface("Squad", 1, &[sign(2, &["Player"])], "")
}

const IS_SQUAD: &str = r#""implements":["Squad"]"#;

#[test]
fn a_method_of_an_interface_is_linked_to_that_of_each_class() {
    let file = classes(&[squad(), class("Club", [11, 19], &[sign(12, &["Player"])], IS_SQUAD), class("Academy", [21, 29], &[sign(22, &["Player"])], IS_SQUAD)]);
    assert_eq!(fanned(["", ""], &file), ["Squad.sign:2 > Club.sign:12", "Squad.sign:2 > Academy.sign:22"]);
    with_run(given(["", ""], &[("league/Club.java", &file)]), |cx| {
        let mut tail = Tail::new(cx, Links::default());
        interface_fanout(&mut tail).unwrap();
        let Made { link, call } = tail.links.made(tail.fanout[0]);
        assert_eq!((link.strategy, link.relation), (SymbolLinkStrategy::InterfaceFanout, SymbolLinkRelation::Implements));
        assert!(link.navigational && !link.chosen && !link.declared && call.is_none());
    });
}

#[test]
fn of_the_overloads_of_a_class_the_one_with_the_parameters_is_linked() {
    let file = |own: &[String], stated: &[String]| classes(&[interface("Squad", 1, stated, ""), class("Club", [11, 19], own, IS_SQUAD)]);
    let (player, coach) = (|line| sign(line, &["Player"]), |line| sign(line, &["Coach"]));
    assert_eq!(fanned(OVERLOADS, &file(&[coach(12), player(13)], &[player(2)])), ["Squad.sign:2 > Club.sign:13"]);
    let both = file(&[coach(12), player(13)], &[player(2), coach(3)]);
    assert_eq!(fanned(OVERLOADS, &both), ["Squad.sign:2 > Club.sign:13", "Squad.sign:3 > Club.sign:12"]);
    assert_eq!(fanned(OVERLOADS, &file(&[sign(12, &["Player", "Fee"])], &[player(2)])), [""; 0], "it takes another number");
    assert_eq!(fanned(["", OVERLOADS[1]], &file(&[sign(12, &["Player", "Fee"])], &[player(2)])), ["Squad.sign:2 > Club.sign:12"], "the number tells nothing");
}

#[test]
fn where_a_class_has_one_body_for_a_name_the_last_one_is_linked() {
    let file = classes(&[squad(), class("Club", [11, 19], &[sign(12, &["Coach"]), sign(13, &["Fan"])], IS_SQUAD)]);
    assert_eq!(fanned(ONE_BODY, &file), ["Squad.sign:2 > Club.sign:13"]);
}

#[test]
fn a_static_method_of_the_interface_is_answered_by_no_class() {
    let own = function("sign", [2, 2], r#""seesOuterTypeParameters":false"#);
    let file = classes(&[interface("Squad", 1, &[own], ""), class("Club", [11, 19], &[sign(12, &[])], IS_SQUAD)]);
    assert_eq!(fanned(["", ""], &file), [""; 0]);
}

#[test]
fn a_class_that_has_no_such_method_passes_the_interface_on() {
    let above =
        |own: &[String]| classes(&[squad(), class("Side", [11, 19], own, IS_SQUAD), class("Club", [21, 29], &[sign(22, &["Player"])], r#""extends":"Side""#)]);
    assert_eq!(fanned(OVERLOADS, &above(&[])), ["Squad.sign:2 > Club.sign:22"]);
    assert_eq!(fanned(OVERLOADS, &above(&[sign(12, &["Player"])])), ["Squad.sign:2 > Side.sign:12"]);
    // The class below has another overload alone.
    let other = classes(&[squad(), class("Side", [11, 19], &[], IS_SQUAD), class("Club", [21, 29], &[sign(22, &["Player", "Fee"])], r#""extends":"Side""#)]);
    assert_eq!(fanned(OVERLOADS, &other), [""; 0]);
}

#[test]
fn a_base_may_have_the_overload_that_the_class_lacks() {
    let of = |own: &[&str], of_base: &[&str]| {
        let club = class("Club", [21, 29], &[sign(22, own)], &fields(&[IS_SQUAD, r#""extends":"Side""#]));
        fanned(OVERLOADS, &classes(&[squad(), class("Side", [11, 19], &[sign(12, of_base)], ""), club]))
    };
    assert_eq!(of(&["Player", "Fee"], &["Player"]), ["Squad.sign:2 > Side.sign:12"]);
    assert_eq!(of(&["Player", "Fee"], &["Player", "Fee"]), [""; 0]);
    assert_eq!(of(&["Player"], &["Player"]), ["Squad.sign:2 > Club.sign:22"]);
}

#[test]
fn a_method_that_is_written_for_the_interface_comes_first() {
    let own = |line, types: &[&str], of: &str| function("sign", [line, line], &fields(&[&taking(types), &format!(r#""explicitInterface":"{of}""#)]));
    let file = |methods: &[String], stated: &[String]| classes(&[interface("Squad", 1, stated, ""), class("Club", [11, 19], methods, IS_SQUAD)]);
    let player = |line| sign(line, &["Player"]);
    assert_eq!(fanned(OVERLOADS, &file(&[player(12), own(13, &["Alias"], "Squad")], &[player(2)])), ["Squad.sign:2 > Club.sign:13"]);
    assert_eq!(fanned(OVERLOADS, &file(&[player(12), own(13, &["Alias"], "Other")], &[player(2)])), ["Squad.sign:2 > Club.sign:12"]);
    // Two requirements of the name: each has the one with its parameters.
    let two = file(&[own(12, &["Player"], "Squad"), own(13, &["Coach"], "Squad")], &[player(2), sign(3, &["Coach"])]);
    assert_eq!(fanned(OVERLOADS, &two), ["Squad.sign:2 > Club.sign:12", "Squad.sign:3 > Club.sign:13"]);
}

#[test]
fn a_class_of_an_interface_that_extends_another_answers_both_once() {
    let more = interface("Bench", 31, &[], r#""extends":"Squad""#);
    let of = |implements: &str| {
        let club = class("Club", [11, 19], &[sign(12, &["Player"])], &format!(r#""implements":[{implements}]"#));
        fanned(OVERLOADS, &classes(&[squad(), club, more.clone()]))
    };
    assert_eq!(of(r#""Bench""#), ["Squad.sign:2 > Club.sign:12"]);
    assert_eq!(of(r#""Bench","Squad""#), ["Squad.sign:2 > Club.sign:12"]);
}

#[test]
fn a_default_of_the_interface_is_no_answer_to_it() {
    let own = function("sign", [2, 2], &fields(&[&taking(&["Player"]), r#""defaultBody":true"#]));
    let file = classes(&[interface("Squad", 1, &[own], ""), class("Club", [11, 19], &[], IS_SQUAD)]);
    assert_eq!(fanned(OVERLOADS, &file), [""; 0]);
}

#[test]
fn a_double_of_a_test_answers_an_interface_of_a_test_alone() {
    let club = classes(&[class("Club", [11, 19], &[sign(12, &["Player"])], IS_SQUAD)]);
    let of = |interface: &str, class: &str| of_files(OVERLOADS, &[(interface, &classes(&[squad()])), (class, &club)]);
    assert_eq!(of("src/main/java/Squad.java", "src/test/java/Club.java"), [""; 0]);
    assert_eq!(of("src/test/java/Squad.java", "src/test/java/Club.java"), ["Squad.sign:2 > Club.sign:12"]);
    assert_eq!(of("src/main/java/Squad.java", "src/main/java/Club.java"), ["Squad.sign:2 > Club.sign:12"]);
}

#[test]
fn what_the_class_closes_the_interface_over_tells_its_overloads_apart() {
    let store = interface("Store", 1, &[sign(2, &["T"])], r#""typeParameters":["T"]"#);
    let of = |implements: &str, more: &str| {
        let own = [sign(12, &["Fan"]), sign(13, &["Coach"]), sign(14, &["Player"])];
        fanned(OVERLOADS, &classes(&[store.clone(), class("Club", [11, 19], &own, &fields(&[&format!(r#""implements":[{implements}]"#), more]))]))
    };
    assert_eq!(of(r#""Store<Player>""#, ""), ["Store.sign:2 > Club.sign:14"]);
    assert_eq!(of(r#""Store""#, r#""memberTypeAliases":{"T":"Coach"}"#), ["Store.sign:2 > Club.sign:13"]);
    assert_eq!(of(r#""Store""#, "").len(), 3, "nothing says what it is closed over");
}

#[test]
fn the_ways_are_those_of_every_part_and_of_every_base_between() {
    let ways = |more: &str, others: &[String]| {
        let rows = [&[interface("Store", 1, &[], r#""typeParameters":["K","V"]"#), class("Club", [11, 19], &[], more)], others].concat();
        with_run(given(OVERLOADS, &[("league/Club.java", &classes(&rows))]), |cx| {
            let file = cx.file_of("league/Club.java");
            let mut ids = cx.run.analysis(file).classes.ids();
            let (store, club) = (ids.next().unwrap(), ids.next().unwrap());
            let found = cx.type_arguments_over(club, file, store, file).unwrap();
            assert_eq!(cx.type_arguments_over(club, file, store, file).unwrap(), found, "it is kept");
            let text = |text| cx.run.texts.get(text);
            found.iter().map(|way| way.iter().map(|(name, to)| format!("{}={}", text(*name), text(*to))).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>()
        })
    };
    assert_eq!(ways(r#""implements":["Store<Player, Fee>"]"#, &[]), ["K=Player V=Fee"]);
    assert_eq!(ways(r#""implements":["Store<Player>"]"#, &[]), [""; 0], "it does not write them all");
    assert_eq!(ways(r#""implements":["Store"]"#, &[]), [""; 0]);
    let side = class("Side", [21, 29], &[], r#""typeParameters":["T"],"implements":["Store<T, Fee>"]"#);
    assert_eq!(ways(r#""extends":"Side<Coach>""#, std::slice::from_ref(&side)), ["K=Coach V=Fee"]);
    assert_eq!(ways(r#""extends":"Side""#, std::slice::from_ref(&side)), ["V=Fee"], "what the base leaves out is left out");
    let more = r#""extends":"Side<Coach>","implements":["Store<Player, Fee>","Store<Player, Fee>"]"#;
    assert_eq!(ways(more, &[side]), ["K=Coach V=Fee", "K=Player V=Fee"], "each way once");
    let part = |of: &str| fields(&[r#""partial":true"#, &format!(r#""implements":["Store<{of}, Fee>"]"#)]);
    assert_eq!(ways(&part("Player"), &[class("Club", [31, 39], &[], &part("Fan"))]), ["K=Player V=Fee", "K=Fan V=Fee"]);
}

#[test]
fn what_another_part_of_the_class_takes_is_answered_there() {
    let store = interface("Store", 1, &[sign(2, &["T"])], r#""typeParameters":["T"]"#);
    let of = |types: &str| {
        let first = class("Club", [11, 19], &[sign(12, &["Player"]), sign(13, &["Fan"])], r#""partial":true,"implements":["Store<Player>","Store<Coach>"]"#);
        let second = class("Club", [21, 29], &[sign(22, &[types])], r#""partial":true"#);
        // The class is asked once for each time that it names the interface.
        let links = of_files(OVERLOADS, &[("league/Club.java", &classes(&[store.clone(), first])), ("league/ClubStaff.java", &classes(&[second]))]);
        let (once, again) = links.split_at(links.len() / 2);
        assert_eq!(once, again);
        once.to_vec()
    };
    assert_eq!(of("Coach"), ["Store.sign:2 > Club.sign:12"]);
    assert_eq!(of("Cup"), ["Store.sign:2 > Club.sign:12", "Store.sign:2 > Club.sign:13"], "nothing takes the coach, so any may");
}

const ABSTRACT: &str = r#""abstract":true"#;

fn unwritten(line: u32, types: &[&str]) -> String {
    function("sign", [line, line], &fields(&[ABSTRACT, &taking(types)]))
}

const IS_SIDE: &str = r#""extends":"Side""#;

#[test]
fn an_abstract_method_is_linked_to_the_nearest_override_on_each_path() {
    let rows = |more: &[String]| {
        let side = class("Side", [1, 9], &[unwritten(2, &["Player"]), function("rest", [3, 3], "")], ABSTRACT);
        classes(&[&[side, class("Club", [11, 19], &[sign(12, &["Player"])], IS_SIDE)], more].concat())
    };
    let of = |more: &[String]| overridden(OVERLOADS, &[("league/Side.java", &rows(more))]);
    assert_eq!(of(&[]), ["Side.sign:2 > Club.sign:12"]);
    let below = class("Reserves", [21, 29], &[sign(22, &["Player"])], r#""extends":"Club""#);
    assert_eq!(of(&[below]), ["Side.sign:2 > Club.sign:12"], "the class above it has a body");
    let again = class("Youth", [21, 29], &[unwritten(22, &["Player"])], &fields(&[ABSTRACT, IS_SIDE]));
    let juniors = class("Juniors", [31, 39], &[sign(32, &["Player"])], r#""extends":"Youth""#);
    assert_eq!(
        of(&[again, juniors.clone()]),
        ["Side.sign:2 > Club.sign:12", "Side.sign:2 > Juniors.sign:32", "Youth.sign:22 > Juniors.sign:32"],
        "one that is abstract again is passed"
    );
    let other = class("Youth", [21, 29], &[sign(22, &["Player", "Fee"])], IS_SIDE);
    assert_eq!(of(&[other, juniors]), ["Side.sign:2 > Club.sign:12", "Side.sign:2 > Juniors.sign:32"], "another overload is passed");
}

#[test]
fn each_abstract_overload_is_linked_to_its_own_override() {
    let side = class("Side", [1, 9], &[unwritten(2, &["Player"]), unwritten(3, &["Coach"])], ABSTRACT);
    let file = classes(&[side, class("Club", [11, 19], &[sign(12, &["Coach"]), sign(13, &["Player"])], IS_SIDE)]);
    assert_eq!(overridden(OVERLOADS, &[("league/Side.java", &file)]), ["Side.sign:2 > Club.sign:13", "Side.sign:3 > Club.sign:12"]);
}

#[test]
fn an_override_of_a_test_counts_for_a_test_alone_and_an_interface_not_at_all() {
    let side = classes(&[class("Side", [1, 9], &[unwritten(2, &["Player"])], ABSTRACT)]);
    let club = classes(&[class("Club", [11, 19], &[sign(12, &["Player"])], IS_SIDE)]);
    let of = |above: &str, below: &str| overridden(OVERLOADS, &[(above, &side), (below, &club)]);
    assert_eq!(of("src/main/java/Side.java", "src/test/java/Club.java"), [""; 0]);
    assert_eq!(of("src/test/java/Side.java", "src/test/java/Club.java"), ["Side.sign:2 > Club.sign:12"]);
    let file = classes(&[interface("Squad", 1, &[unwritten(2, &["Player"])], ""), class("Club", [11, 19], &[sign(12, &["Player"])], IS_SQUAD)]);
    assert_eq!(overridden(OVERLOADS, &[("league/Side.java", &file)]), [""; 0]);
}

#[test]
fn the_classes_are_walked_down_to_a_depth() {
    use crate::basics::limits::MAX_BASE_DEPTH;
    let of = |depth: u32| {
        let mut rows = vec![class("Tier0", [1, 1], &[unwritten(1, &["Player"])], ABSTRACT)];
        for tier in 1..=depth {
            let own = if tier == depth { vec![sign(100, &["Player"])] } else { Vec::new() };
            rows.push(class(&format!("Tier{tier}"), [tier + 1, tier + 1], &own, &format!(r#""extends":"Tier{}""#, tier - 1)));
        }
        overridden(OVERLOADS, &[("league/Tier.java", &classes(&rows))]).len()
    };
    let deepest = MAX_BASE_DEPTH as u32;
    assert_eq!([of(deepest), of(deepest + 1)], [1, 0]);
}

/// The calls of `Coach.pick`, on line 95, with the fields that change a plain link to the abstract method.
fn dispatched(files: &str, change: impl Fn(Cx, &mut Link)) -> Vec<String> {
    with_run(given(OVERLOADS, &[("league/Side.java", files)]), |cx| {
        let file = cx.file_of("league/Side.java");
        let mut link = Link::between((file, cx.name("Coach.pick"), 95), cx.name("side.sign"), Hit { file, symbol: cx.name("Side.sign"), line: 2 });
        change(cx, &mut link);
        let mut tail = Tail::new(cx, Links::from_made(vec![Made { link: link, call: None }, Made { link, call: None }]));
        abstract_dispatch_links(&mut tail).unwrap();
        let all = tail.links.order().to_vec();
        let kind = |link: &LinkId| format!(" {:?} {:?}", tail.links.get(*link).strategy, tail.links.get(*link).relation);
        shown(&tail, &all).into_iter().zip(&all).map(|(shown, link)| shown + &kind(link)).collect()
    })
}

fn below_side(more: &[String]) -> String {
    let side = class("Side", [1, 9], &[unwritten(2, &["Player"]), function("rest", [3, 3], "")], ABSTRACT);
    classes(&[&[side, class("Club", [11, 19], &[sign(12, &["Player"])], IS_SIDE)], more].concat())
}

#[test]
fn a_call_of_an_abstract_method_runs_its_one_override() {
    let run = "Coach.pick:95 > Club.sign:12 InterfaceRedirect Calls";
    let named = "Coach.pick:95 > Side.sign:2 Injection Reference";
    assert_eq!(dispatched(&below_side(&[]), |_, _| ()), [run, run, named, named]);
    let stays = |link: &[String]| link.len() == 2 && link[0].starts_with("Coach.pick:95 > Side.") && !link[0].contains("Redirect");
    let second = class("Academy", [21, 29], &[sign(22, &["Player"])], IS_SIDE);
    assert!(stays(&dispatched(&below_side(&[second]), |_, _| ())), "two may run");
    let other = class("Academy", [21, 29], &[sign(22, &["Player", "Fee"])], IS_SIDE);
    assert_eq!(dispatched(&below_side(&[other]), |_, _| ()).len(), 4, "one that takes another number is none");
    assert!(stays(&dispatched(&below_side(&[]), |_, link| link.navigational = true)));
    assert!(stays(&dispatched(&below_side(&[]), |_, link| link.relation = SymbolLinkRelation::Reference)));
    let has_body = |cx: Cx, link: &mut Link| (link.target_symbol, link.target_line) = (cx.name("Side.rest"), 3);
    assert!(stays(&dispatched(&below_side(&[]), has_body)));
}

#[test]
fn a_call_is_dispatched_on_the_class_that_it_is_made_on() {
    let second = class("Academy", [21, 29], &[sign(22, &["Player"])], IS_SIDE);
    let club = |cx: Cx, link: &mut Link| (link.via_type, link.via_type_file) = (Some(cx.name("Youth")), Some(link.source_file));
    let youth = class("Youth", [31, 39], &[], IS_SIDE);
    let juniors = class("Juniors", [41, 49], &[sign(42, &["Player"])], r#""extends":"Youth""#);
    let file = below_side(&[second, youth, juniors]);
    assert_eq!(dispatched(&file, club)[0], "Coach.pick:95 > Juniors.sign:42 InterfaceRedirect Calls", "the declared type of the receiver");
    let on_self =
        |called: &'static str, caller: &'static str| move |cx: Cx, link: &mut Link| (link.call_name, link.source_symbol) = (cx.name(called), cx.name(caller));
    for called in ["sign", "this.sign", "self.sign"] {
        assert_eq!(dispatched(&file, on_self(called, "Youth.pick"))[0], "Youth.pick:95 > Juniors.sign:42 InterfaceRedirect Calls", "{called}");
    }
    assert_eq!(dispatched(&file, on_self("this.side.sign", "Youth.pick")).len(), 2, "on a field of its own");
    assert_eq!(dispatched(&file, on_self("sign", "Coach.pick")).len(), 2, "its class has no such base");
}

#[test]
fn a_call_on_an_interface_is_left_to_the_rules_of_its_implementations() {
    let squad = interface("Side", 1, &[unwritten(2, &["Player"])], "");
    let file = classes(&[squad, class("Club", [11, 19], &[sign(12, &["Player"])], r#""implements":["Side"]"#)]);
    assert_eq!(dispatched(&file, |_, _| ()).len(), 2);
    // An interface that extends it calls the method on itself.
    let youth = interface("Youth", 21, &[], IS_SIDE);
    let club = class("Club", [31, 39], &[sign(32, &["Player"])], r#""extends":"Youth""#);
    let more = classes(&[interface("Side", 1, &[unwritten(2, &["Player"])], ""), youth, club]);
    let on_self = |cx: Cx, link: &mut Link| (link.call_name, link.source_symbol) = (cx.name("sign"), cx.name("Youth.pick"));
    assert_eq!(dispatched(&more, on_self)[0], "Youth.pick:95 > Club.sign:32 InterfaceRedirect Calls");
}

/// A member of an instance that stands on the line.
fn member(line: u32, types: &[&str], of: &str) -> String {
    function(
        "sign",
        [line, line],
        &fields(&[&taking(types), &format!(r#""instanceOf":["{of}"],"localTo":{{"line":{line},"endLine":{line},"column":1,"endColumn":9}}"#)]),
    )
}

fn builder(line: u32, members: &[String]) -> String {
    class("Season", [line, line + 8], members, "")
}

/// The links onto the members of the instances, and each requirement that has one body.
fn instances(files: &[(&str, &str)]) -> (Vec<String>, Vec<String>, usize) {
    with_run(given(OVERLOADS, files), |cx| {
        let mut tail = Tail::new(cx, Links::default());
        anonymous_instances(&mut tail).unwrap();
        assert!(tail.fanout.iter().all(|link| tail.links.get(*link).declared));
        let text = |text| cx.run.texts.get(text);
        let lone = tail.instances.lone_body.rows().iter().map(|(from, body)| {
            let line = body.member.of(cx.run.model()).line;
            format!("{}:{} = {}:{line}{}", text(from.symbol), from.line, text(body.symbol), if body.test_has_own { " and a test's" } else { "" })
        });
        (shown(&tail, &tail.fanout), lone.collect(), tail.instances.members.len())
    })
}

#[test]
fn a_member_of_an_anonymous_instance_answers_the_interface_that_it_is_built_from() {
    let of = |rows: &[String]| instances(&[("league/Season.java", &classes(rows))]);
    let one = of(&[squad(), builder(11, &[member(12, &["Player"], "Squad")])]);
    assert_eq!(one, (vec!["Squad.sign:2 > Season.sign:12".into()], vec!["Squad.sign:2 = Season.sign:12".into()], 1));
    let other = of(&[squad(), builder(11, &[member(12, &["Player"], "Other")])]);
    assert_eq!(other, (vec![], vec![], 1), "nothing declares that type");
    let (links, lone, _) = of(&[squad(), builder(11, &[member(12, &["Player"], "Squad"), member(13, &["Player"], "Squad")])]);
    assert_eq!((links.len(), lone.len()), (2, 0), "two instances");
    let club = class("Club", [21, 29], &[sign(22, &["Player"])], IS_SQUAD);
    let (links, lone, _) = of(&[squad(), builder(11, &[member(12, &["Player"], "Squad")]), club]);
    assert_eq!((links.len(), lone.len()), (1, 0), "a class implements it too");
    let bench = interface("Bench", 31, &[], r#""extends":"Squad""#);
    let (links, ..) = of(&[squad(), bench, builder(11, &[member(12, &["Player"], "Bench")])]);
    assert_eq!(links, ["Squad.sign:2 > Season.sign:12"], "it is one of the interface above too");
    assert_eq!(of(&[squad(), class("Season", [11, 19], &[sign(12, &["Player"])], "")]), (vec![], vec![], 0));
}

#[test]
fn of_several_requirements_a_member_answers_the_one_whose_parameters_it_states() {
    let two = interface("Squad", 1, &[sign(2, &["Player"]), sign(3, &["Coach"])], "");
    let of = |types: &[&str]| instances(&[("league/Season.java", &classes(&[two.clone(), builder(11, &[member(12, types, "Squad")])]))]).0;
    assert_eq!(of(&["Coach"]), ["Squad.sign:3 > Season.sign:12"]);
    assert_eq!(of(&["Fan"]), [""; 0]);
    let alone = instances(&[("league/Season.java", &classes(&[squad(), builder(11, &[member(12, &["Fan"], "Squad")])]))]).0;
    assert_eq!(alone, ["Squad.sign:2 > Season.sign:12"], "one name on each side needs no types");
}

#[test]
fn a_requirement_with_calls_of_its_own_has_no_lone_body() {
    let own = function("sign", [2, 2], &fields(&[&taking(&["Player"]), r#""calls":[{"name":"rest","line":2,"kind":"internal"}]"#]));
    let file = classes(&[interface("Squad", 1, &[own], ""), builder(11, &[member(12, &["Player"], "Squad")])]);
    let (links, lone, _) = instances(&[("league/Season.java", &file)]);
    assert_eq!((links.len(), lone.len()), (1, 0));
}

#[test]
fn an_instance_of_a_test_answers_no_interface_of_other_code() {
    let (squads, own) = (classes(&[squad()]), classes(&[builder(11, &[member(12, &["Player"], "Squad")])]));
    let of = |interface: &str, more: &[(&str, &str)]| instances(&[&[(interface, &*squads)], more].concat());
    let test = ("src/test/java/Season.java", &*own);
    assert_eq!(of("src/main/java/Squad.java", &[test]), (vec![], vec![], 1));
    assert_eq!(of("src/test/java/Squad.java", &[test]).0, ["Squad.sign:2 > Season.sign:12"]);
    let (links, lone, members) = of("src/main/java/Squad.java", &[("src/main/java/Season.java", &own), test]);
    assert_eq!((links.len(), lone, members), (1, vec!["Squad.sign:2 = Season.sign:12 and a test's".to_string()], 2));
}

#[test]
fn an_instance_is_built_from_the_type_of_the_path_that_it_writes() {
    let track = classes(&[class("Track", [1, 9], &[], ""), interface("Squad", 11, &[sign(12, &["Player"])], "")]);
    let elsewhere = classes(&[squad()]);
    let of = |written: &str| {
        let own = classes(&[builder(21, &[member(22, &["Player"], written)])]);
        instances(&[("league/Track.java", &track), ("other/Squad.java", &elsewhere), ("league/Season.java", &own)]).0
    };
    assert_eq!(of("Track.Squad"), ["Squad.sign:12 > Season.sign:22"], "through the type that holds it");
    assert_eq!(of("Track.Bench"), [""; 0]);
    assert_eq!(of("org.nowhere.Squad"), [""; 0], "never a namesake");
}

#[test]
fn a_label_and_a_default_tell_overloads_as_a_call_does() {
    let labelled = |line, label: &str| function("sign", [line, line], &params(&[typed_with("player", "Player", &format!(r#""argumentLabel":"{label}""#))]));
    let of = |stated: &str, own: &[String]| {
        let facts = fields(&[OVERLOADS[0], stated]);
        fanned([&facts, OVERLOADS[1]], &classes(&[interface("Squad", 1, &[labelled(2, "from")], ""), class("Club", [11, 19], own, IS_SQUAD)]))
    };
    let own = [labelled(12, "to"), labelled(13, "from")];
    assert_eq!(of(r#""bindingLabels":true"#, &own), ["Squad.sign:2 > Club.sign:13"]);
    assert_eq!(of("", &own), ["Squad.sign:2 > Club.sign:12", "Squad.sign:2 > Club.sign:13"]);
}

#[test]
fn the_extensions_of_a_class_in_its_file_declare_overloads_too() {
    let club = class("Club", [11, 19], &[sign(12, &["Coach"])], IS_SQUAD);
    let extension = class("Club", [21, 29], &[sign(22, &["Player"])], r#""extension":true"#);
    assert_eq!(fanned(OVERLOADS, &classes(&[squad(), club, extension])), ["Squad.sign:2 > Club.sign:22"]);
}

#[test]
fn a_namesake_without_the_method_is_not_the_class_of_the_target() {
    let club = class("Club", [11, 19], &[sign(12, &["Coach"]), sign(13, &["Player"])], IS_SQUAD);
    let companion = class("Club", [21, 29], &[method("of", 22)], "");
    with_run(given(OVERLOADS, &[("league/Club.java", &classes(&[squad(), club, companion]))]), |cx| {
        let file = cx.file_of("league/Club.java");
        let squad = cx.run.analysis(file).classes.ids().next().unwrap();
        let method = squad.of(cx.run.model()).methods.ids().next().unwrap();
        let of = |symbol: &str, line: u32| {
            let target = Hit { file, symbol: cx.name(symbol), line };
            let found = cx.fanout_overloads(target, Stated { method, by: Some(squad), file }).unwrap();
            found.iter().map(|target| (target.at.line, target.chosen)).collect::<Vec<_>>()
        };
        assert_eq!(of("Club.sign", 12), [(13, true)]);
        assert_eq!(of("League.Club.sign", 12), [(13, true)], "the path of its owners is no name of a class");
        assert_eq!(of("Garage.sign", 12), [(12, false)], "no class of the name was read");
        assert_eq!(of("sign", 12), [(12, false)]);
    });
}

#[test]
fn the_number_of_arguments_tells_no_override_apart_where_it_binds_nothing() {
    let of = |facts: [&str; 2], own: &[String]| {
        let file = classes(&[class("Side", [1, 9], &[unwritten(2, &["Player"])], ABSTRACT), class("Club", [11, 19], own, IS_SIDE)]);
        with_run(given(facts, &[("league/Club.java", &file)]), |cx| {
            let file = cx.file_of("league/Club.java");
            let requirement = &cx.run.analysis(file).classes.of(cx.run.model())[0].methods.of(cx.run.model())[0];
            cx.may_override_by_count(Hit { file, symbol: cx.name("Club.sign"), line: 12 }, requirement, file)
        })
    };
    let two = || sign(12, &["Player", "Fee"]);
    assert_eq!([of(OVERLOADS, &[two()]), of(["", ""], &[two()]), of(ONE_BODY, &[two()])], [false, true, true]);
    assert!(of(OVERLOADS, &[two(), sign(13, &["Alias"])]), "one of them takes as many, whatever its type is");
    assert!(of(OVERLOADS, &[]), "its class was not read");
}
