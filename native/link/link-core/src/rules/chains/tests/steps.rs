//! The steps after the head.

use super::*;
use crate::tests::object;
use link_api::{ValueHeld, ValueOut, ValueTaken};

/// `play` has a `club`, whose class has this beside its own fields.
fn from_club(more: &str, chain: &str) -> Res<String> {
    let play = function("play", [40, 49], &locals(&[typed("club", "Club")]));
    let club = class("Club", [1, 9], &[], more);
    let file = fields(&[&classes(&[club, holds("Kit", [10, 12], &[])]), &functions(&[play])]);
    point_of(Given::of(&ELEMENTS, COLLECTIONS, &[("a.ts", &file)]), "play", chain)
}

#[test]
fn an_element_is_what_the_collection_holds() {
    let kits = |of: &str| list("properties", &[typed("kits", of)]);
    assert_eq!([from_club(&kits("List<Kit>"), "club.kits.@element()"), from_club(&kits("Kit"), "club.kits.@element()")], [ok("a.ts Kit"), ok("none")]);
    assert_eq!(from_club(&kits("List<Kit>"), "club.fans.@element()"), ok("none"));
    assert_eq!(from_club(&kits("List<Kit>"), "club.kits.@element(Kit)"), ok("a.ts Kit"), "the class that the step names");
    assert_eq!(from_club(&kits("List<Kit>"), "club.kits.@element(Club)"), ok("none"));
}

