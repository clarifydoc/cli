//! Files of a few functions with the facts that are read of them, solved as a run solves them.

mod by_hand;
mod known;
mod overloads;
mod places;

use super::solver::{Ground, Kind, Solver};
use super::{solve_value_flow, SolveOptions};
use crate::tail::{FlowHost, HandedNeed, LinkId, Links, Made, ProjectGroups};
use crate::tests::{
    call, calls, class, classes, fields, function, functions, import, imports, list, object, param, params, typed, typed_with, with_run, Given, BY_PATH,
    PATH_HOOKS,
};
use crate::{Cx, Link};
use model::{Confidence, SymbolLinkStrategy};

const CLUB: &str = "src/club.ts";

/// The place `club.kit.wash`: the member `wash` of `club.kit`.
fn cell(written: &str, more: &str) -> String {
    match written.rsplit_once('.') {
        Some((name, member)) => object(&[&format!(r#""name":"{name}","member":"{member}""#), more]),
        None => object(&[&format!(r#""name":"{written}""#), more]),
    }
}

/// `to = function`.
fn seed(to: &str, function: &str, line: u32) -> String {
    seed_in(&cell(to, ""), function, line, "")
}

fn seed_in(to: &str, function: &str, line: u32, more: &str) -> String {
    object(&[&format!(r#""kind":"seed","to":{to},"fn":"{function}","line":{line}"#), more])
}

/// `to = from`.
fn copy(from: &str, to: &str, line: u32) -> String {
    copy_in(from, &cell(to, ""), line, "")
}

fn copy_in(from: &str, to: &str, line: u32, more: &str) -> String {
    object(&[&format!(r#""kind":"copy","from":{},"to":{to},"line":{line}"#, cell(from, "")), more])
}

fn arg(call: &str, line: u32, index: u32, from: &str) -> String {
    arg_with(call, line, index, from, "")
}

fn arg_with(call: &str, line: u32, index: u32, from: &str, more: &str) -> String {
    object(&[&format!(r#""kind":"arg","call":"{call}","line":{line},"index":{index},"from":{}"#, cell(from, "")), more])
}

/// `to = call(…)`.
fn result(call: &str, line: u32, to: &str) -> String {
    format!(r#"{{"kind":"result","call":"{call}","line":{line},"to":{}}}"#, cell(to, ""))
}

fn gives(from: &str, line: u32) -> String {
    format!(r#"{{"kind":"return","from":{},"line":{line}}}"#, cell(from, ""))
}

/// The call runs what the place holds.
fn runs(written: &str, line: u32) -> String {
    runs_in(&cell(written, ""), written, line, "")
}

fn runs_in(cell: &str, call: &str, line: u32, more: &str) -> String {
    object(&[&format!(r#""kind":"invoke","cell":{cell},"call":"{call}","line":{line}"#), more])
}

fn facts(rows: &[String]) -> String {
    list("valueFlow", rows)
}

/// A function of ten lines with these facts.
fn with_facts(name: &str, line: u32, rows: &[String], more: &str) -> String {
    function(name, [line, line + 9], &fields(&[&facts(rows), more]))
}

/// A function of one line that does nothing.
fn plain(name: &str, line: u32) -> String {
    function(name, [line, line], "")
}

/// Functions of one line each, from line 100 on, by a number behind the name.
fn squad(name: &str, count: u32) -> Vec<String> {
    (0..count).map(|number| plain(&format!("{name}{number}"), 100 + number)).collect()
}

/// The link of a call: the caller, the line, the call as it is written, and the target with its line.
type Reached<'a> = (&'a str, u32, &'a str, &'a str, u32);

fn link_of(cx: Cx, (caller, line, written, target, at): Reached) -> Link {
    let file = cx.file_of(CLUB);
    Link::between((file, cx.name(caller), line), cx.name(written), (file, cx.name(target), at).into()).by(SymbolLinkStrategy::Direct)
}

#[derive(Default)]
struct Asked<'a> {
    /// What the manifest of the language states beside [`BY_PATH`].
    stated: &'a str,
    files: &'a [(&'a str, &'a str)],
    links: &'a [Reached<'a>],
    /// What the links say beside that.
    says: Option<fn(&mut Link)>,
    /// The requirements with the methods that answer them, as links of an interface fan-out.
    fanouts: &'a [Reached<'a>],
    options: SolveOptions,
}

impl Asked<'_> {
    fn ask<T>(&self, test: impl FnOnce(&FlowHost) -> T) -> T {
        with_run(Given::of(&PATH_HOOKS, &fields(&[BY_PATH, self.stated]), self.files), |cx| {
            let mut links = Links::default();
            for link in self.links {
                let mut link = link_of(cx, *link);
                self.says.into_iter().for_each(|says| says(&mut link));
                links.add_made(Made { link, call: None });
            }
            let fanouts: Vec<LinkId> = self.fanouts.iter().map(|link| links.keep(link_of(cx, *link), None)).collect();
            test(&FlowHost::new(cx, &mut links, [&fanouts, &[]], &ProjectGroups::default(), self.options).expect("a host"))
        })
    }

    /// The links with what each caller of a function hands it.
    fn solve(&self) -> (Vec<String>, Vec<String>) {
        self.ask(|host| {
            let mut needs = Vec::new();
            let links = solve_value_flow(host, &mut needs).expect("a solve");
            (links.iter().map(|link| shown(host.cx, link)).collect(), needs.iter().map(|need| need_shown(host.cx, need)).collect())
        })
    }
}

/// `play:3 job -> wash`, with a `?` behind a guess and the row of what its callers hand over.
fn shown(cx: Cx, link: &Link) -> String {
    let text = |text| cx.run.texts.get(text);
    let guess = if link.confidence == Some(Confidence::Ambiguous) { "?" } else { "" };
    let need = link.handed.map_or(String::new(), |need| format!(" #{}", need.get()));
    format!("{}:{} {} -> {}{guess}{need}", text(link.source_symbol), link.source_line, text(link.call_name), text(link.target_symbol))
}

fn need_shown(cx: Cx, need: &HandedNeed) -> String {
    let sites: Vec<String> = need.sites.iter().map(|(at, says)| format!(" {}:{says:?}", at.line)).collect();
    format!("{}{}{}", cx.run.texts.get(need.owner.symbol), if need.unknown { "?" } else { "" }, sites.concat())
}

/// The links of one file with these functions and more, where the calls reach this.
fn solved(more: &str, links: &[Reached]) -> Vec<String> {
    Asked { files: &[(CLUB, more)], links, ..Asked::default() }.solve().0
}

/// `play` holds `wash` and hands it to `run`, which runs what it is given.
fn handing(rows: &[String], callee: &[String], callee_params: &str) -> Vec<String> {
    let play = with_facts("play", 1, rows, "");
    let run = with_facts("run", 20, callee, callee_params);
    solved(&functions(&[play, run, plain("wash", 40), plain("job", 41)]), &[("play", 5, "run", "run", 20)])
}

fn job() -> String {
    params(&[param("job", "")])
}

#[test]
fn a_function_goes_through_locals_and_a_parameter_to_the_call_of_it() {
    let rows = [seed("held", "wash", 3), copy("held", "kept", 4), arg("run", 5, 0, "kept")];
    let callee = [copy("job", "inner", 21), runs("inner", 22)];
    assert_eq!(handing(&rows, &callee, &job()), ["run:22 inner -> wash #0"]);
    // Nothing holds a function, so the function `job` of the file is not what runs.
    assert!(handing(&rows[2..], &callee, &job()).is_empty());
}

#[test]
fn a_call_that_names_a_parameter_runs_what_it_holds_without_a_fact() {
    let rows = [seed("held", "wash", 3), arg("run", 5, 0, "held")];
    let ran = |name: &str, more: &str| handing(&rows, &[], &fields(&[&job(), &calls(name, 22, more)]));
    assert_eq!(ran("job", r#""boundLocally":true"#), ["run:22 job -> wash #0"]);
    for more in ["", r#""boundLocally":true,"passed":"argument""#, r#""boundLocally":true,"callbackParam":true"#, r#""boundLocally":true,"read":true"#] {
        assert!(ran("job", more).is_empty(), "{more}");
    }
    assert!(ran("job.kit.wash", r#""boundLocally":true"#).is_empty());
}

#[test]
fn an_argument_goes_to_the_parameter_of_its_name_or_behind_the_receiver() {
    let two = params(&[param("first", ""), param("job", r#""argumentLabel":"doing""#)]);
    let named = |name: &str| handing(&[seed("held", "wash", 3), arg_with("run", 5, 0, "held", &format!(r#""name":"{name}""#))], &[runs("job", 22)], &two);
    assert_eq!(named("doing"), ["run:22 job -> wash #0"]);
    assert!(named("job").is_empty() && named("first").is_empty());
    // A parameter that takes any number holds a list and not the function.
    let any = params(&[param("job", r#""variadic":true"#)]);
    assert!(handing(&[seed("held", "wash", 3), arg("run", 5, 0, "held")], &[runs("job", 22)], &any).is_empty());

    let method = with_facts("run", 21, &[runs("job", 22)], &params(&[param("self", ""), param("job", "")]));
    let play = with_facts("play", 1, &[seed("held", "wash", 3), arg("club.run", 5, 0, "held")], "");
    let file = fields(&[&functions(&[play, plain("wash", 40)]), &classes(&[class("Club", [20, 35], &[method], "")])]);
    assert_eq!(solved(&file, &[("play", 5, "club.run", "Club.run", 21)]), ["Club.run:22 job -> wash #0"]);
}

#[test]
fn the_block_of_a_call_is_what_its_callee_yields_to() {
    let rows = [seed("held", "wash", 3), arg_with("run", 5, 0, "held", r#""name":"&""#)];
    assert_eq!(handing(&rows, &[runs_in(&cell("&", ""), "yield", 22, "")], ""), ["run:22 yield -> wash #0"]);
}

#[test]
fn a_list_hands_its_elements_over() {
    let of = |more: &str| {
        // The name has a value of its own: only so it is a local, and its elements lie beside it.
        let rows = [result("make", 2, "held"), seed_in(r#"{"name":"held","member":"[]"}"#, "wash", 3, ""), arg_with("run", 5, 0, "held", more)];
        handing(&rows, &[runs_in(r#"{"name":"job","member":"[]"}"#, "job", 22, "")], &job())
    };
    assert_eq!(of(r#""elements":true"#), ["run:22 job -> wash #0"]);
    assert!(of("").is_empty());
}

#[test]
fn an_object_hands_its_members_to_the_type_of_the_parameter() {
    let play = with_facts("play", 1, &[result("make", 2, "kit"), seed("kit.wash", "wash", 3), arg("run", 5, 0, "kit")], "");
    let of = |written: &str| {
        let run = with_facts("run", 20, &[], &params(&[typed("given", written)]));
        let late = with_facts("late", 60, &[runs("kit.wash", 61)], &params(&[typed("kit", "Kit")]));
        let file = fields(&[&functions(&[play.clone(), run, late, plain("wash", 40)]), &classes(&[class("Kit", [80, 90], &[], "")])]);
        solved(&file, &[("play", 5, "run", "run", 20)])
    };
    assert_eq!(of("Kit"), ["late:61 kit.wash -> wash"]);
    assert!(of("Other").is_empty());
}

#[test]
fn what_a_function_gives_back_is_what_its_call_gives() {
    let play = with_facts("play", 1, &[result("pick", 3, "held"), runs("held", 4)], "");
    let pick = with_facts("pick", 20, &[seed("own", "wash", 21), gives("own", 22)], "");
    assert_eq!(solved(&functions(&[play, pick, plain("wash", 40)]), &[("play", 3, "pick", "pick", 20)]), ["play:4 held -> wash"]);
}

#[test]
fn a_wrapper_gives_each_call_what_that_call_handed_in() {
    let using = |name: &str, line: u32, of: &str| {
        let rows = [seed("own", of, line), arg("wrap", line + 1, 0, "own"), result("wrap", line + 1, "held"), runs("held", line + 2)];
        with_facts(name, line, &rows, "")
    };
    let wrap = with_facts("wrap", 60, &[gives("job", 61)], &job());
    let file = functions(&[using("home", 1, "wash"), using("away", 20, "park"), wrap, plain("wash", 80), plain("park", 81)]);
    let links = [("home", 2, "wrap", "wrap", 60), ("away", 21, "wrap", "wrap", 60)];
    assert_eq!(solved(&file, &links), ["home:3 held -> wash", "away:22 held -> park"]);
}

#[test]
fn places_that_flow_into_each_other_come_to_an_end() {
    let rows = [seed("a", "wash", 2), copy("a", "b", 3), copy("b", "a", 4), copy("a", "a", 5), runs("b", 6)];
    assert_eq!(solved(&functions(&[with_facts("play", 1, &rows, ""), plain("wash", 40)]), &[]), ["play:6 b -> wash"]);
}

#[test]
fn the_fields_of_a_class_are_one_place_for_all_who_know_the_class() {
    let hold = with_facts("hold", 21, &[seed("this.wash", "wash", 22)], "");
    let play = with_facts("play", 1, &[runs("club.wash", 2), runs("other.wash", 3)], &params(&[typed("club", "Club"), typed("other", "Garage")]));
    let below = class("Cup", [50, 59], &[with_facts("fire", 50, &[runs("self.wash", 51)], "")], r#""extends":"Club""#);
    let own = class("Club", [20, 40], &[hold], &list("properties", &[param("wash", "")]));
    let file = fields(&[&functions(&[play, plain("wash", 45)]), &classes(&[own, below, class("Garage", [60, 61], &[], "")])]);
    assert_eq!(solved(&file, &[]), ["play:2 club.wash -> wash", "Cup.fire:51 self.wash -> wash"]);
}

#[test]
fn a_path_goes_by_the_types_of_the_fields_and_keeps_what_is_typed_in_place() {
    let club = class("Club", [20, 30], &[], &list("properties", &[typed("garage", "Garage"), typed("kit", "{ wash: () => void }"), param("bare", "")]));
    let garage = class("Garage", [31, 40], &[], &list("properties", &[param("park", "")]));
    let of_club = params(&[typed("club", "Club")]);
    let ran = |written: &str| {
        let hold = with_facts(
            "hold",
            1,
            &[seed("own.park", "park", 2), seed("club.kit.wash", "wash", 3), seed("club.bare.wash", "wash", 4)],
            &fields(&[&of_club, &list("localTypes", &[typed("own", "Garage")])]),
        );
        let play = with_facts("play", 11, &[runs(written, 12)], &of_club);
        solved(&fields(&[&functions(&[hold, play, plain("wash", 50), plain("park", 51)]), &classes(&[club.clone(), garage.clone()])]), &[])
    };
    assert_eq!(ran("club.garage.park"), ["play:12 club.garage.park -> park"]);
    assert_eq!(ran("club.kit.wash"), ["play:12 club.kit.wash -> wash"]);
    // A field without a type leads nowhere, and so does a root that nobody knows.
    assert!(ran("club.bare.wash").is_empty() && ran("nobody.kit.wash").is_empty());
}

#[test]
fn a_local_of_two_types_is_of_neither_class() {
    let ran = |second: &str| {
        let own = list("localTypes", &[typed_with("club", "Club", r#""line":2"#), typed_with("club", second, r#""line":5"#)]);
        let hold = with_facts("hold", 1, &[seed("club.wash", "wash", 6)], &own);
        let play = with_facts("play", 11, &[runs("club.wash", 12)], &params(&[typed("club", "Club")]));
        solved(&fields(&[&functions(&[hold, play, plain("wash", 50)]), &classes(&[class("Club", [20, 30], &[], "")])]), &[]).len()
    };
    assert_eq!((ran("Club"), ran("Garage")), (1, 0));
}

#[test]
fn an_event_holds_what_was_put_into_it_through_a_type_above() {
    let events = r#""events":["washed"]"#;
    let above = class("Fixture", [20, 21], &[], events);
    let between = class("Match", [22, 23], &[], r#""extends":"Fixture""#);
    let cup = class("Cup", [24, 40], &[with_facts("fire", 25, &[runs("this.washed", 26)], "")], &fields(&[events, r#""extends":"Match""#]));
    let hold = with_facts("hold", 1, &[seed("fixture.washed", "wash", 2)], &params(&[typed("fixture", "Fixture")]));
    let file = fields(&[&functions(&[hold, plain("wash", 50)]), &classes(&[above, between, cup])]);
    assert_eq!(solved(&file, &[]), ["Cup.fire:26 this.washed -> wash"]);
}

#[test]
fn an_element_without_a_name_fills_the_field_of_its_place() {
    let ran = |index: u32, count: u32, order: &str| {
        let to = cell("Club.of", &format!(r#""positional":{{"index":{index},"count":{count}}}"#));
        let hold = with_facts("hold", 1, &[seed_in(&to, "wash", 2, "")], "");
        let play = with_facts("play", 11, &[runs("club.wash", 12), runs("club.park", 13)], &params(&[typed("club", "Club")]));
        let club = class("Club", [20, 30], &[], &fields(&[&list("properties", &[param("park", ""), param("wash", "")]), order]));
        solved(&fields(&[&functions(&[hold, play, plain("wash", 50)]), &classes(&[club])]), &[])
    };
    let order = r#""fieldOrder":true"#;
    assert_eq!(ran(1, 2, order), ["play:12 club.wash -> wash"]);
    assert!(ran(1, 3, order).is_empty() && ran(2, 2, order).is_empty() && ran(1, 2, "").is_empty());
}

#[test]
fn a_property_that_is_read_by_its_bare_name_owns_its_members() {
    let widget = class("Widget", [20, 22], &[], "");
    let fire = |field: &str| with_facts("fire", 31, &[runs_in(&cell("widget.wash", field), "widget.wash", 32, "")], "");
    let ran = |field: &str| {
        let club = class("Club", [30, 45], &[fire(field)], &list("properties", &[typed("widget", "Widget")]));
        let hold = with_facts("hold", 1, &[seed("own.wash", "wash", 2)], &params(&[typed("own", "Widget")]));
        solved(&fields(&[&functions(&[hold, plain("wash", 50)]), &classes(&[widget.clone(), club])]), &[]).len()
    };
    assert_eq!((ran(r#""field":true"#), ran("")), (1, 0));
}

#[test]
fn a_name_of_the_module_is_one_place_for_the_file() {
    let setup = |rows: &[String]| list("moduleValueFlow", rows);
    let play = with_facts("play", 1, &[runs("held", 2)], "");
    let with =
        |module: &str, hold: &[String]| solved(&fields(&[module, &functions(&[play.clone(), with_facts("hold", 11, hold, ""), plain("wash", 50)])]), &[]);
    assert_eq!(with(&setup(&[seed("held", "wash", 60)]), &[]), ["play:2 held -> wash"]);
    // A function that writes the name binds it itself, but where the fact says that it is the one of the module.
    assert!(with("", &[seed("held", "wash", 12)]).is_empty());
    assert_eq!(with("", &[seed_in(&cell("held", r#""module":true"#), "wash", 12, "")]), ["play:2 held -> wash"]);
    let member = with_facts("play", 1, &[runs("held.wash", 2)], "");
    let file = fields(&[&setup(&[seed("held", "park", 60), seed("held.wash", "wash", 61)]), &functions(&[member, plain("wash", 50), plain("park", 51)])]);
    assert_eq!(solved(&file, &[]), ["play:2 held.wash -> wash"]);
}

/// `play` runs a name that it does not bind, and the other files hold functions in names of their own.
fn beside(cell: &str, bound: &str, stated: &str, others: &[(&str, &[String])]) -> Vec<String> {
    let play = fields(&[bound, &functions(&[with_facts("play", 1, &[runs_in(cell, "ran", 2, "")], "")])]);
    let other = |rows: &[String]| fields(&[&list("moduleValueFlow", rows), &functions(&[plain("wash", 50), plain("park", 51)])]);
    let others: Vec<(&str, String)> = others.iter().map(|(path, rows)| (*path, other(rows))).collect();
    let mut files = vec![(CLUB, play.as_str())];
    files.extend(others.iter().map(|(path, holds)| (*path, holds.as_str())));
    Asked { files: &files, stated, ..Asked::default() }.solve().0
}

#[test]
fn an_imported_name_is_the_one_of_the_file_that_gives_it_out() {
    let kit: &[String] = &[seed("held", "wash", 60), result("make", 61, "jobs"), seed("jobs.park", "park", 62)];
    let ran = |written: &str, more: &str| beside(&cell(written, ""), &imports(&[import("src/kit.ts", more)]), "", &[("src/kit.ts", kit)]);
    assert_eq!(ran("held", r#""specifiers":["held"]"#), ["play:2 ran -> wash"]);
    assert_eq!(ran("jobs.park", r#""specifiers":["jobs"]"#), ["play:2 ran -> park"]);
    assert_eq!(ran("kit.held", r#""specifiers":["kit"],"isNamespace":true"#), ["play:2 ran -> wash"]);
    assert!(ran("held", r#""specifiers":["other"]"#).is_empty());
}

#[test]
fn an_imported_name_that_the_file_gives_a_value_of_its_own_is_of_the_file() {
    let own = |rows: &[String]| fields(&[&imports(&[import("src/kit.ts", r#""specifiers":["held"]"#)]), &list("moduleValueFlow", rows)]);
    let ran = |rows: &[String]| beside(&cell("held", ""), &own(rows), "", &[("src/kit.ts", &[seed("held", "wash", 60)])]);
    assert_eq!(ran(&[]), ["play:2 ran -> wash"]);
    assert!(ran(&[copy("other", "held", 70)]).is_empty());
}

#[test]
fn a_name_of_the_package_is_the_one_of_the_only_file_beside_it_that_binds_it() {
    let shares = r#""directoryNamesShared":true"#;
    let of_package = cell("held", r#""package":true"#);
    let holds: &[String] = &[seed("held", "wash", 60)];
    let ran = |stated: &str, others: &[(&str, &[String])]| beside(&of_package, "", stated, others).len();
    assert_eq!(ran(shares, &[("src/kit.ts", holds), ("src/cup.ts", &[]), ("lib/bay.ts", holds)]), 1);
    assert_eq!(ran(shares, &[("src/kit.ts", holds), ("src/cup.ts", holds)]), 0);
    assert_eq!(ran("", &[("src/kit.ts", holds)]), 0);
}

#[test]
fn a_struct_without_an_initializer_takes_its_arguments_by_the_names_of_its_fields() {
    let filled = |label: &str, member: &str| {
        let rows = [seed("own", "wash", 2), arg_with("Club", 3, 0, "own", &format!(r#""name":"{label}""#))];
        let late = with_facts("late", 11, &[runs(&format!("club.{member}"), 12)], &params(&[typed("club", "Club")]));
        let fields_of = list("properties", &[param("wash", ""), param("fixed", r#""isStatic":true"#)]);
        let file = fields(&[&functions(&[with_facts("play", 1, &rows, ""), late, plain("wash", 50)]), &classes(&[class("Club", [20, 30], &[], &fields_of)])]);
        solved(&file, &[("play", 3, "Club", "Club", 20)])
    };
    assert_eq!(filled("wash", "wash"), ["late:12 club.wash -> wash"]);
    assert!(filled("fixed", "fixed").is_empty() && filled("other", "other").is_empty());
}

#[test]
fn functions_of_one_name_have_their_own_locals() {
    let own = |line: u32, of: &str| with_facts("play", line, &[seed("held", of, line + 1), runs("held", line + 2)], "");
    let file = functions(&[own(1, "wash"), own(20, "park"), plain("wash", 50), plain("park", 51)]);
    assert_eq!(solved(&file, &[]), ["play:3 held -> wash", "play:22 held -> park"]);
}

#[test]
fn storage_that_outlives_the_run_of_a_wrapper_gives_a_guess() {
    let using = |name: &str, line: u32, of: &str| {
        let rows = [seed("own", of, line), arg("wrap", line + 1, 0, "own"), result("wrap", line + 1, "held"), runs("held", line + 2)];
        with_facts(name, line, &rows, "")
    };
    let ran = |more: &str| {
        let wrap = with_facts("wrap", 60, &[copy_in("job", &cell("last", more), 61, ""), gives("last", 62)], &job());
        let file = functions(&[using("home", 1, "wash"), using("away", 20, "park"), wrap, plain("wash", 80), plain("park", 81)]);
        solved(&file, &[("home", 2, "wrap", "wrap", 60), ("away", 21, "wrap", "wrap", 60)])
    };
    assert_eq!(ran(""), ["home:3 held -> wash", "away:22 held -> park"]);
    // Each call reads what the other one left there.
    let all = |guess: &str| {
        [("home:3", "wash", ""), ("home:3", "park", guess), ("away:22", "wash", guess), ("away:22", "park", "")]
            .map(|(at, to, guess)| format!("{at} held -> {to}{guess}"))
    };
    assert_eq!(ran(r#""kept":true"#), all(""));
    // The object of a local can be an older one.
    assert_eq!(ran(r#""into":true"#), all("?"));
}

#[test]
fn a_value_counts_only_where_its_type_is_one_of_functions() {
    let play = |more: &str| with_facts("play", 1, &[seed("own", "wash", 2), copy_in("own", &cell("held", ""), 3, more), runs("held", 4)], "");
    let ran = |more: &str| solved(&fields(&[&functions(&[play(more), plain("wash", 50)]), &classes(&[class("Kit", [20, 30], &[], "")])]), &[]).len();
    assert_eq!((ran(""), ran(r#""ifFnType":"Kit""#)), (1, 0));
}

#[test]
fn a_closure_reads_the_names_of_the_nearest_function_around_it() {
    let ran = |inner: &str| {
        let outer = with_facts("outer", 1, &[seed("held", "park", 2)], "");
        let middle = function("middle", [3, 8], &facts(&[seed("held", "wash", 4)]));
        let file =
            functions(&[outer, middle, function("<job@5>", [5, 6], &fields(&[&facts(&[runs("held", 6)]), inner])), plain("wash", 50), plain("park", 51)]);
        solved(&file, &[])
    };
    assert_eq!(ran(""), ["<job@5>:6 held -> wash"]);
    assert!(ran(&params(&[param("held", "")])).is_empty());
    assert!(ran(&params(&[param("{ held, kit: other }", "")])).is_empty());
}

#[test]
fn functions_that_share_a_line_hold_each_other_by_their_columns() {
    let at = |name: &str, columns: [u32; 2], rows: &[String]| {
        function(name, [1, 1], &fields(&[&format!(r#""column":{},"endColumn":{}"#, columns[0], columns[1]), &facts(rows)]))
    };
    let ran = |inner: [u32; 2]| {
        let file = functions(&[at("outer", [10, 60], &[seed("held", "wash", 1)]), at("inner", inner, &[runs("held", 1)]), plain("wash", 50)]);
        solved(&file, &[]).len()
    };
    assert_eq!([ran([20, 40]), ran([70, 90]), ran([1, 90])], [1, 0, 0]);
}

/// `play` puts this many functions into one place and runs it. A local behind it is run too.
fn crowd(count: u32, more: &[String]) -> Vec<String> {
    let mut rows: Vec<String> = (0..count).map(|number| seed("held", &format!("wash{number}"), 2)).collect();
    rows.extend(more.iter().cloned());
    rows.extend([copy("held", "behind", 3), runs("held", 4), runs("behind", 5)]);
    let mut all = squad("wash", count);
    all.extend([with_facts("play", 1, &rows, ""), plain("park", 90), plain("<late@91>", 91)]);
    solved(&functions(&all), &[])
}

#[test]
fn more_than_four_functions_are_guesses_and_more_than_thirty_two_say_nothing() {
    let guesses = |links: &[String]| links.iter().filter(|link| link.ends_with('?')).count();
    let of = |count| {
        let links = crowd(count, &[]);
        (links.len(), guesses(&links))
    };
    assert_eq!([of(4), of(5), of(32), of(33)], [(8, 0), (10, 10), (64, 64), (0, 0)]);
}

#[test]
fn a_place_that_is_too_full_gives_up_the_functions_written_in_place_first() {
    // 31 functions with a name, one written in place, one more with a name: that one takes the place of the nameless one.
    let links = crowd(31, &[seed("held", "<late@91>", 2), seed("held", "park", 2)]);
    assert_eq!(links.len(), 64);
    assert!(links.iter().all(|link| !link.contains("<late")) && links.iter().any(|link| link.contains("park")));
    // One written in place that finds no room leaves the others.
    let links = crowd(32, &[seed("held", "<late@91>", 2)]);
    assert_eq!((links.len(), links.iter().any(|link| link.contains("<late"))), (64, false));
}

#[test]
fn a_wrapper_written_in_place_never_calls_itself() {
    let ran = |name: &str| {
        let own = with_facts(name, 20, &[runs("held", 21)], "");
        solved(&fields(&[&list("moduleValueFlow", &[seed("held", name, 60)]), &functions(&[own])]), &[]).len()
    };
    assert_eq!((ran("<late@20>"), ran("again")), (0, 1));
}

#[test]
fn a_nearer_name_is_what_the_call_runs() {
    let ran = |more: &str| {
        let play = with_facts("play", 1, &[seed("held", "wash", 2), runs_in(&cell("held", ""), "held", 3, more)], "");
        solved(&functions(&[play, plain("wash", 40)]), &[]).len()
    };
    assert_eq!([ran(""), ran(r#""nearer":true"#), ran(r#""unresolved":true"#)], [1, 0, 0]);
}

#[test]
fn production_code_reaches_no_function_of_a_test() {
    let holder = |path: &str| {
        let own = fields(&[
            &functions(&[with_facts("fire", 21, &[runs("club.wash", 22)], &params(&[typed("club", "Club")])), plain("park", 40)]),
            &classes(&[class("Club", [1, 9], &[], "")]),
        ]);
        let test =
            functions(&[with_facts("play", 1, &[seed("own.wash", "wash", 2), runs("own.wash", 3)], &params(&[typed("own", "Club")])), plain("wash", 30)]);
        Asked { files: &[(CLUB, &own), (path, &test)], ..Asked::default() }.solve().0
    };
    assert_eq!(holder("src/kit.ts"), ["fire:22 club.wash -> wash", "play:3 own.wash -> wash"]);
    assert_eq!(holder("src/kit.test.ts"), ["play:3 own.wash -> wash"]);
}

/// A lambda in `held` that calls these functions of the file, each with what the fact says beside its lambda.
fn lambda(calls: &[(&str, &str)], more: &[String]) -> Vec<String> {
    let of_lambda = |(name, more): &(&str, &str)| seed_in(&cell("held", ""), name, 2, &fields(&[r#""lambda":"1""#, more]));
    let mut rows: Vec<String> = calls.iter().map(of_lambda).collect();
    rows.extend(more.iter().cloned());
    rows.push(runs("held", 4));
    let mut all = squad("wash", 6);
    all.push(with_facts("play", 1, &rows, ""));
    solved(&functions(&all), &[])
}

#[test]
fn a_lambda_stands_for_four_functions_at_most() {
    let own = [("wash0", ""), ("wash1", ""), ("wash2", ""), ("wash3", ""), ("wash4", "")];
    assert_eq!([lambda(&own[..4], &[]).len(), lambda(&own, &[]).len()], [4, 0]);
    // A name of a library counts nothing, and one function counts once.
    assert_eq!(lambda(&[own[0], ("library", ""), own[1], own[2], own[3], own[3]], &[]).len(), 4);
    // What it copies counts too, a value once however often.
    let copied = |from: &str| copy_in(from, &cell("held", ""), 3, r#""lambda":"1""#);
    assert_eq!(lambda(&own[..3], &[copied("other"), copied("other")]).len(), 3);
    assert_eq!(lambda(&own[..3], &[copied("other"), copied("another")]).len(), 0);
}

#[test]
fn what_a_lambda_hands_on_is_run_by_who_takes_it() {
    let within = r#""within":["wash5"]"#;
    let own = [("wash0", ""), ("wash1", ""), ("wash2", ""), ("wash3", within), ("wash4", within)];
    assert_eq!(lambda(&own, &[]).len(), 3);
    // One that the body calls itself as well stays.
    assert_eq!(lambda(&[own[0], own[1], own[2], own[3], ("wash3", ""), own[4]], &[]).len(), 4);
    // What it hands to a library it hands to nobody that is known.
    let unknown = r#""within":["library"]"#;
    assert_eq!(lambda(&[own[0], own[1], own[2], ("wash3", unknown), ("wash4", unknown)], &[]).len(), 0);
}

/// `play` calls `run` again and again, each time with another function. Only the first call has a link.
fn repeated(count: u32, options: SolveOptions) -> (Vec<String>, Vec<String>) {
    let rows: Vec<String> =
        (0..count).flat_map(|at| [seed(&format!("own{at}"), &format!("wash{at}"), 2), arg("run", 3 + at, 0, &format!("own{at}"))]).collect();
    let mut all = squad("wash", count);
    all.extend([with_facts("play", 1, &rows, ""), with_facts("run", 80, &[runs("job", 81)], &job())]);
    Asked { files: &[(CLUB, &functions(&all))], links: &[("play", 3, "run", "run", 80)], options, ..Asked::default() }.solve()
}

#[test]
fn a_later_call_of_a_name_hands_its_own_argument_over() {
    let (links, needs) = repeated(3, SolveOptions::default());
    assert_eq!(links, ["run:81 job -> wash0 #0", "run:81 job -> wash1 #1", "run:81 job -> wash2 #2"]);
    assert_eq!(needs.len(), 3);
    // The function has a row for the first of the calls, which stands for the later ones too.
    assert_eq!(needs[0], "run 3:Hands");
}

#[test]
fn what_the_first_call_handed_over_stays_where_the_later_ones_are_too_many() {
    let (links, needs) = repeated(33, SolveOptions::default());
    assert_eq!(links, ["run:81 job -> wash0 #0"]);
    // Only the plain solve says it, and it did not read the later calls.
    assert_eq!(needs, ["run 3:Hands"]);
}

#[test]
fn a_function_that_shares_its_name_takes_nothing_from_a_later_call() {
    let rows = [seed("a", "wash", 2), seed("b", "park", 2), arg("run", 3, 0, "a"), arg("run", 4, 0, "b")];
    let play = with_facts("play", 1, &rows, "");
    let ran = |links: &[Reached], other: &str| {
        let run = |name: &str, line| with_facts(name, line, &[runs("job", line + 1)], &job());
        solved(&functions(&[play.clone(), run("run", 20), run(other, 60), plain("wash", 40), plain("park", 41)]), links)
    };
    let one = ("play", 3, "run", "run", 20);
    assert_eq!(ran(&[one], "walk").len(), 2);
    assert_eq!(ran(&[one], "run(Club)"), ["run:21 job -> wash #0"]);
    // Two that the first call can reach: the arguments of the later one would choose, and nobody asks them.
    assert_eq!(ran(&[one, ("play", 3, "run", "walk", 60)], "walk"), ["run:21 job -> wash #0", "walk:61 job -> wash #1"]);
}

/// `play` calls the requirement `Fixture.run`, which the methods of this many classes answer.
fn required(count: u32, options: SolveOptions) -> Vec<String> {
    let run = |line: u32| with_facts("run", line, &[runs("job", line + 1)], &job());
    let mut all = vec![class("Fixture", [20, 39], &[with_facts("run", 20, &[], &params(&[param("task", "")]))], r#""kind":"interface""#)];
    let names: Vec<String> = (0..count).map(|at| format!("Match{at}")).collect();
    all.extend(names.iter().zip(0..).map(|(name, at)| class(name, [100 + at * 20, 119 + at * 20], &[run(100 + at * 20)], "")));
    let play = with_facts("play", 1, &[seed("own", "wash", 2), arg("fixture.run", 3, 0, "own"), runs("own", 4)], "");
    let methods: Vec<String> = names.iter().map(|name| format!("{name}.run")).collect();
    let fanouts: Vec<Reached> = methods.iter().zip(0..).map(|(method, at)| ("Fixture.run", 20, "run", method.as_str(), 100 + at * 20)).collect();
    let file = fields(&[&functions(&[play, plain("wash", 60)]), &classes(&all)]);
    Asked { files: &[(CLUB, &file)], links: &[("play", 3, "fixture.run", "Fixture.run", 20)], fanouts: &fanouts, options, ..Asked::default() }.solve().0
}

#[test]
fn what_a_requirement_is_given_goes_to_the_methods_that_answer_it() {
    assert_eq!(required(2, SolveOptions::default()), ["play:4 own -> wash", "Match0.run:101 job -> wash #0", "Match1.run:121 job -> wash #1"]);
    assert_eq!([required(8, SolveOptions::default()).len(), required(9, SolveOptions::default()).len()], [9, 1]);
}

#[test]
fn a_method_hands_nothing_to_its_own_class() {
    let run = |line: u32, more: &[String]| with_facts("run", line, &[&[runs("job", line + 1)], more].concat(), &job());
    let ran = |class_of_call: &str| {
        let above = class("Fixture", [20, 39], &[with_facts("run", 20, &[], &job())], r#""kind":"interface""#);
        // `Cup.run` hands a function of its own to the fixture that it holds.
        let own = [seed("own", "wash", 102), arg("this.inner.run", 103, 0, "own")];
        let all = [above, class("Cup", [100, 119], &[run(100, &own)], ""), class("Match", [120, 139], &[run(120, &[])], "")];
        let fanouts = [("Fixture.run", 20, "run", "Cup.run", 100), ("Fixture.run", 20, "run", "Match.run", 120)];
        let links = [(class_of_call, 103, "this.inner.run", "Fixture.run", 20)];
        Asked { files: &[(CLUB, &fields(&[&functions(&[plain("wash", 60)]), &classes(&all)]))], links: &links, fanouts: &fanouts, ..Asked::default() }.solve().0
    };
    assert_eq!(ran("Cup.run"), ["Match.run:121 job -> wash #0"]);
}

const fn steps(base_budget: u64) -> SolveOptions {
    SolveOptions { base_budget, budget_per_fact: 0 }
}

/// How many links there are with each budget, from none on, each number once.
fn counts(solve: impl Fn(SolveOptions) -> usize) -> Vec<usize> {
    let mut counts: Vec<usize> = (0..60).map(|base| solve(steps(base))).collect();
    counts.dedup();
    counts
}

#[test]
fn a_solve_that_spends_its_steps_says_nothing_and_never_a_part() {
    assert_eq!(counts(|options| repeated(1, options).0.len()), [0, 1]);
    // The first solve is through before the one with the later calls: what it found stands.
    let all = counts(|options| repeated(3, options).0.len());
    assert_eq!(all, [0, 1, 3]);
}

#[test]
fn what_was_found_stands_where_the_steps_end_at_the_methods_of_a_requirement() {
    assert_eq!(counts(|options| required(3, options).len()), [0, 1, 4]);
}

#[test]
fn each_fact_buys_its_steps() {
    let of = |budget_per_fact| repeated(1, SolveOptions { base_budget: 0, budget_per_fact }).0.len();
    assert_eq!((of(0), of(200)), (0, 1));
}

#[test]
fn a_spent_solve_asks_for_another_one_only_where_a_call_is_repeated() {
    let again = |count: u32| {
        let rows: Vec<String> =
            (0..count).flat_map(|at| [seed(&format!("own{at}"), &format!("wash{at}"), 2), arg("run", 3 + at, 0, &format!("own{at}"))]).collect();
        let mut all = squad("wash", count);
        all.extend([with_facts("play", 1, &rows, ""), with_facts("run", 80, &[runs("job", 81)], &job())]);
        let file = functions(&all);
        Asked { files: &[(CLUB, &file)], links: &[("play", 3, "run", "run", 80)], options: steps(0), ..Asked::default() }.ask(|host| {
            let ground = Ground::of(host.cx).expect("the facts");
            let solved = Solver::new(host, &ground, Kind::default()).solve(&mut Vec::new(), |_| panic!("it never came so far")).expect("a solve");
            (solved.links.len(), solved.again)
        })
    };
    assert_eq!([again(1), again(2)], [(0, false), (0, true)]);
}

#[test]
fn a_run_without_facts_has_no_links() {
    let play = function("play", [1, 9], &list("calls", &[call("job", 3, r#""boundLocally":true"#)]));
    assert!(solved(&functions(&[play, plain("job", 20)]), &[]).is_empty());
}
