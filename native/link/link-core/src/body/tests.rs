mod around_class;
mod construction;
mod declared_type;
mod end;
mod last_name;
mod member_meant;
mod other_file;
mod own_class;
mod own_type;
mod paths;
mod scopes;
mod subjects;
mod syntax;
mod target;
mod through_import;
mod writes;

use super::*;
use crate::tests::{call, calls, class, definition, fields, function, list, with_run, with_tables, Given};
use crate::{LinkForm, Tables};
use link_api::Run;
use model::{Confidence, Num};

const NO_RULE: &str = "";
const CLUB: &str = "club.go";
const MATCH: &str = "match.go";
const FROM_MATCH: &str = r#""kind":"cross-file","target":"./match.go""#;

/// What a call gave: the name of the definition with its line, or nothing.
type Answer = Res<Option<(String, u32)>>;

fn holding(functions: &[&str], classes: &[&str], more: &str) -> String {
    fields(&[&list("functions", functions), &list("classes", classes), more])
}

/// The link of the one call on that line of the first file.
fn asked(cx: Cx, caller: &str, line: u32) -> Res<Option<Link>> {
    let path = cx.run.path(cx.run.files()[0].file_path);
    cx.resolve_call_to_definition_body(cx.site(path, caller, line))
}

fn told(cx: Cx, link: Res<Option<Link>>) -> Answer {
    Ok(link?.map(|link| (cx.run.texts.get(link.target_symbol).to_owned(), link.target_line)))
}

fn answer_of(given: Given, caller: &str, line: u32) -> Answer {
    with_run(given, |cx| told(cx, asked(cx, caller, line)))
}

fn answer(stated: &str, holds: &str, caller: &str, line: u32) -> Answer {
    answer_of(Given { stated, files: &[(CLUB, holds)], ..Given::default() }, caller, line)
}

fn found(name: &str, line: u32) -> Answer {
    Ok(Some((name.to_owned(), line)))
}

/// The link of the one call on line 5, by `play`.
fn link(holds: &str) -> Link {
    with_run(Given { files: &[(CLUB, holds)], ..Given::default() }, |cx| asked(cx, "play", 5).unwrap().unwrap())
}

