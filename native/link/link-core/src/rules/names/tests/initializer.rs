//! `initializer.rs`

use super::*;
use crate::basics::limits::MAX_INITIALIZER_DEPTH;
use crate::tests::{function, list};
use crate::Initializer;
use link_api::{ElementUse, TupleElements, ValueOut, ValueTaken};
use link_shared::{split_top_level, Split};
use model::FunctionInfoLocalTypes;

/// `Bag<Kit>` holds kits, but no iterator stands at the empty text of `Bag<>`; `.value` takes something out of its wrapper.
static HOLDERS: Hooks = Hooks {
    imported_file: crate::tests::PATH_HOOKS.imported_file,
    collection_element_of: Some(|written, by: Option<ElementUse>| {
        let inner = written.strip_suffix('>')?.strip_prefix("Bag<")?;
        Some(if by == Some(ElementUse::Dereferenced) { inner.trim_start_matches("Bag<").trim_end_matches('>').into() } else { inner.into() })
    }),
    value_out: &ValueOut { takes: Some(|hop| (hop.name == "value").then_some(ValueTaken { wrapper: true, element: false })), ..ValueOut::NONE },
    tuple_elements_of: Some(|written| {
        if let Some(each) = written.strip_prefix("All ") {
            return Some(TupleElements::Each(each));
        }
        let inner = written.strip_prefix('(')?.strip_suffix(')')?;
        let places = split_top_level(inner, Split { separator: '|', trim: true, ..Split::default() });
        Some(TupleElements::InOrder(places.into_iter().map(Into::into).collect()))
    }),
    ..Hooks::NONE
};

const LEAGUE: &str = r#""classes":[
    {"name":"Club","line":1,"endLine":9,
        "properties":[{"name":"kit","type":"Kit"},{"name":"count","type":"int","isStatic":true},{"name":"trainer","type":"Coach"},{"name":"kits","type":"Bag<Kit>"}],
        "methods":[{"name":"coach","line":2,"endLine":3,"returnType":"Coach"}]},
    {"name":"Kit","line":11,"endLine":12},{"name":"Coach","line":14,"endLine":15},
    {"name":"Cup","line":21,"endLine":22,"extends":"Club","properties":[{"name":"kit","type":"Kit"}]},
    {"name":"Draft","line":24,"endLine":25,"properties":[{"name":"kit","type":"Kit"},{"name":"open","type":""}]}]"#;

