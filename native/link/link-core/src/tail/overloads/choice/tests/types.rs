//! The types of what a call passes.

use super::*;
use crate::tests::{class, classes, locals, method, param, typed_with};
use link_api::{CallHooks, Hooks};
use std::borrow::Cow;

/// A `List` hands on its elements and a `Map` its keys and values, and every value has a `count`.
const LIBRARY: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| written.into()),
        handed_arguments: Some(|written| {
            let (head, args) = written.strip_suffix('>')?.split_once('<')?;
            matches!(head, "List" | "Map").then(|| args.split(',').map(|arg| Cow::Borrowed(arg.trim())).collect())
        }),
        library_member_result: Some(|owner, member, handed| match (member, handed) {
            ("count", None) => Some("int".into()),
            ("first", None) => Some(owner.strip_prefix("List<")?.strip_suffix('>')?.into()),
            ("traverse", Some(handed)) => Some(format!("List<{handed}>").into()),
            _ => None,
        }),
        library_static_result: Some(|owner, member| (owner == "Lap" && member == "start").then_some("Lap")),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

const HAS: &str = r#""has":{"overloadTypeKey":true,"handedArguments":true,"libraryMemberResult":true,"libraryStaticResult":true}"#;

fn returning(name: &str, line: u32, of: &str) -> String {
    function(name, [line, line], &format!(r#""returnType":"{of}""#))
}

/// `Club`, `Box<T>`, `Fixtures` and `Ticket` beside the caller.
fn league() -> String {
    let getter = |name: &str, line, of: &str| function(name, [line, line], &format!(r#""returnType":"{of}","getter":true"#));
    let club = [returning("coach", 202, "Coach"), returning("cars", 203, "Stream<Car>"), getter("crest", 204, "Crest"), method("rest", 205)];
    let club_holds = list("properties", &[typed("name", "string"), typed("kit", "Kit"), typed("laps", "List<Lap>")]);
    let of_box = [returning("get", 222, "T"), returning("all", 223, "List<T>")];
    let box_holds = fields(&[&list("properties", &[typed("value", "T")]), r#""typeParameters":["T"]"#]);
    let ticket = [
        returning("of", 242, "Ticket<Club, Void>"),
        returning("of", 243, "Ticket<Club, Kit>"),
        returning("cut", 244, "Ticket<Club>"),
        returning("cut", 245, "Seat<Club>"),
    ];
    classes(&[
        class("Club", [201, 210], &club, &club_holds),
        class("Box", [221, 230], &of_box, &box_holds),
        class("Fixtures", [231, 239], &[returning("find", 232, "Query<Club>"), getter("last", 233, "Query<Kit>")], ""),
        class("Ticket", [241, 249], &ticket, ""),
        class("Coach", [251, 252], &[], ""),
        class("Crest", [253, 254], &[], ""),
        class("Kit", [255, 256], &[returning("copy", 256, "Kit")], ""),
    ])
}

/// What each argument is read as, for a caller with these fields.
fn read_with(more: &str, facts: &str, arguments: &[&str]) -> Vec<String> {
    let calls: Vec<String> = arguments.iter().map(|argument| passing(&[argument])).collect();
    let functions = functions(&[play("pass", &calls, more), takes("pass", 101, &["int"]), takes("pass", 102, &["string"])]);
    let loaded = format!(r#""calls":{{{}}}"#, fields(&[HAS, facts]));
    let holds = fields(&[&functions, &league()]);
    kinds_of(Given { hooks: &LIBRARY, ..stating(&loaded, &[(CLUB, &holds)]) }, "pass")
}

fn read(arguments: &[&str]) -> Vec<String> {
    let own =
        params(&[typed("club", "Club"), typed("box", "Box<Kit>"), typed("ids", "List<Kit>"), typed("raw", "Box"), typed("any", "any"), typed("row", "Kit[]")]);
    read_with(&own, "", arguments)
}

#[test]
fn a_chain_has_the_declared_type_of_its_last_step() {
    assert_eq!(read(&[".club.name", ".club.kit", ".club.coach()", ".club.crest", ".club.kit.copy()"]), ["string", "Kit", "Coach", "Crest", "Kit"]);
    assert_eq!(read(&[".club.cars()", ".club.away", ".club.rest()", ".any.name", ".nobody.name"]), ["Stream<Car>", "?", "?", "?", "?"]);
}

#[test]
fn the_type_argument_of_a_receiver_stands_for_the_parameter_of_its_class() {
    // Of `List<T>` nobody says what `T` stands for, and of a bare `Box` neither.
    assert_eq!(read(&[".box.value", ".box.get()", ".box.all()", ".raw.value"]), ["Kit", "Kit", "List<T>", "?"]);
}

#[test]
fn a_member_of_a_library_gives_what_the_plugin_says() {
    assert_eq!(read(&[".ids.first()", ".club.laps.first()", ".nobody.count()", ".ids.size()", ".row.first()"]), ["Kit", "Lap", "int", "?", "?"]);
    // A static one of a name that is no class of the project, and one that is handed a closure.
    assert_eq!(read(&[".Lap.start()", ".Lap.end()", ".Club.start()", ".lap.start()"]), ["Lap", "?", "?", "?"]);
    assert_eq!(read(&[".ids.traverse(=>club.coach())", ".ids.traverse(=>club.away)", ".club.traverse(=>club.coach())"]), ["List<Coach>", "?", "?"]);
}

#[test]
fn a_call_on_a_class_itself_has_what_its_method_declares() {
    assert_eq!(read(&[".Fixtures.find()", ".Fixtures.last", ".Fixtures.find", ".fixtures.find()"]), ["Query<Club>", "Query<Kit>", "?", "?"]);
    // Every overload declares one generic type over as many arguments, or they do not agree.
    assert_eq!(read(&[".Ticket.of()", ".Ticket.cut()"]), ["Ticket<_, _>", "?"]);
}

#[test]
fn a_variable_is_typed_by_what_it_is_made_from() {
    let from = |name: &str, from: &str, more: &str| param(name, &fields(&[&format!(r#""from":"{from}""#), more]));
    let own = [
        from("coach", "club.coach()", ""),
        from("query", "Fixtures.find()", ""),
        from("part", "Fixtures.find()", r#""destructured":true"#),
        from("cell", "Fixtures.find()", r#""element":true"#),
        from("twice", "Fixtures.find()", ""),
        from("twice", "Fixtures.last", ""),
        typed("told", "Crest"),
        typed_with("open", "T", ""),
        from("lost", "nobody.found()", ""),
    ];
    let more = fields(&[&params(&[typed("club", "Club")]), &locals(&own), r#""typeParameterNames":["T"]"#]);
    let of = |names: &[&str]| read_with(&more, "", names);
    assert_eq!(of(&["@coach", "@query", "@told", "@lost", "@nobody"]), ["Coach", "Query<Club>", "Crest", "?", "?"]);
    // A part of what the call gives is not of its type, and two that are made apart are of none.
    assert_eq!(of(&["@part", "@cell", "@twice", ".query.count()"]), ["?", "?", "?", "int"]);
}

#[test]
fn an_awaited_variable_holds_what_the_later_result_gives() {
    let from = |name: &str, from: &str, more: &str| param(name, &fields(&[&format!(r#""from":"{from}""#), more]));
    let later =
        [returning("one", 202, "Task<Club>"), returning("two", 203, "Batch<Club>"), returning("own", 204, "Club"), returning("all", 205, "Task<List<int>>")];
    let own: Vec<String> = ["one", "two", "own", "all"].iter().map(|name| from(name, &format!("league.{name}()"), r#""awaited":true"#)).collect();
    let calls: Vec<String> = ["@one", "@two", "@own", "@all"].iter().map(|argument| passing(&[argument])).collect();
    let caller = play("pass", &calls, &fields(&[&params(&[typed("league", "League")]), &locals(&own)]));
    let defined = functions(&[caller, takes("pass", 101, &["int"]), takes("pass", 102, &["string"])]);
    let holds =
        fields(&[&defined, &classes(&[class("League", [201, 209], &later, ""), class("Club", [211, 212], &[], ""), class("Batch", [213, 214], &[], "")])]);
    let asked = |facts: &str| {
        let loaded = format!(r#""calls":{{{}}}"#, fields(&[HAS, facts]));
        kinds_of(Given { hooks: &LIBRARY, stated: r#""asyncResultTypes":["Task"]"#, ..stating(&loaded, &[(CLUB, &holds)]) }, "pass")
    };
    assert_eq!(asked(""), ["Club", "?", "Club", "List<int>"]);
    assert_eq!(asked(r#""generatorBindsElement":true"#), ["Club", "Club", "Club", "List<int>"]);
}

#[test]
fn what_a_closure_around_the_call_binds_is_what_it_is_handed() {
    let binding = |of: &str| fields(&[&passing(&["?"]), &format!(r#""argFrom":[{{"at":0,{of}}}]"#)]);
    let own =
        params(&[typed("club", "Club"), typed("ids", "List<Kit>"), typed("named", "Map<int, Club>"), typed("odd", "Query<Kit>"), typed("wild", "List<_>")]);
    let asked = |of: &[&str]| {
        let calls: Vec<String> = of.iter().map(|of| binding(of)).collect();
        let functions = functions(&[play("pass", &calls, &own), takes("pass", 101, &["int"]), takes("pass", 102, &["string"])]);
        let loaded = format!(r#""calls":{{{HAS}}}"#);
        let holds = fields(&[&functions, &league()]);
        kinds_of(Given { hooks: &LIBRARY, ..stating(&loaded, &[(CLUB, &holds)]) }, "pass")
    };
    let element = r#","element":true"#;
    // The type that the plugin states says it, unless it is a placeholder.
    assert_eq!(asked(&[r#""type":"Kit""#, r#""type":"any""#, r#""type":"_""#, r#""type":"? extends Kit""#]), ["Kit", "?", "?", "?"]);
    // Else the chain, or the elements of its type.
    assert_eq!(asked(&[r#""from":"club.coach()""#, r#""from":"club.away""#]), ["Coach", "?"]);
    let from = |chain: &str, more: &str| format!(r#""from":"{chain}"{element}{more}"#);
    let of = [from("ids", ""), from("wild", ""), from("odd", ""), from("club.laps", "")];
    assert_eq!(asked(&of.each_ref().map(String::as_str)), ["Kit", "?", "?", "Lap"]);
    // Two that are handed on have a type each, and which one is meant has to be said.
    let of = [from("named", r#","nth":0"#), from("named", r#","nth":1"#), from("named", r#","nth":2"#), from("named", ""), from("ids", r#","nth":0"#)];
    assert_eq!(asked(&of.each_ref().map(String::as_str)), ["int", "Club", "?", "?", "?"]);
    // With both, the type is that of the value that the chain starts with.
    let of = |chain: &str, more: &str| format!(r#""type":"Club","from":"{chain}"{more}"#);
    let of = [of("it.coach()", ""), of("it.laps", element), of("it.away", ""), of("it.kit.copy()", ""), of("it.kit", element)];
    assert_eq!(asked(&of.each_ref().map(String::as_str)), ["Coach", "Lap", "?", "Kit", "?"]);
}