#[test]
fn a_link_is_of_the_literal_that_made_it() {
    let play = function("play", [1, 9], &calls("warm", 5, ""));
    let general = link(&holding(&[&play, &function("warm", [11, 12], "")], &[], ""));
    assert_eq!((general.form, general.declared, general.confidence), (LinkForm::General, false, Some(Confidence::Extracted)));
    let made = |more: &str| {
        let play = function("play", [1, 9], &calls("warm", 5, more));
        link(&holding(&[&play, &function("warm", [2, 3], "")], &[], ""))
    };
    let nested = made("");
    assert_eq!((nested.form, nested.declared, nested.target_line, nested.source_column), (LinkForm::Made, false, 2, None));
    let declared = made(r#""column":0,"declaredAt":{"line":2,"column":0,"endLine":3,"endColumn":1}"#);
    assert_eq!((declared.form, declared.declared, declared.target_line), (LinkForm::Made, true, 2));
    assert_eq!(declared.source_column.map(Num::get), Some(0), "the column 0 is there");
}

#[test]
fn a_link_to_another_file_keeps_what_its_call_states() {
    let other = holding(&[&function("warm", [3, 4], "")], &[], "");
    let of = |stated: &str| {
        let call = calls("warm", 5, &format!(r#""kind":"cross-file","target":"./match.go"{stated}"#));
        let play = holding(&[&function("play", [1, 9], &call)], &[], "");
        with_run(Given { files: &[(CLUB, &play), (MATCH, &other)], ..Given::default() }, |cx| {
            let link = asked(cx, "play", 5).unwrap().unwrap();
            assert_eq!(link.target_file, cx.file_of(MATCH));
            link.confidence
        })
    };
    assert_eq!(of(""), None, "a call can state none, and so does its link");
    assert_eq!(of(r#","confidence":"INFERRED""#), Some(Confidence::Inferred));
}

#[test]
fn a_bare_call_in_a_class_means_its_own_member() {
    let run = function("run", [2, 4], &calls("warm", 3, ""));
    let club = class("Club", [1, 9], &[run, function("warm", [6, 7], "")], "");
    let beside = function("warm", [20, 21], "");
    let own = holding(&[], &[&club], "");
    assert_eq!(answer(NO_RULE, &own, "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(r#""explicitSelfMembers":true"#, &own, "Club.run", 3), Ok(None), "a bare name is a function there");
    let without = holding(&[], &[&class("Club", [1, 9], &[function("run", [2, 4], &calls("warm", 3, ""))], "")], "");
    assert_eq!(answer(r#""explicitSelfMembers":true"#, &without, "Club.run", 3), Ok(None), "nothing has the name");
    let both = holding(&[&beside], &[&club], "");
    assert_eq!(answer(NO_RULE, &both, "Club.run", 3), found("warm", 20), "a function of the file comes before the member");
    assert_eq!(answer(r#""bareMembersHideFunctions":true"#, &both, "Club.run", 3), found("Club.warm", 6), "a class hides it there");
}

#[test]
fn a_member_of_itself_is_one_of_the_class_of_the_caller() {
    let with = |name: &str| {
        let run = function("run", [2, 4], &calls(name, 3, ""));
        holding(&[], &[&class("Club", [1, 9], &[run, function("warm", [6, 7], "")], "")], "")
    };
    assert_eq!(answer(NO_RULE, &with("this.warm"), "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(NO_RULE, &with("self.warm"), "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(NO_RULE, &with("captain.warm"), "Club.run", 3), Ok(None), "another object");
    assert_eq!(answer(NO_RULE, &with("this.cool"), "Club.run", 3), Ok(None), "nothing of the run is declared under that name");
}

#[test]
fn super_is_the_method_of_the_base_unless_it_is_a_receiver() {
    let with = |also: &[String]| {
        let open = function("open", [2, 5], &list("calls", &[&[call("super", 3, "")], also].concat()));
        let team = class("Team", [20, 29], &[function("open", [22, 23], "")], "");
        let file = holding(&[], &[&class("Club", [1, 9], &[open], r#""extends":"Team""#), &team], "");
        with_run(Given { files: &[(CLUB, &file)], stated: r#""explicitSelfMembers":true"#, ..Given::default() }, |cx| {
            let (file, model) = (cx.file_of(CLUB), cx.run.model());
            let call = &cx.run.analysis(file).classes.of(model)[0].methods.of(model)[0].calls.of(model)[0];
            told(cx, cx.resolve_call_to_definition_body(Site::new(file, cx.name("Club.open"), call, false)))
        })
    };
    assert_eq!(with(&[]), found("Team.open", 22));
    assert_eq!(with(&[call("super(club).open", 3, "")]), Ok(None), "it is the receiver of another call");
}

#[test]
fn a_call_of_a_route_or_a_table_means_no_definition() {
    let of = |name: &str| answer(NO_RULE, &holding(&[&function("play", [1, 9], &calls(name, 5, r#""kind":"api-call""#))], &[], ""), "play", 5);
    assert_eq!(of("fetch"), Ok(None));
    assert_eq!(of("league.fetch"), Ok(None));
    assert_eq!(of("league.table.fetch"), Ok(None));
}

#[test]
fn a_parameter_hides_what_is_imported_under_its_name() {
    let other = holding(&[&function("warm", [3, 4], "")], &[], "");
    let with = |param: &str| {
        let more = format!(r#""params":[{{"name":"{param}"}}],{}"#, calls("warm", 5, FROM_MATCH));
        let play = holding(&[&function("play", [1, 9], &more)], &[], "");
        answer_of(Given { files: &[(CLUB, &play), (MATCH, &other)], ..Given::default() }, "play", 5)
    };
    assert_eq!(with("warm"), Ok(None));
    assert_eq!(with("{ warm }"), Ok(None));
    assert_eq!(with("{ warm: go }"), found("warm", 3), "there it is a key");
    assert_eq!(with("cool"), found("warm", 3));
}

#[test]
fn a_name_that_the_imported_file_does_not_have_is_no_link_to_it() {
    let play = holding(&[&function("play", [1, 9], &calls("warm", 5, FROM_MATCH))], &[], "");
    assert_eq!(answer_of(Given { files: &[(CLUB, &play), (MATCH, "")], ..Given::default() }, "play", 5), Ok(None));
}

#[test]
fn an_import_leads_through_what_its_file_hands_on() {
    let play = holding(&[&function("play", [1, 9], &calls("warm", 5, FROM_MATCH))], &[], "");
    let hands_on = holding(&[], &[], r#""exports":[{"name":"warm","kind":"re-export","line":1,"source":"./pitch.go"}]"#);
    let pitch = holding(&[&function("warm", [30, 31], "")], &[], "");
    let files = [(CLUB, &play[..]), (MATCH, &hands_on[..]), ("pitch.go", &pitch[..])];
    let through = with_run(Given { files: &files, ..Given::default() }, |cx| {
        asked(cx, "play", 5).map(|link| link.map(|link| (cx.run.path(link.target_file).to_owned(), link.target_line)))
    });
    assert_eq!(through, found("pitch.go", 30));
}

#[test]
fn a_member_of_a_module_is_no_member_of_a_class() {
    let with = |functions: &[&str], classes: &[&str]| {
        let more = calls("league.warm", 5, &format!(r#"{FROM_MATCH},"member":"warm","moduleMember":true"#));
        let play = holding(&[&function("play", [1, 9], &more)], &[], "");
        let other = holding(functions, classes, "");
        answer_of(Given { files: &[(CLUB, &play), (MATCH, &other)], ..Given::default() }, "play", 5)
    };
    assert_eq!(with(&[&function("warm", [3, 4], "")], &[]), Ok(None), "the item is looked for under the whole name");
}

#[test]
fn a_definition_that_two_traits_give_is_a_guess() {
    let holds = holding(&[&function("play", [1, 9], &calls("warm", 5, "")), &function("warm", [11, 12], "")], &[], "");
    let of = |flags: u16| {
        let two = |run: &Run, tables: &mut Tables| {
            let (file, name) = (run.file(CLUB).unwrap(), run.texts.keep("warm"));
            tables.symbols.declare(file, name, SymbolDef { flags, ..definition(name, 11) });
        };
        with_tables(Given { files: &[(CLUB, &holds)], ..Given::default() }, two, |cx| asked(cx, "play", 5).unwrap().unwrap().confidence)
    };
    assert_eq!(of(0), Some(Confidence::Extracted));
    assert_eq!(of(SymbolDef::TRAIT_AMBIGUOUS), Some(Confidence::Ambiguous));
}

#[test]
fn a_call_in_a_class_declared_twice_means_the_member_of_the_one_around_it() {
    let club = |[line, end]: [u32; 2], call: u32| {
        class("Club", [line, end], &[function("run", [line + 1, line + 3], &calls("warm", call, "")), function("warm", [line + 5, line + 6], "")], "")
    };
    let holds = holding(&[], &[&club([1, 9], 3), &club([20, 29], 22)], "");
    assert_eq!(answer(NO_RULE, &holds, "Club.run", 3), found("Club.warm", 6));
    assert_eq!(answer(NO_RULE, &holds, "Club.run", 22), found("Club.warm", 25));
}

/// The target of the one call of `play` in `club.go` on what the factory `useCup` of `match.go` gave, asked of the step alone:
/// a dotted name of another file stops before it.
fn from_factory(name: &str, call: &str, factory: &str, more: &str) -> Answer {
    let play = holding(&[&function("play", [1, 9], &calls(name, 5, &fields(&[FROM_MATCH, call])))], &[], "");
    let other = fields(&[
        &holding(
            &[&function("useCup", [10, 30], factory), &function("draw", [12, 14], ""), &function("draw", [40, 41], ""), &function("seats.open", [15, 16], "")],
            &[],
            "",
        ),
        more,
    ]);
    let lists = [(MATCH, other), ("kit.go", holding(&[], &[&class("Kit", [1, 9], &[function("wear", [2, 3], "")], "")], ""))];
    let files = [(CLUB, &play[..]), (lists[0].0, &lists[0].1[..]), (lists[1].0, &lists[1].1[..])];
    with_run(Given { files: &files, ..Given::default() }, |cx| {
        let site = cx.site(CLUB, "play", 5);
        let ControlFlow::Continue(asked) = cx.asked(site)? else { panic!("the name asks for a rule of its own") };
        let found = Found {
            file: cx.file_of(MATCH),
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
        match cx.through_the_factory(site, &asked, found)? {
            ControlFlow::Break(link) => told(cx, Ok(link)),
            ControlFlow::Continue(_) => Ok(None),
        }
    })
}

const VIA: &str = r#""via":"useCup""#;
const RETURNED: &str = r#""returnedMembers":[{"key":"draw","kind":"function"},{"key":"redraw","kind":"function","local":"draw"},{"key":"count","kind":"value"},
    {"key":"close","kind":"inline"},{"key":"seats","kind":"object"},{"key":"rest","kind":"open"},
    {"key":"open","kind":"function"},{"key":"build","kind":"function","local":"factory"}]"#;

#[test]
fn a_member_of_what_a_factory_states_is_the_function_inside() {
    let of = |name: &str, more: &str| from_factory(name, &fields(&[VIA, more]), RETURNED, "");
    assert_eq!([of("cup.draw", ""), of("cup.redraw", ""), of("cup.seats.open", "")], [found("draw", 12), found("draw", 12), found("seats.open", 15)]);
    assert_eq!(of("chairs.open", r#""headMember":"seats""#), found("seats.open", 15), "the caller took the object off the result");
    assert_eq!(of("cup.close", ""), found("useCup", 10), "its calls are those of the factory");
    assert_eq!([of("cup.count", ""), of("cup.lost", "")], [Ok(None), Ok(None)], "never the factory for a plain value");
    assert_eq!(of("cup.rest", ""), found("useCup", 10), "the source does not say what it is");
    let words = [of("cup.open", ""), of("cup.build", "")];
    assert_eq!(words, [found("useCup", 10), found("useCup", 10)], "functions called like the words `open` and `factory` are read as these");
}

#[test]
fn a_factory_that_states_nothing_is_the_target_itself() {
    let of = |name: &str| from_factory(name, VIA, "", "");
    assert_eq!([of("cup.draw"), of("cup.close"), of("cup.seats.open")], [found("draw", 12), found("useCup", 10), found("useCup", 10)]);
    assert_eq!(from_factory("cup.close", "", "", ""), Ok(None), "nobody said that a factory made it");
    let spreads = fields(&[RETURNED, r#""returnedSpreads":["league"]"#]);
    assert_eq!(from_factory("cup.count", VIA, &spreads, ""), found("useCup", 10), "an object that takes in another one is not whole");
}

#[test]
fn what_a_module_exports_as_the_result_of_a_factory_has_its_members() {
    let exports = |name: &str, kind: &str| format!(r#""exports":[{{"name":"{name}","kind":"{kind}","line":50,"factoryOf":"useCup"}}]"#);
    let more = r#""member":"draw""#;
    assert_eq!(from_factory("cup.draw", more, RETURNED, &exports("cup", "variable")), found("draw", 12));
    assert_eq!(from_factory("cup.draw", more, RETURNED, &exports("league", "variable")), Ok(None), "it exports another name");
}
