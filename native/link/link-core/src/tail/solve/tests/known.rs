//! What a solve says of the callers of a function: which hand the other one over, and where nobody can tell.

use super::super::handed::HandedGraph;
use super::super::keys::Cell;
use super::super::links::{count_names, written_name};
use super::*;
use crate::tail::values::host::HeldTarget;

/// `home` hands `wash` to `run`, and `away` what these facts put into `own`. What the callers of `run` must hand over for `wash`.
fn away_with(rows: &[String]) -> String {
    beside_run(rows, &plain("walk", 90))
}

/// The same with one more function in the file.
fn beside_run(rows: &[String], more: &str) -> String {
    let home = with_facts("home", 1, &[seed("own", "wash", 2), arg("run", 3, 0, "own")], "");
    let away = with_facts("away", 20, &[rows, &[arg("run", 29, 0, "own")]].concat(), "");
    let run = with_facts("run", 40, &[runs("job", 41)], &job());
    let pick = with_facts("pick", 60, &[gives("none", 61)], "");
    let given = functions(&[home, away, run, pick, plain("wash", 80), plain("park", 81), more.into()]);
    let links = [("home", 3, "run", "run", 40), ("away", 29, "run", "run", 40), ("away", 22, "pick", "pick", 60)];
    let (_, needs) = Asked { files: &[(CLUB, &given)], links: &links, ..Asked::default() }.solve();
    needs[0].clone()
}

const TOLD: &str = "run 3:Hands 29:Other";
const OPEN: &str = "run 3:Hands";

#[test]
fn a_caller_that_hands_another_function_is_told_from_one_that_nobody_knows() {
    assert_eq!(away_with(&[seed("own", "park", 21)]), TOLD);
    assert_eq!(away_with(&[]), OPEN);
    // One thing that nobody can name is enough, on its own or through another place.
    let park = seed("own", "park", 21);
    let of = |more: &[String]| away_with(&[std::slice::from_ref(&park), more].concat());
    assert_eq!(of(&[seed("own", "library", 22)]), OPEN);
    assert_eq!(of(&[seed("before", "library", 22), copy("before", "own", 23)]), OPEN);
    assert_eq!(of(&[copy("nobody", "own", 22)]), OPEN);
    // The result of a call that nobody resolved, and one of a function that gives back nothing known.
    assert_eq!(of(&[result("make", 22, "own")]), OPEN);
    assert_eq!(of(&[result("pick", 22, "own")]), OPEN);
}

#[test]
fn a_value_without_a_function_leaves_the_place_as_known_as_it_was() {
    let of = |more: &str, line: u32| away_with(&[seed("own", "park", 21), copy_in(more, &cell("own", ""), line, "")]);
    assert_eq!(of("<literal>", 22), TOLD);
    // A seed and a copy of one name on one line say one thing, and the seed is known.
    assert_eq!([of("park", 21), of("park", 22)], [TOLD, OPEN]);
}

