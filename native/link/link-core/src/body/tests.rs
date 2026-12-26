use super::*;
use crate::shape::{declared_leaf_names, family_holds_maps};
use crate::tests::{definition, with_tables, Given};
use crate::{Stop, Tables};
use link_api::Run;
use model::Num;

const NO_RULE: &str = "";
const CLUB: &str = "club.go";
const MATCH: &str = "match.go";

/// What a call gave: the name of the definition with its line, or nothing.
type Answer = Res<Option<(String, u32)>>;

fn list(items: &[&str]) -> String {
    format!("[{}]", items.join(","))
}

fn function(name: &str, [line, end]: [u32; 2], more: &str) -> String {
    let given = |field: &str| if more.contains(&format!("\"{field}\":")) { String::new() } else { format!(r#","{field}":[]"#) };
    format!(r#"{{"name":"{name}","line":{line},"endLine":{end}{}{}{more}}}"#, given("params"), given("calls"))
}

fn class(name: &str, [line, end]: [u32; 2], methods: &[&str]) -> String {
    format!(r#"{{"name":"{name}","line":{line},"endLine":{end},"extends":null,"implements":[],"properties":[],"methods":{}}}"#, list(methods))
}

/// A call as a field of its function.
fn calls(name: &str, line: u32, kind: &str, more: &str) -> String {
    let target = if more.contains("\"target\":") { "" } else { r#","target":null"# };
    format!(r#","calls":[{{"name":"{name}","line":{line},"kind":"{kind}"{target}{more}}}]"#)
}

fn inside(name: &str, line: u32) -> String {
    calls(name, line, "internal", "")
}

fn holding(functions: &[&str], classes: &[&str], more: &str) -> String {
    format!(r#""functions":{},"classes":{}{more}"#, list(functions), list(classes))
}

fn stop<T>(line: u32) -> Res<T> {
    Err(Stop::Outside(("symbol-linker", line)))
}

struct Asked<'a> {
    stated: &'a str,
    files: &'a [(&'a str, &'a str)],
    caller: &'a str,
    line: u32,
}

/// The link of the one call on that line of the first file, with the tables that the run makes.
fn ask(asked: Asked, add: impl FnOnce(&Run, &mut Tables), test: impl FnOnce(Cx, Res<Option<Link>>)) {
    let made = |run: &Run, tables: &mut Tables| {
        add(run, tables);
        tables.declared_leaves = declared_leaf_names(run, &tables.symbols);
        tables.map_families = family_holds_maps(run);
    };
    with_tables(Given { files: asked.files, stated: asked.stated }, made, |cx| {
        cx.no_family_holds_maps();
        test(cx, cx.resolve_call_to_definition_body(cx.site(asked.files[0].0, asked.caller, asked.line)));
    });
}

fn link(stated: &str, holds: &str, caller: &str, line: u32) -> Option<Link> {
    let mut found = None;
    ask(Asked { stated, files: &[(CLUB, holds)], caller, line }, |_, _| (), |_, link| found = link.unwrap());
    found
}

fn answer_of(asked: Asked) -> Answer {
    let mut found = Ok(None);
    ask(asked, |_, _| (), |cx, link| found = link.map(|link| link.map(|link| (cx.run.texts.get(link.target_symbol).to_owned(), link.target_line))));
    found
}

fn answer(stated: &str, holds: &str, caller: &str, line: u32) -> Answer {
    answer_of(Asked { stated, files: &[(CLUB, holds)], caller, line })
}

fn found(name: &str, line: u32) -> Answer {
    Ok(Some((name.to_owned(), line)))
}

#[test]
fn a_link_is_of_the_literal_that_made_it() {
    let play = function("play", [1, 9], &inside("warm", 5));
    let general = link(NO_RULE, &holding(&[&play, &function("warm", [11, 12], "")], &[], ""), "play", 5).unwrap();
    assert_eq!((general.form, general.declared, general.confidence), (LinkForm::General, false, Some(Confidence::Extracted)));
    let made = |more: &str| {
        let play = function("play", [1, 9], &calls("warm", 5, "internal", more));
        link(NO_RULE, &holding(&[&play, &function("warm", [2, 3], "")], &[], ""), "play", 5).unwrap()
    };
    let nested = made("");
    assert_eq!((nested.form, nested.declared, nested.target_line, nested.source_column), (LinkForm::Made, false, 2, None));
    let declared = made(r#","column":0,"declaredAt":{"line":2,"column":0,"endLine":3,"endColumn":1}"#);
    assert_eq!((declared.form, declared.declared, declared.target_line), (LinkForm::Made, true, 2));
    assert_eq!(declared.source_column.map(Num::get), Some(0), "the column 0 is there");
}

#[test]
fn a_link_to_another_file_keeps_what_its_call_states() {
    let other = holding(&[&function("warm", [3, 4], "")], &[], "");
    let of = |stated: &str| {
        let target = format!(r#","target":"./match.go"{stated}"#);
        let play = holding(&[&function("play", [1, 9], &calls("warm", 5, "cross-file", &target))], &[], "");
        let mut confidence = None;
        let asked = Asked { stated: NO_RULE, files: &[(CLUB, &play), (MATCH, &other)], caller: "play", line: 5 };
        ask(
            asked,
            |_, _| (),
            |cx, link| {
                let link = link.unwrap().unwrap();
                assert_eq!(link.target_file, cx.file_of(MATCH));
                confidence = Some(link.confidence);
            },
        );
        confidence.unwrap()
    };
    assert_eq!(of(""), None, "a call can state none, and so does its link");
    assert_eq!(of(r#","confidence":"INFERRED""#), Some(Confidence::Inferred));
}

#[test]
fn a_bare_call_in_a_class_means_its_own_member() {
    let run = function("run", [2, 4], &inside("warm", 3));
    let club = class("Club", [1, 9], &[&run, &function("warm", [6, 7], "")]);
    let beside = function("warm", [20, 21], "");
    let own = holding(&[], &[&club], "");
    assert_eq!(answer(NO_RULE, &own, "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(r#""explicitSelfMembers":true"#, &own, "Club.run", 3), stop(14562), "a bare name is a function there");
    let both = holding(&[&beside], &[&club], "");
    assert_eq!(answer(NO_RULE, &both, "Club.run", 3), found("warm", 20), "a function of the file comes before the member");
    assert_eq!(answer(r#""bareMembersHideFunctions":true"#, &both, "Club.run", 3), stop(14381));
}

#[test]
fn a_member_of_itself_is_one_of_the_class_of_the_caller() {
    let with = |name: &str, more: &str| {
        let run = function("run", [2, 4], &inside(name, 3));
        holding(&[], &[&class("Club", [1, 9], &[&run, &function("warm", [6, 7], "")])], more)
    };
    assert_eq!(answer(NO_RULE, &with("this.warm", ""), "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(NO_RULE, &with("self.warm", ""), "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(NO_RULE, &with("captain.warm", ""), "Club.run", 3), stop(14498));
    assert_eq!(answer(NO_RULE, &with("this.cool", ""), "Club.run", 3), Ok(None), "nothing of the run is declared under that name");
}

#[test]
fn the_receiver_of_a_call_on_the_base_has_no_link() {
    let with = |also: &str| {
        let calls = format!(r#","calls":[{{"name":"super","line":3,"kind":"internal","target":null}}{also}]"#);
        let open = function("open", [2, 5], &calls);
        let mut found = Ok(false);
        let holds = holding(&[&open], &[], "");
        with_tables(
            Given { files: &[(CLUB, &holds)], stated: r#""explicitSelfMembers":true"# },
            |run, tables| {
                tables.declared_leaves = declared_leaf_names(run, &tables.symbols);
                tables.map_families = family_holds_maps(run);
            },
            |cx| {
                let call = &cx.run.analysis(cx.file_of(CLUB)).functions.of(cx.run.model())[0].calls.of(cx.run.model())[0];
                found = cx.resolve_call_to_definition_body(Site::new(cx.file_of(CLUB), cx.name("open"), call, false)).map(|link| link.is_some());
            },
        );
        found
    };
    assert_eq!(with(""), stop(14549));
    assert_eq!(with(r#",{"name":"super(club).open","line":3,"kind":"internal","target":null}"#), Ok(false), "it is the receiver of another call");
}

#[test]
fn a_call_of_a_route_or_a_table_means_no_definition() {
    let of = |name: &str| answer(NO_RULE, &holding(&[&function("play", [1, 9], &calls(name, 5, "api-call", ""))], &[], ""), "play", 5);
    assert_eq!(of("fetch"), Ok(None));
    assert_eq!(of("league.fetch"), stop(14065));
    assert_eq!(of("league.table.fetch"), stop(14069));
}

#[test]
fn a_parameter_hides_what_is_imported_under_its_name() {
    let other = holding(&[&function("warm", [3, 4], "")], &[], "");
    let with = |param: &str| {
        let more = format!(r#","params":[{{"name":"{param}"}}]{}"#, calls("warm", 5, "cross-file", r#","target":"./match.go""#));
        let play = holding(&[&function("play", [1, 9], &more)], &[], "");
        answer_of(Asked { stated: NO_RULE, files: &[(CLUB, &play), (MATCH, &other)], caller: "play", line: 5 })
    };
    assert_eq!(with("warm"), Ok(None));
    assert_eq!(with("{ warm }"), Ok(None));
    assert_eq!(with("{ warm: go }"), found("warm", 3), "there it is a key");
    assert_eq!(with("cool"), found("warm", 3));
}

#[test]
fn an_import_leads_through_what_its_file_hands_on() {
    let target = r#","target":"./match.go""#;
    let play = holding(&[&function("play", [1, 9], &calls("warm", 5, "cross-file", target))], &[], "");
    let hands_on = holding(&[], &[], r#","exports":[{"name":"warm","kind":"re-export","line":1,"source":"./pitch.go"}]"#);
    let pitch = holding(&[&function("warm", [30, 31], "")], &[], "");
    let files = [(CLUB, &play[..]), (MATCH, &hands_on[..]), ("pitch.go", &pitch[..])];
    let through = |row: bool| {
        let mut found = Ok(None);
        let asked = Asked { stated: NO_RULE, files: &files, caller: "play", line: 5 };
        let add = |run: &Run, tables: &mut Tables| {
            let (file, name) = (run.file(MATCH).unwrap(), run.texts.keep("warm"));
            if row {
                tables.symbols.definitions.set(file, name, SymbolDef { flags: SymbolDef::REEXPORT, ..definition(name, 1) });
            }
        };
        ask(asked, add, |cx, link| found = link.map(|link| link.map(|link| (cx.run.path(link.target_file).to_owned(), link.target_line))));
        found
    };
    assert_eq!(through(true), found("pitch.go", 30));
    assert_eq!(through(false), stop(27262), "a file that hands a name on has a row for it");
}

#[test]
fn a_member_of_a_module_is_no_member_of_a_class() {
    let with = |functions: &[&str], classes: &[&str]| {
        let more = calls("league.warm", 5, "cross-file", r#","target":"./match.go","member":"warm","moduleMember":true"#);
        let play = holding(&[&function("play", [1, 9], &more)], &[], "");
        let other = holding(functions, classes, "");
        answer_of(Asked { stated: NO_RULE, files: &[(CLUB, &play), (MATCH, &other)], caller: "play", line: 5 })
    };
    assert_eq!(with(&[&function("warm", [3, 4], "")], &[]), stop(14130), "a dotted name of another file");
}

#[test]
fn a_definition_that_two_traits_give_is_a_guess() {
    let holds = holding(&[&function("play", [1, 9], &inside("warm", 5)), &function("warm", [11, 12], "")], &[], "");
    let of = |flags: u16| {
        let mut confidence = None;
        let two = |run: &Run, tables: &mut Tables| {
            let (file, name) = (run.file(CLUB).unwrap(), run.texts.keep("warm"));
            tables.symbols.definitions.set(file, name, SymbolDef { flags, ..definition(name, 11) });
        };
        let asked = Asked { stated: NO_RULE, files: &[(CLUB, &holds)], caller: "play", line: 5 };
        ask(asked, two, |_, link| confidence = link.unwrap().unwrap().confidence);
        confidence
    };
    assert_eq!(of(0), Some(Confidence::Extracted));
    assert_eq!(of(SymbolDef::TRAIT_AMBIGUOUS), Some(Confidence::Ambiguous));
}

#[test]
fn a_class_declared_twice_around_a_call_stops() {
    let club = |[line, end]: [u32; 2], call: u32| {
        class("Club", [line, end], &[&function("run", [line + 1, line + 3], &inside("warm", call)), &function("warm", [line + 5, line + 6], "")])
    };
    let holds = holding(&[], &[&club([1, 9], 3), &club([20, 29], 22)], "");
    assert_eq!(answer(NO_RULE, &holds, "Club.run", 3), stop(14373));
}