#[test]
fn the_head_of_a_receiver_can_be_a_collection() {
    let of = |caller: &str, properties: &[String], symbol: &str, chain: &str| {
        let club = class("Club", [1, 9], &[function("play", [2, 5], caller)], &list("properties", properties));
        let file = fields(&[&classes(&[club, holds("Kit", [10, 12], &[])]), &functions(&[function("play", [40, 49], caller)])]);
        point_of(Given::of(&ELEMENTS, COLLECTIONS, &[("a.ts", &file)]), symbol, chain)
    };
    let kits = typed("kits", "List<Kit>");
    let local = locals(std::slice::from_ref(&kits));
    assert_eq!(of(&local, &[], "play", "kits.@element()"), ok("a.ts Kit"));
    assert_eq!(of(&locals(&[kits.clone(), kits.clone()]), &[], "play", "kits.@element()"), ok("none"), "two blocks declare it");
    assert_eq!(of(&list("params", std::slice::from_ref(&kits)), &[], "play", "kits.@element()"), ok("a.ts Kit"));
    assert_eq!(of(&list("params", &[r#"{"name":"kits","type":"List<Kit>","qualifier":"match"}"#]), &[], "play", "kits.@element()"), ok("none"));
    let member = [kits];
    assert_eq!([of("", &member, "Club.play", "this.kits.@element()"), of("", &member, "Club.play", "kits.@element()")], [ok("a.ts Kit"), ok("a.ts Kit")]);
    assert_eq!(
        [of("", &member, "play", "kits.@element()"), of(&locals(&[typed("kits", "Fans")]), &member, "Club.play", "kits.@element()")],
        [ok("none"), ok("none")]
    );
}

#[test]
fn a_collection_can_be_what_a_call_gives() {
    let make = function("allKits", [50, 51], r#""returnType":"List<Kit>""#);
    let of = |local: String| {
        let play = function("play", [40, 49], &fields(&[&locals(&[local]), &calls("allKits", 41, "")]));
        let file = fields(&[&classes(&[holds("Kit", [10, 12], &[])]), &functions(&[play, make.clone()])]);
        point_of(Given::of(&ELEMENTS, COLLECTIONS, &[("a.ts", &file)]), "play", "kits.@element()")
    };
    assert_eq!(of(given("kits", "allKits()", "")), ok("a.ts Kit"));
    assert_eq!(of(given("kits", "allKits()", r#","awaited":true"#)), ok("none"), "the call gives another thing than the local");
    assert_eq!([of(given("kits", "kits()", "")), of(given("kits", "allKits.first", ""))], [ok("none"), ok("none")]);
}

#[test]
fn a_member_of_an_embedded_type_is_one_of_the_class() {
    let embedded = |of: &str| format!(r#"{{"name":"{of}","type":"{of}","markers":["embedded"]}}"#);
    let of = |rows: &[String]| {
        let play = function("play", [40, 49], &locals(&[typed("club", "Club")]));
        let file = fields(&[&classes(rows), &functions(&[play])]);
        let given = Given { stated: r#""typesSpanFiles":true"#, files: &[("a.go", &file)], ..Given::default() };
        let promoted = point_of(given, "play", "club.kit");
        let props = with_run(Given { files: &[("a.go", &file)], ..Given::default() }, |cx| {
            cx.embedded_props_of(crate::TypeRef { name: cx.name("Club"), file: cx.file_of("a.go") }).map(|properties| properties.len())
        });
        (promoted, props)
    };
    let (kit, fan) = (holds("Kit", [10, 12], &[]), holds("Fan", [13, 14], &[]));
    let squad = |of: &str| holds("Squad", [5, 6], &[typed("kit", of)]);
    let staff = |of: &str| holds("Staff", [7, 8], &[typed("kit", of)]);
    let club = |of: &[String]| holds("Club", [1, 4], of);
    assert_eq!(of(&[club(&[embedded("Squad")]), squad("Kit"), kit.clone()]), (ok("a.go Kit"), Ok(1)));
    assert_eq!(of(&[club(&[typed("squad", "Squad")]), squad("Kit"), kit.clone()]), (ok("none"), Ok(0)));
    assert_eq!(of(&[club(&[embedded("Squad"), embedded("Staff")]), squad("Kit"), staff("Fan"), kit, fan]), (ok("none"), Ok(2)), "two of one level differ");
}

/// `play` has a `club` of the class with this method.
fn called(stated: &str, method: String, chain: &str) -> Res<String> {
    let play = function("play", [40, 49], &locals(&[typed("club", "Club")]));
    let club = class("Club", [1, 9], &[method], "");
    let file = fields(&[&classes(&[club, holds("Kit", [10, 12], &[])]), &functions(&[play])]);
    point_of(Given::of(&ELEMENTS, &fields(&[stated, COLLECTIONS]), &[("a.ts", &file)]), "play", chain)
}

#[test]
fn a_method_gives_what_it_is_declared_to() {
    let method = |more: &str| function("kit", [2, 3], more);
    let of = |more: &str, chain: &str| called("", method(more), chain);
    assert_eq!([of(r#""returnType":"Kit""#, "club.kit()"), of(r#""returnType":"this""#, "club.kit().kit()")], [ok("a.ts Kit"), ok("a.ts Club")]);
    assert_eq!([of("", "club.kit()"), of(r#""returnType":"Kit""#, "club.fans()")], [ok("none"), ok("none")]);
    assert_eq!(of(r#""returnType":"List<Kit>""#, "club.kit().@element()"), ok("a.ts Kit"));
}

#[test]
fn a_member_read_can_run_a_method() {
    let kit = |more: &str| function("kit", [2, 3], &fields(&[r#""returnType":"Kit""#, more]));
    assert_eq!([called("", kit(""), "club.kit"), called("", kit(r#""getter":true"#), "club.kit")], [ok("none"), ok("a.ts Kit")]);
    assert_eq!(called(r#""parenlessMemberReads":true"#, kit(""), "club.kit"), ok("a.ts Kit"), "a call needs no parentheses");
}

#[test]
fn a_type_argument_stands_for_the_parameter_of_its_class() {
    let of = |field: &str, written: &str, chain: &str| {
        let later = class("Later", [1, 4], &[], &fields(&[r#""typeParameterNames":["T"]"#, &list("properties", &[typed("held", field)])]));
        let play = function("play", [40, 49], &locals(&[typed("later", written)]));
        let file = fields(&[&classes(&[later, holds("Kit", [10, 12], &[])]), &functions(&[play])]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
            let start = Point {
                written: Some(cx.name(written)),
                written_in: Some(cx.file_of("a.ts")),
                ..Point::of_type(cx.name("Later"), Some(cx.file_of("a.ts")), Text::EMPTY, Text::EMPTY)
            };
            Ok(told(cx, cx.walk_chain(Some(start), &steps(cx, chain), false, None, None)?))
        })
    };
    assert_eq!(
        [of("T", "Later<Kit>", "held"), of("T*", "Later<Kit>", "held"), of("T?", "Later<Kit>", "held")],
        [ok("a.ts Kit"), ok("a.ts Kit"), ok("a.ts Kit")]
    );
    assert_eq!(
        [of("List<T>", "Later<Kit>", "held"), of("T", "Later<Kit, Fan>", "held"), of("T", "Later", "held")],
        [ok("nowhere List"), ok("nowhere T"), ok("nowhere T")]
    );
    assert_eq!(of("T", "Later<Kit>", "fans"), ok("none"));
}

#[test]
fn a_walk_ends_where_a_step_has_no_class() {
    let play = functions(&[function("play", [40, 49], "")]);
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &play)]), |cx| {
        let library = Point::of_type(cx.name("Kit"), None, Text::EMPTY, Text::EMPTY);
        assert_eq!(cx.walk_chain(Some(library), &[], false, None, None), Ok(Some(library)), "no step is left");
        assert_eq!(cx.walk_chain(Some(library), &steps(cx, "fans"), false, None, None), Ok(None));
        assert_eq!(cx.walk_chain(None, &steps(cx, "fans"), false, None, None), Ok(None));
    });
}

#[test]
fn a_file_says_what_a_call_on_a_result_gives() {
    let open = |hops: &str| function("openCup", [50, 51], hops);
    let of = |hops: &str| {
        let play = function("play", [40, 49], &calls("openCup", 41, ""));
        let file = fields(&[&classes(&[holds("Kit", [10, 12], &[])]), &functions(&[play, open(hops)])]);
        let files = [("a.ts", file.as_str())];
        let has = with_run(Given::of(&Hooks::NONE, "", &files), |cx| cx.has_result_hops());
        (has, point_of(Given::of(&Hooks::NONE, "", &files), "play", "openCup().@enter()"))
    };
    assert_eq!(of(r#""resultHops":{"@enter":"Kit"}"#), (true, ok("a.ts Kit")));
    assert_eq!(of(r#""resultHops":{"@leave":"Kit"}"#), (true, ok("none")));
    assert_eq!(of(""), (false, ok("none")));
}

/// `.value` and `.join()` take what a `Later<…>` holds, `.first` an element of a `List<…>`; a read of `kit` runs `getKit()`.
const HOLDERS: Hooks = Hooks {
    value_out: &ValueOut {
        takes: Some(|hop| {
            let element = hop.name == "first";
            (element || hop.name == if hop.call { "join" } else { "value" }).then_some(ValueTaken { wrapper: !element, element })
        }),
        at: Some(|written, hop| {
            let element = hop.name == "first";
            let wrapper = if element { "List" } else { "Later" };
            let written = written.strip_prefix(wrapper)?.strip_prefix('<')?.strip_suffix('>')?;
            Some(ValueHeld { written, wrapper, element })
        }),
    },
    bean_property_reads: Some(|name| vec![format!("get{name}"), format!("is{name}")]),
    ..Hooks::NONE
};

/// The chain of a `club` whose class has these members, with this in a second file.
fn held(members: [&str; 2], other: &str, chain: &str) -> Res<String> {
    let play = function("play", [40, 49], &locals(&[typed("club", "Club")]));
    let [properties, methods] = members;
    let club = object(&[r#""name":"Club","line":1,"endLine":9"#, &format!(r#""properties":[{properties}],"methods":[{methods}]"#)]);
    let file = fields(&[&classes(&[club, holds("Kit", [10, 12], &[])]), &functions(&[play])]);
    let stated = r#""has":{"beanPropertyReads":true},"valueOut":{}"#;
    point_of(Given::of(&HOLDERS, stated, &[("a.ts", &file), ("b.ts", other)]), "play", chain)
}

#[test]
fn a_step_takes_out_what_a_declared_type_holds() {
    let of = |properties: &str, methods: &str, chain: &str| held([properties, methods], "", chain);
    let (kit, kits) = (typed("kit", "Later<Kit>"), typed("kits", "List<Kit>"));
    assert_eq!([of(&kit, "", "club.kit.value"), of(&kits, "", "club.kits.first")], [ok("a.ts Kit"), ok("a.ts Kit")]);
    assert_eq!([of(&kit, "", "club.kit.first"), of(&typed("kit", "Kit"), "", "club.kit.value")], [ok("none"), ok("none")]);
    let method = |gives: &str| function("wear", [2, 3], &format!(r#""returnType":"{gives}""#));
    assert_eq!([of("", &method("Later<Kit>"), "club.wear().join()"), of("", &method("Later<Kit>"), "club.wear().value")], [ok("a.ts Kit"), ok("a.ts Kit")]);
    assert_eq!([of("", &method("List<Kit>"), "club.wear().first()"), of("", &method("Kit"), "club.wear().join()")], [ok("a.ts Kit"), ok("none")]);
    assert_eq!(of("", &function("wear", [2, 3], ""), "club.wear().join()"), ok("none"), "it states no type");
}

#[test]
fn a_class_of_the_project_is_no_wrapper_of_a_library() {
    let kit = typed("kit", "Later<Kit>");
    let method = function("wear", [2, 3], r#""returnType":"Later<Kit>""#);
    let later = holds("Later", [1, 2], &[]);
    let of = |project: &str, chain: &str| held([&kit, &method], &fields(&[project, &classes(std::slice::from_ref(&later))]), chain);
    for chain in ["club.kit.value", "club.wear().join()"] {
        assert_eq!([of("", chain), of(r#""projectId":"away""#, chain)], [ok("none"), ok("a.ts Kit")], "{chain}");
    }
}

#[test]
fn a_read_of_a_property_can_run_its_getter() {
    let getter = |name: &str, line: u32, more: &str| function(name, [line, line], &fields(&[r#""returnType":"Kit""#, more]));
    let takes_one = list("params", &[typed("size", "int")]);
    let of = |methods: &str| held(["", methods], "", "club.kit");
    assert_eq!([of(&getter("getkit", 2, "")), of(&getter("iskit", 2, "")), of(&getter("haskit", 2, ""))], [ok("a.ts Kit"), ok("a.ts Kit"), ok("none")]);
    assert_eq!(of(&getter("getkit", 2, &takes_one)), ok("none"), "it takes something");
    assert_eq!(of(&fields(&[&getter("getkit", 2, &takes_one), &getter("iskit", 3, "")])), ok("a.ts Kit"), "the next one of the list");
}
