//! Calls of a name that a file has more than once: which of the functions takes what is handed over.

use super::super::callees::Which;
use super::*;
use model::Num;

/// The link was settled on the overload that begins on its line.
fn settled(link: &mut Link) {
    link.overload = true;
}

/// `play` hands `wash` to `run`, which the file has at the lines 20 and 40, with a parameter of these types.
fn handed_to(types: [&str; 2], more: &str, says: Option<fn(&mut Link)>) -> Vec<String> {
    let play = with_facts("play", 1, &[seed("own", "wash", 2), arg_with("run", 3, 0, "own", more)], "");
    let run =
        |line: u32, of: &str| with_facts("run", line, &[runs("job", line + 1)], &params(&[typed_with("job", of, &format!(r#""argumentLabel":"by{of}""#))]));
    let file = functions(&[play, run(20, types[0]), run(40, types[1]), plain("wash", 80)]);
    Asked { files: &[(CLUB, &file)], links: &[("play", 3, "run", "run", 40)], says, ..Asked::default() }.solve().0
}

#[test]
fn an_argument_goes_to_the_overload_that_the_call_was_settled_on() {
    let (first, second) = ("run:21 job -> wash #0", |need: u32| format!("run:41 job -> wash #{need}"));
    // The link names the second one, whether or not it says so itself.
    assert_eq!([None, Some(settled as fn(&mut Link))].map(|says| handed_to(["Car", "Club"], "", says)), [[second(0)], [second(0)]]);
    // Two that take the same are one function to whoever calls.
    assert_eq!(handed_to(["Club", "Club"], "", Some(settled)), [first, &second(1)]);
    // A line on which none begins says nothing, and then each is meant.
    let elsewhere = |link: &mut Link| (link.overload, link.target_line) = (true, 77);
    assert_eq!(handed_to(["Car", "Club"], "", Some(elsewhere)).len(), 2);
}

#[test]
fn an_argument_with_a_name_goes_to_the_overload_that_has_it() {
    let named = |name: &str, says| handed_to(["Car", "Club"], &format!(r#""name":"{name}""#), says);
    assert_eq!(named("byClub", Some(settled)), ["run:41 job -> wash #0"]);
    // The one that was settled on takes no such name, and the other one does.
    assert_eq!(named("byCar", Some(settled)), ["run:21 job -> wash #0"]);
    // Where none does, no parameter has the name.
    assert!(named("byGarage", Some(settled)).is_empty());
}

#[test]
fn twins_of_a_line_are_told_apart_by_their_columns() {
    let at = |column: u32, rows: &[String], more: &str| {
        function("run", [20, 20], &fields(&[&format!(r#""column":{column},"endColumn":{}"#, column + 20), &facts(rows), more]))
    };
    let ran = |says| {
        let play = with_facts("play", 1, &[seed("own", "wash", 2), arg("run", 3, 0, "own")], "");
        let file = functions(&[play, at(0, &[runs("job", 20)], &job()), at(40, &[runs("job", 20)], &job()), plain("wash", 80)]);
        Asked { files: &[(CLUB, &file)], links: &[("play", 3, "run", "run", 20)], says, ..Asked::default() }.ask(|host| {
            let links = solve_value_flow(host, &mut Vec::new()).expect("a solve");
            links.iter().map(|link| link.source_column.map(Num::get)).collect::<Vec<_>>()
        })
    };
    assert_eq!(ran(Some(|link: &mut Link| link.target_column = Num::new(40))), [Some(40)]);
    assert_eq!(ran(Some(|link: &mut Link| link.target_column = Num::new(0))), [Some(0)]);
    assert_eq!(ran(None), [Some(0), Some(40)]);
}

#[test]
fn a_class_takes_its_arguments_through_its_constructor() {
    let ran = |name: &str| {
        let play = with_facts("play", 1, &[seed("own", "wash", 2), arg("Club", 3, 0, "own")], "");
        let first = with_facts(name, 21, &[runs("job", 22)], &job());
        let file = fields(&[&functions(&[play, plain("wash", 80)]), &classes(&[class("Club", [20, 40], &[first], "")])]);
        solved(&file, &[("play", 3, "Club", "Club", 20)])
    };
    for name in ["constructor", "__init__", "__construct", "init", "new", "Club"] {
        assert_eq!(ran(name), [format!("Club.{name}:22 job -> wash #0")]);
    }
    assert!(ran("open").is_empty());
}

#[test]
fn a_call_of_an_interface_may_run_the_default_in_another_part_of_its_type() {
    let part = |line: u32, of: &str, rows: &[String], more: &str| {
        class("Fixture", [line, line + 9], &[with_facts("run", line + 1, rows, &params(&[typed("job", of)]))], more)
    };
    let ran = |kind: &str, of: &str| {
        let play = with_facts("play", 1, &[seed("own", "wash", 2), arg("fixture.run", 3, 0, "own")], "");
        let parts = [part(20, "Car", &[], kind), part(40, of, &[runs("job", 42)], r#""extension":true"#), class("Car", [60, 61], &[], "")];
        let file = fields(&[&functions(&[play, plain("wash", 80)]), &classes(&parts)]);
        Asked { files: &[(CLUB, &file)], links: &[("play", 3, "fixture.run", "Fixture.run", 21)], says: Some(settled), ..Asked::default() }.solve().0
    };
    let interface = r#""kind":"interface""#;
    assert_eq!(ran(interface, "Garage"), ["Fixture.run:42 job -> wash #0"]);
    assert!(ran("", "Garage").is_empty());
}

#[test]
fn a_later_call_of_a_method_is_read_only_where_the_class_has_it_once() {
    let ran = |other: &str| {
        let rows = [seed("a", "wash", 2), seed("b", "park", 2), arg("club.run", 3, 0, "a"), arg("club.run", 4, 0, "b")];
        let run = |name: &str, line: u32| with_facts(name, line, &[runs("job", line + 1)], &job());
        let club = class("Club", [20, 60], &[run("run", 21), run(other, 41)], "");
        let file = fields(&[&functions(&[with_facts("play", 1, &rows, ""), plain("wash", 80), plain("park", 81)]), &classes(&[club])]);
        solved(&file, &[("play", 3, "club.run", "Club.run", 21)]).len()
    };
    assert_eq!([ran("walk"), ran("run(Club)")], [2, 1]);
}

#[test]
fn only_a_link_that_calls_says_what_its_call_reaches() {
    use model::SymbolLinkRelation;
    let rows = [seed("own", "wash", 2), arg("run", 3, 0, "own")];
    let file = functions(&[with_facts("play", 1, &rows, ""), with_facts("run", 20, &[runs("job", 21)], &job()), plain("wash", 80)]);
    let ran = |says| Asked { files: &[(CLUB, &file)], links: &[("play", 3, "run", "run", 20)], says: Some(says), ..Asked::default() }.solve().0.len();
    assert_eq!(ran(|link| link.relation = SymbolLinkRelation::Instantiates), 1);
    assert_eq!(ran(|link| link.relation = SymbolLinkRelation::Dispatch), 1);
    assert_eq!(ran(|link| link.relation = SymbolLinkRelation::Reference), 0);
    assert_eq!(ran(|link| link.navigational = true), 0);
}

#[test]
fn an_argument_with_a_name_goes_by_the_parameters_of_the_method_that_runs() {
    let ran = |stated: &str| {
        // The requirement calls `job` the second one, and the method that answers it has it first.
        let above = class("Fixture", [20, 29], &[with_facts("run", 21, &[], &params(&[param("task", ""), param("job", "")]))], r#""kind":"interface""#);
        let below = with_facts("run", 31, &[runs("job", 32), runs("task", 33)], &params(&[param("job", ""), param("task", "")]));
        let play = with_facts("play", 1, &[seed("own", "wash", 2), arg_with("fixture.run", 3, 0, "own", r#""name":"job""#)], "");
        let file = fields(&[&functions(&[play, plain("wash", 80)]), &classes(&[above, class("Match", [30, 44], &[below], "")])]);
        let (links, fanouts) = ([("play", 3, "fixture.run", "Fixture.run", 21)], [("Fixture.run", 21, "run", "Match.run", 31)]);
        Asked { files: &[(CLUB, &file)], links: &links, fanouts: &fanouts, stated, ..Asked::default() }.solve().0
    };
    assert_eq!(ran(""), ["Match.run:32 job -> wash #0"]);
    assert_eq!(ran(r#""namedArgumentsByDeclaredType":true"#), ["Match.run:33 task -> wash #0"]);
}

#[test]
fn what_a_call_of_a_held_requirement_is_given_goes_to_the_methods_too() {
    // `call` holds the requirement only once the methods were given what the first call hands over.
    let above = class("Fixture", [20, 29], &[with_facts("run", 21, &[], &job())], r#""kind":"interface""#);
    let next = with_facts("run", 31, &[seed("own", "wash", 32), arg("job", 33, 0, "own"), runs("job", 33)], &job());
    let last = with_facts("open", 51, &[runs("job", 52)], &job());
    let all = [above, class("Match", [30, 44], &[next], ""), class("Gate", [50, 64], &[], r#""kind":"interface""#), class("Cup", [70, 85], &[last], "")];
    let gate = with_facts("Gate.open", 55, &[], &job());
    let play = with_facts("play", 1, &[seed("own", "Gate.open", 2), arg("fixture.run", 3, 0, "own")], "");
    let file = fields(&[&functions(&[play, gate, plain("wash", 90)]), &classes(&all)]);
    let links = [("play", 3, "fixture.run", "Fixture.run", 21)];
    let fanouts = [("Fixture.run", 21, "run", "Match.run", 31), ("Gate.open", 55, "open", "Cup.open", 51)];
    let (links, _) = Asked { files: &[(CLUB, &file)], links: &links, fanouts: &fanouts, ..Asked::default() }.solve();
    assert_eq!(links, ["Match.run:33 job -> Gate.open #0", "Cup.open:52 job -> wash #1"]);
}

#[test]
fn a_target_in_one_of_two_classes_of_a_name_is_the_members_of_that_class() {
    let part = |line: u32, more: &str| class("Club", [line, line + 19], &[plain("run", line + 1), plain("run", line + 2)], more);
    let file = fields(&[&functions(&[with_facts("play", 1, &[seed("own", "wash", 2)], "")]), &classes(&[part(20, ""), part(40, r#""typeParameters":["T"]"#)])]);
    let told = |stated: &str| {
        with_run(Given { stated, files: &[(CLUB, &file)], ..Given::default() }, |cx| {
            let mut links = Links::default();
            let host = FlowHost::new(cx, &mut links, [&[], &[]], &ProjectGroups::default(), SolveOptions::default()).expect("a host");
            let ground = Ground::of(cx).expect("the facts");
            let solver = Solver::new(&host, &ground, Kind::default());
            let run = (cx.file_of(CLUB), cx.name("Club.run"));
            let lines = |lines: Option<&[u32]>, at: u32| match solver.callee_at(run, lines, at) {
                Which::Lines(lines) => lines.to_vec(),
                _ => Vec::new(),
            };
            [lines(None, 21), lines(None, 42), lines(None, 77), lines(Some(&[42, 77]), 21), lines(Some(&[77]), 21)]
        })
    };
    assert_eq!(told(r#""typeParameterCountNamesClass":true"#), [vec![21, 22], vec![41, 42], vec![], vec![42], vec![]]);
    // Where the number of type parameters tells no class, the two are one.
    assert_eq!(told(""), [vec![], vec![], vec![], vec![42], vec![]]);
}