/// What a local is that states this, in a function with the parameters `side: Club` and `bag: Bag<Kit>`.
fn initialized(stated: &str, local: &str, depth: u32) -> String {
    let gives = |name: &str, class: &str| function(name, [30, 30], &format!(r#""returnType":"{class}""#));
    let generic = |name: &str, class: &str| function(name, [31, 31], &format!(r#""returnType":"{class}","generic":{{"typeParams":["T"],"params":["T"]}}"#));
    let more = fields(&[
        &list("params", &[of_type("side", "Club"), of_type("bag", "Bag<Kit>")]),
        &list("localTypes", &[named("it", &fields(&[r#""type":"""#, local]))]),
    ]);
    let functions = [
        function("play", [10, 19], &more),
        gives("draw", "Club"),
        gives("wear", "Kit"),
        gives("fill", "Bag<Kit>"),
        gives("lift", "Cup"),
        gives("sketch", "Draft"),
        gives("pair", "(Club|Kit)"),
        gives("each", "All Coach"),
        gives("nested", "(Kit|(Club|(Coach)))"),
        generic("pick", "T"),
        generic("pickAll", "Bag<T>"),
    ];
    let user = list("functions", &functions);
    let stated = fields(&[r#""has":{"importedFile":true,"collectionElementOf":true},"valueOut":{}"#, stated]);
    let files = [("user.x", &*user), ("league.x", LEAGUE)];
    crate::tests::with_run(
        Given { language: "java", hooks: &HOLDERS, stated: &stated, loaded: r#""hasLoaded":{"tupleElementsOf":true}"#, files: &files, ..Given::default() },
        |cx| {
            let model = cx.run.model();
            let local: &FunctionInfoLocalTypes = &cx.run.analysis(cx.file_of("user.x")).functions.of(model)[0].local_types.unwrap().of(model)[0];
            typed(cx, cx.initializer_point(place(cx, "play"), &Initializer::of_local(cx.run, local), depth))
        },
    )
}

fn of(from: &str, more: &str) -> String {
    initialized("", &fields(&[&format!(r#""from":"{from}""#), more]), 0)
}

#[test]
fn a_call_gives_what_it_is_declared_to_give() {
    assert_eq!([of("draw()", ""), of("side.coach()", ""), of("draw().coach()", "")], ["league.x Club", "league.x Coach", "league.x Coach"]);
    assert_eq!([of("side.kit", ""), of("lost()", ""), of("", ""), initialized("", "", 0)], ["nothing"; 4], "a plain read is no call");
    assert_eq!(of("draw()", r#""destructured":true"#), "nothing");
    assert_eq!(initialized("", r#""from":"draw()""#, MAX_INITIALIZER_DEPTH), "nothing");
}

#[test]
fn a_member_that_is_read_off_a_value_is_of_its_declared_type() {
    let member = r#""member":true"#;
    assert_eq!([of("side.kit", member), of("side.coach()", member), of("draw().kit", member)], ["league.x Kit", "league.x Coach", "league.x Kit"]);
    assert_eq!([of("side", member), of("side.badge", member), of("Trophy.kit", member)], ["nothing"; 3]);
}

#[test]
fn an_element_is_one_of_the_collection_that_is_gone_through() {
    let element = r#""element":true"#;
    assert_eq!([of("side.kits", element), of("fill()", element)], ["league.x Kit"; 2]);
    assert_eq!(of("bag", element), "nothing", "a name alone is asked for among the fields and the variables of the file");
    assert_eq!(of("draw()", element), "nothing", "it is no collection");
}

#[test]
fn an_iterator_stands_at_an_element_of_what_it_is_called_on() {
    let iterated = |from: &str| of(from, r#""element":true,"iterator":"iterated""#);
    assert_eq!([iterated("side.kits.begin()"), iterated("side.kits.find(1)")], ["league.x Kit"; 2]);
    assert_eq!(iterated("side.coach()"), "league.x Coach", "a call like any other");
    assert_eq!(iterated("draw()"), "league.x Club");
    assert_eq!(of("side.kits.begin()", r#""element":true,"iterator":"dereferenced""#), "league.x Kit");
}

#[test]
fn the_fields_of_a_class_are_taken_in_their_order() {
    let at = |from: &str, index: i32, stated: &str| initialized(stated, &format!(r#""from":"{from}","fromIndex":{index}"#), 0);
    let binds = r#""bindsStructFields":true"#;
    assert_eq!([at("draw()", 0, binds), at("draw()", 1, binds)], ["league.x Kit", "league.x Coach"], "a static one is none of them");
    assert_eq!([at("draw()", 7, binds), at("draw()", -1, binds), at("draw()", 0, "")], ["nothing"; 3]);
    assert_eq!(at("lift()", 0, binds), "nothing", "a base has fields of its own");
    assert_eq!(at("sketch()", 0, binds), "nothing", "one of the fields states no type");
}

#[test]
fn a_call_can_bind_the_type_parameters_of_its_function() {
    let generic = |from: &str, more: &str| of(from, &fields(&[r#""typeArgs":["Kit"]"#, more]));
    assert_eq!([generic("pick()", ""), of("pick()", r#""argTypes":["Coach"]"#)], ["league.x Kit", "league.x Coach"]);
    assert_eq!([generic("pickAll()", r#""element":true"#), of("pickAll()", r#""element":true"#)], ["league.x Kit", "nothing"]);
    assert_eq!(generic("pick()", r#""element":true"#), "nothing", "what it gives is no collection");
    assert_eq!([generic("draw()", ""), generic("fill()", r#""element":true"#)], ["league.x Club", "league.x Kit"], "the function has none");
    assert_eq!([generic("side.kit", r#""member":true"#), generic("draw().coach()", "")], ["league.x Kit", "league.x Coach"]);
}

#[test]
fn the_place_in_a_tuple_says_what_is_taken_out() {
    let at = |from: &str, index: i32, more: &str| of(from, &fields(&[&format!(r#""fromIndex":{index}"#), more]));
    assert_eq!([at("pair()", 0, ""), at("pair()", -1, ""), at("each()", 7, "")], ["league.x Club", "league.x Kit", "league.x Coach"]);
    assert_eq!([at("pair()", 2, ""), at("pair()", -3, ""), at("draw()", 0, "")], ["nothing"; 3]);
    let inner = |places: &str| format!(r#""fromInner":[{places}]"#);
    assert_eq!([at("nested()", 1, &inner("0")), at("nested()", 1, &inner("1,0"))], ["league.x Club", "league.x Coach"]);
    assert_eq!([at("nested()", 1, &inner("1,1")), at("nested()", 0, &inner("0"))], ["nothing"; 2]);
}