#[test]
fn a_lambda_that_calls_too_much_leaves_its_place_open() {
    let many = |count: u32| -> Vec<String> {
        let calls = (0..count).map(|at| seed_in(&cell("own", ""), &format!("kick{at}"), 22, r#""lambda":"1""#));
        [seed("own", "park", 21)].into_iter().chain(calls).collect()
    };
    let kicks = |count: u32| {
        let home = with_facts("home", 1, &[seed("own", "wash", 2), arg("run", 3, 0, "own")], "");
        let away = with_facts("away", 20, &[&many(count)[..], &[arg("run", 29, 0, "own")]].concat(), "");
        let mut all = vec![home, away, with_facts("run", 40, &[runs("job", 41)], &job()), plain("wash", 80), plain("park", 81)];
        all.extend((0..5).map(|at| plain(&format!("kick{at}"), 90 + at)));
        let links = [("home", 3, "run", "run", 40), ("away", 29, "run", "run", 40)];
        Asked { files: &[(CLUB, &functions(&all))], links: &links, ..Asked::default() }.solve().1[0].clone()
    };
    assert_eq!([kicks(4), kicks(5)], [TOLD, OPEN]);
}

/// `home` hands the method of the second class over and `away` that of the first. Whether `away` may run the second one too.
fn may_run([held, handed]: [&str; 2], all: &[String]) -> bool {
    let home = with_facts("home", 1, &[seed("own", handed, 2), arg("run", 3, 0, "own")], "");
    let away = with_facts("away", 20, &[seed("own", held, 21), arg("run", 29, 0, "own")], "");
    let given = fields(&[&functions(&[home, away, with_facts("run", 40, &[runs("job", 41)], &job())]), &classes(all)]);
    let links = [("home", 3, "run", "run", 40), ("away", 29, "run", "run", 40)];
    let (links, needs) = Asked { files: &[(CLUB, &given)], links: &links, ..Asked::default() }.solve();
    assert_eq!(links.len(), 2, "both are run");
    assert!([TOLD, OPEN].contains(&needs[0].as_str()));
    needs[0] == OPEN
}

#[test]
fn a_method_may_run_the_one_that_overrides_it() {
    let of = |name: &str, line: u32, more: &str| class(name, [line, line + 9], &[plain("wash", line + 1), plain("park", line + 2)], more);
    let all = [of("Fixture", 100, ""), of("Match", 110, r#""extends":"Fixture""#), of("Cup", 120, r#""extends":"Match""#), of("Garage", 130, "")];
    assert!(may_run(["Fixture.wash", "Cup.wash"], &all));
    assert!(!may_run(["Cup.wash", "Fixture.wash"], &all));
    assert!(!may_run(["Fixture.park", "Cup.wash"], &all));
    assert!(!may_run(["Garage.wash", "Cup.wash"], &all));
    // What implements an interface need not say so where it is declared.
    let open = [of("Fixture", 100, r#""kind":"interface""#), of("Garage", 130, "")];
    assert!(may_run(["Fixture.wash", "Garage.wash"], &open));
}

#[test]
fn a_call_whose_later_one_was_not_read_says_nothing_of_the_other_function() {
    // The link stands at line 29. The call at 28 has none, and is read as another call of the same function.
    let rows = [seed("own", "park", 21), arg("run", 28, 0, "own")];
    assert_eq!(beside_run(&rows, &plain("walk", 90)), TOLD);
    // It may mean the other function of the name, so nobody reads it.
    assert_eq!(beside_run(&rows, &plain("run(Club)", 90)), OPEN);
    assert_eq!(beside_run(&rows[..1], &plain("run(Club)", 90)), TOLD);
}

#[test]
fn a_name_is_what_stands_before_its_first_mark() {
    let of = ["club.wash", "Club::wash", "wash(Car)", "cars[0]", "wash", "<job@5>.wash", ".wash", ""];
    assert_eq!(of.map(written_name), ["club", "Club", "wash", "cars", "wash", "<job@5>.wash", ".wash", ""]);
}

#[test]
fn only_a_name_that_ends_with_a_place_is_that_of_a_function_written_in_place() {
    Asked { files: &[(CLUB, &functions(&[with_facts("play", 1, &[seed("own", "wash", 2)], "")]))], ..Asked::default() }.ask(|host| {
        let ground = Ground::of(host.cx).expect("the facts");
        let mut solver = Solver::new(host, &ground, Kind::default());
        // Such a one leaves a place that is too full, where any other one makes it say nothing.
        let gives_way = |(place, name): (usize, &str), solver: &mut Solver| {
            let cell = Cell::at(place);
            let at = |symbol: &str| HeldTarget::at(host.cx.file_of(CLUB), host.cx.name(symbol), 1, None);
            let own = solver.target(at(name));
            solver.graph.seed(cell, own);
            for number in 0..32 {
                let other = solver.target(at(&format!("wash{number}")));
                solver.graph.seed(cell, other);
            }
            !solver.graph.is_poisoned(cell)
        };
        let of = ["<job@5>", "play.<job@5>", "<job@>", "<job>", "<job@5>.wash", "job@5>"];
        let told: Vec<bool> = of.iter().enumerate().map(|(place, name)| gives_way((place, name), &mut solver)).collect();
        assert_eq!(told, [true, true, false, false, false, false]);
    });
}

#[test]
fn what_a_lambda_hands_on_leaves_its_place_as_known_as_it_was() {
    // Five functions, two of which the body hands to `walk`: those leave, and the other three are what the place holds.
    let own = |name: &str, more: &str| seed_in(&cell("own", ""), name, 22, &fields(&[r#""lambda":"1""#, more]));
    let within = r#""within":["walk"]"#;
    let rows = [own("park", ""), own("pick", ""), own("home", ""), own("run", within), own("wash", within)];
    assert_eq!(away_with(&rows), TOLD);
}

#[test]
fn a_function_inside_the_one_that_takes_the_parameter_needs_the_same_of_its_callers() {
    let play = with_facts("play", 1, &[seed("own", "wash", 2), arg("run", 3, 0, "own")], "");
    let run = function("run", [20, 40], &job());
    let ran = |inner: [u32; 2]| {
        let inner = function("<late@30>", inner, &facts(&[runs("job", inner[0])]));
        solved(&functions(&[play.clone(), run.clone(), inner, plain("wash", 80)]), &[("play", 3, "run", "run", 20)])
    };
    assert_eq!(ran([30, 35]), ["<late@30>:30 job -> wash #0"]);
    assert!(ran([50, 55]).is_empty());
}

#[test]
fn overloads_of_a_name_count_once_and_other_functions_each() {
    Asked { files: &[(CLUB, &functions(&[with_facts("play", 1, &[seed("own", "wash", 2)], "")]))], ..Asked::default() }.ask(|host| {
        let of = |name: &str, line: u32, overload: bool| HeldTarget { overload, ..HeldTarget::at(host.cx.file_of(CLUB), host.cx.name(name), line, None) };
        assert_eq!(count_names([of("wash", 1, true), of("wash", 2, true), of("park", 3, true)].into_iter()), 2);
        assert_eq!(count_names([of("wash", 1, false), of("wash", 2, false), of("wash", 3, true)].into_iter()), 3);
    });
}

#[test]
fn a_function_may_run_itself_and_no_other_without_a_class() {
    Asked { files: &[(CLUB, &functions(&[with_facts("play", 1, &[seed("own", "wash", 2)], "")]))], ..Asked::default() }.ask(|host| {
        let ground = Ground::of(host.cx).expect("the facts");
        let mut solver = Solver::new(host, &ground, Kind::default());
        let mut of = |name: &str, line: u32| solver.target(HeldTarget::at(host.cx.file_of(CLUB), host.cx.name(name), line, None));
        let (wash, again, park) = (of("wash", 1), of("wash", 9), of("park", 1));
        assert_eq!([again, park].map(|other| solver.may_run(wash, other).expect("an answer")), [true, false]);
    });
}
