//! Which place a name with a member means, by the kinds of names that can stand before the point.

use super::super::keys::CellKey;
use super::super::questions::FlowQuestions;
use super::super::scopes::{Named, ScopeId};
use super::*;
use crate::dump::Params;
use crate::{Answer, Arg};
use link_api::NumberSet;
use model::{Id, Model, ValueCell, ValueFlowFact};

/// What `play` runs by this name, where `hold` puts `wash` into the field of `Club`.
fn through(written: &str, play: &str, more: &str) -> Vec<String> {
    let hold = with_facts("hold", 1, &[seed("own.kit", "wash", 2)], &params(&[typed("own", "Club")]));
    let club = class("Club", [20, 30], &[], &list("properties", &[param("kit", "")]));
    let garage = class("Garage", [31, 40], &[], &list("properties", &[typed("club", "Club")]));
    let play = with_facts("play", 41, &[runs(written, 42)], play);
    let file = fields(&[&functions(&[hold, play, plain("wash", 80), more.into()]), &classes(&[club, garage])]);
    solved(&file, &[])
}

#[test]
fn the_receiver_leads_to_its_class_through_its_fields() {
    let ran = |written: &str| {
        let hold = with_facts("hold", 1, &[seed("own.kit", "wash", 2)], &params(&[typed("own", "Club")]));
        let club = class("Club", [20, 30], &[], &list("properties", &[param("kit", "")]));
        let fire = with_facts("fire", 32, &[runs(written, 33)], "");
        let garage = class("Garage", [31, 45], &[fire], &list("properties", &[typed("club", "Club"), param("bare", "")]));
        solved(&fields(&[&functions(&[hold, plain("wash", 80)]), &classes(&[club, garage])]), &[]).len()
    };
    assert_eq!([ran("this.club.kit"), ran("self.club.kit"), ran("this.bare.kit")], [1, 1, 0]);
}

#[test]
fn a_member_of_a_local_whose_type_nobody_knows_is_the_functions_own() {
    let play = |line: u32, rows: &[String]| with_facts(&format!("play{line}"), line, rows, &params(&[typed("kit", "Unknown")]));
    let file = functions(&[play(1, &[seed("kit.wash", "wash", 2), runs("kit.wash", 3)]), play(20, &[runs("kit.wash", 21)]), plain("wash", 80)]);
    assert_eq!(solved(&file, &[]), ["play1:3 kit.wash -> wash"]);
}

#[test]
fn an_element_without_a_name_fills_nothing_of_a_local_and_a_field_without_a_type_owns_nothing() {
    let to = cell("Club.of", r#""positional":{"index":0,"count":1}"#);
    let ran = |bound: &str| {
        let hold = with_facts("hold", 1, &[seed_in(&to, "wash", 2, "")], bound);
        let play = with_facts("play", 11, &[runs("club.wash", 12)], &params(&[typed("club", "Club")]));
        let club = class("Club", [20, 30], &[], &fields(&[&list("properties", &[param("wash", "")]), r#""fieldOrder":true"#]));
        solved(&fields(&[&functions(&[hold, play, plain("wash", 80)]), &classes(&[club])]), &[]).len()
    };
    assert_eq!([ran(""), ran(&params(&[param("Club", "")]))], [1, 0]);

    let of_field = |line: u32| runs_in(&cell("kit.wash", r#""field":true"#), "kit.wash", line, "");
    let fire = with_facts("fire", 21, &[of_field(22)], "");
    let club = class("Club", [20, 30], &[fire, with_facts("free", 26, &[], "")], &list("properties", &[param("kit", "")]));
    let outside = with_facts("play", 1, &[of_field(2)], "");
    let hold = with_facts("hold", 11, &[seed("own.wash", "wash", 12)], &params(&[typed("own", "kit")]));
    let file = fields(&[&functions(&[outside, hold, plain("wash", 80)]), &classes(&[club, class("kit", [40, 41], &[], "")])]);
    assert!(solved(&file, &[]).is_empty());
}

/// The code outside functions, with these types of its names.
fn setup(types: &[String]) -> String {
    function("<setup>", [70, 79], &list("localTypes", types))
}

#[test]
fn a_name_without_a_value_leads_to_the_class_that_it_is_or_is_declared_with() {
    let none = plain("other", 90);
    let ran = |written: &str, more: &str| through(written, "", more).len();
    assert_eq!([ran("Club.kit", &none), ran("Garage.club.kit", &none), ran("Nobody.kit", &none)], [1, 1, 0]);
    let typed_as = |more: &str| setup(&[typed_with("home", "Garage", more)]);
    assert_eq!([ran("home.club.kit", &typed_as("")), ran("home.club.kit", &typed_as(r#""aliasOf":"other""#))], [1, 0]);
    // The first of two types is the one.
    assert_eq!(ran("home.club.kit", &setup(&[typed("home", "Garage"), typed("home", "Car")])), 1);
}

#[test]
fn a_path_from_a_name_of_the_module_goes_by_the_type_of_the_name() {
    let ran = |types: &[String]| {
        let rows = facts(&[result("make", 71, "home")]);
        through("home.club.kit", "", &function("<setup>", [70, 79], &fields(&[&list("localTypes", types), &rows])))
    };
    assert_eq!(ran(&[typed("home", "Garage")]), ["play:42 home.club.kit -> wash"]);
    assert!(ran(&[]).is_empty() && ran(&[typed("home", "Car")]).is_empty());
}

#[test]
fn a_parameter_with_a_path_in_its_member_ends_in_the_class_of_the_last_step() {
    let cell = |member: &str| format!(r#"{{"name":"home","member":"{member}"}}"#);
    let ran = |member: &str| {
        let hold = with_facts("hold", 1, &[seed("own.kit", "wash", 2)], &params(&[typed("own", "Club")]));
        let play = with_facts("play", 41, &[runs_in(&cell(member), "ran", 42, "")], &params(&[typed("home", "Garage")]));
        let club = class("Club", [20, 30], &[], &list("properties", &[param("kit", "")]));
        let garage = class("Garage", [31, 40], &[], &list("properties", &[typed("club", "Club")]));
        solved(&fields(&[&functions(&[hold, play, plain("wash", 80)]), &classes(&[club, garage])]), &[]).len()
    };
    assert_eq!([ran("club.kit"), ran("club.[].kit"), ran("other.kit")], [1, 0, 0]);
}

#[test]
fn a_member_of_the_receiver_outside_a_class_is_the_functions_own() {
    let own = |line: u32, rows: &[String]| with_facts(&format!("play{line}"), line, rows, "");
    let file = functions(&[own(1, &[seed("this.kit", "wash", 2), runs("this.kit", 3)]), own(20, &[runs("this.kit", 21)]), plain("wash", 80)]);
    assert_eq!(solved(&file, &[]), ["play1:3 this.kit -> wash"]);
}

#[test]
fn a_call_through_a_point_runs_the_member_without_a_fact() {
    let rows = [result("make", 2, "kit"), seed("kit.wash", "wash", 3)];
    let ran = |name: &str| {
        let play = with_facts("play", 1, &rows, &calls(name, 4, r#""boundLocally":true"#));
        solved(&functions(&[play, plain("wash", 80)]), &[]).len()
    };
    assert_eq!([ran("kit.wash"), ran("kit.wash.again"), ran("kit.park")], [1, 0, 0]);
}

#[test]
fn a_call_through_a_field_that_holds_functions_runs_them_without_a_fact() {
    let ran = |more: &str| {
        let hold = with_facts("hold", 1, &[seed("own.kit", "wash", 2)], &params(&[typed("own", "Club")]));
        let play = function("play", [41, 50], &fields(&[&params(&[typed("club", "Club")]), &calls("club.kit", 42, more)]));
        let club = class("Club", [20, 30], &[], &list("properties", &[typed_with("kit", "() => void", r#""callable":true"#)]));
        solved(&fields(&[&functions(&[hold, play, plain("wash", 80)]), &classes(&[club])]), &[])
    };
    assert_eq!(ran(""), ["play:42 club.kit -> wash"]);
    assert!(ran(r#""read":true"#).is_empty());
    // Where a fact says so too, it is one call.
    let play = with_facts("play", 41, &[runs("club.kit", 42)], &fields(&[&params(&[typed("club", "Club")]), &calls("club.kit", 42, "")]));
    let hold = with_facts("hold", 1, &[seed("own.kit", "wash", 2)], &params(&[typed("own", "Club")]));
    let club = class("Club", [20, 30], &[], &list("properties", &[typed_with("kit", "() => void", r#""callable":true"#)]));
    let file = fields(&[&functions(&[hold, play, plain("wash", 80)]), &classes(&[club])]);
    assert_eq!(solved(&file, &[]), ["play:42 club.kit -> wash"]);
}

#[test]
fn the_facts_of_the_module_are_those_of_its_code_outside_functions() {
    let module = list("moduleValueFlow", &[seed("held", "wash", 71)]);
    let ran = |more: &[String]| {
        let play = with_facts("play", 1, &[runs("held", 2)], "");
        solved(&fields(&[&module, &functions(&[&[play, plain("wash", 80)], more].concat())]), &[])
    };
    assert_eq!(ran(&[]), ["play:2 held -> wash"]);
    let own = function("<setup>", [70, 79], &facts(&[copy("held", "kept", 72), runs("kept", 73)]));
    assert_eq!(ran(&[own]), ["play:2 held -> wash", "<setup>:73 kept -> wash"]);
}

/// The names of the fact whose places are kept. That of a call is asked for once.
fn names_of(model: &Model, fact: &ValueFlowFact) -> Vec<Id<ValueCell>> {
    match fact {
        ValueFlowFact::Seed(id) => vec![id.of(model).to],
        ValueFlowFact::Copy(id) => vec![id.of(model).from, id.of(model).to],
        ValueFlowFact::Arg(id) => vec![id.of(model).from],
        ValueFlowFact::Result(id) => vec![id.of(model).to],
        ValueFlowFact::Return(id) => vec![id.of(model).from],
        ValueFlowFact::Invoke(_) => Vec::new(),
    }
}

#[test]
fn a_name_of_a_fact_belongs_to_one_scope_and_means_the_same_place_when_the_solve_has_ended() {
    // Two functions, a method and the code outside functions write the same names.
    let written = |line: u32| {
        let all = ["own", "club.kit", "home.kit", "home.club.kit", "this.kit", "Garage.club", "nobody.kit", "held", "kit.wash"];
        let of_module = seed_in(&cell("held", r#""module":true"#), "wash", line, "");
        let seeds = all.iter().map(|name| seed_in(&cell(name, r#""into":true"#), "wash", line, ""));
        let read = [copy("club.kit", "own", line), arg("run", line, 0, "own"), gives("own", line), result("run", line, "own"), runs("home.kit", line)];
        seeds.chain([of_module]).chain(read).collect::<Vec<_>>()
    };
    let typed_params = params(&[typed("home", "Garage"), param("job", "")]);
    let club = class("Club", [40, 45], &[], &list("properties", &[param("kit", "")]));
    let garage = class("Garage", [50, 65], &[with_facts("fire", 51, &written(52), "")], &list("properties", &[typed("club", "Club"), param("kit", "")]));
    let own = functions(&[with_facts("play", 1, &written(2), &typed_params), with_facts("run", 20, &written(21), &typed_params), plain("wash", 80)]);
    let file = fields(&[&own, &classes(&[club, garage]), &list("moduleValueFlow", &written(70))]);
    Asked { files: &[(CLUB, &file)], links: &[("play", 2, "run", "run", 20)], ..Asked::default() }.ask(|host| {
        let (ground, model) = (Ground::of(host.cx).expect("the facts"), host.cx.run.model());
        let mut solver = Solver::new(host, &ground, Kind::default());
        solver.solve(&mut Vec::new(), |_| ()).expect("a solve");
        let names = |scope| ground.scopes.get(scope).facts.iter().flat_map(|fact| names_of(model, fact)).map(move |name| (scope, name));
        let all: Vec<(ScopeId, Id<ValueCell>)> = ground.scopes.ids().flat_map(names).collect();
        let mut met = NumberSet::default();
        assert!(all.iter().all(|(_, name)| met.insert(*name)));
        let noted = |solver: &Solver| {
            let of = |key| (solver.cells.known(key).and_then(|cell| solver.lasting.get(&cell).copied()), solver.members.get(&key).map(Vec::len));
            (solver.cells.keys().map(of).collect::<Vec<_>>(), solver.graph.steps().len())
        };
        let before = noted(&solver);
        for (scope, name) in all {
            let known = solver.fact_cells[name.index()].expect("a place that was asked for");
            assert_eq!(solver.cell_of(scope, Named::of(model, name)).expect("a place"), known);
        }
        assert_eq!(noted(&solver), before);
    });
}

#[test]
fn a_repeated_call_is_read_where_the_elements_or_the_members_hold_something() {
    let asks_again = |rows: &[String], more: &str| {
        let later = arg_with("run", 4, 0, "own", more);
        let play = with_facts("play", 1, &[rows, &[arg("run", 3, 0, "other"), later]].concat(), "");
        let file = functions(&[play, with_facts("run", 20, &[], &job()), plain("wash", 80)]);
        Asked { files: &[(CLUB, &file)], links: &[("play", 3, "run", "run", 20)], ..Asked::default() }.ask(|host| {
            let ground = Ground::of(host.cx).expect("the facts");
            Solver::new(host, &ground, Kind::default()).solve(&mut Vec::new(), |_| ()).expect("a solve").again
        })
    };
    let made = result("make", 2, "own");
    let element = seed_in(r#"{"name":"own","member":"[]"}"#, "wash", 2, "");
    assert!(!asks_again(std::slice::from_ref(&made), ""));
    assert!(asks_again(&[made.clone(), seed("own", "wash", 2)], ""));
    assert!(asks_again(&[made.clone(), seed("own.kit", "wash", 2)], ""));
    assert_eq!([r#""elements":true"#, ""].map(|more| asks_again(&[made.clone(), element.clone()], more)), [true, false]);
}

#[test]
fn a_place_is_spelled_with_its_kind_first() {
    with_run(Given { files: &[(CLUB, "")], ..Given::default() }, |cx| {
        let (file, club, kick) = (cx.file_of(CLUB), cx.name("Club"), cx.name("kick"));
        let all = [
            CellKey::Local { file, owner: cx.name("play"), name: club },
            CellKey::Field { file, class: club, member: kick },
            CellKey::Module { file, name: club },
            CellKey::Result { file, owner: club },
        ];
        let spelled = all.map(|key| key.member(cx, cx.name("own")).spelled(cx).replace('\0', " "));
        assert_eq!(spelled, ["L src/club.ts play Club.own", "F src/club.ts Club kick.own", "M src/club.ts Club.own", "R src/club.ts Club.own"]);
        assert_eq!(all.map(|key| key.owner().map(|(_, owner)| cx.run.texts.get(owner))), [Some("play"), None, None, Some("Club")]);
        assert!(all.iter().all(|key| key.file() == file));
    });
}

#[test]
fn a_question_is_answered_with_what_the_first_solve_holds() {
    let play = with_facts("play", 1, &[seed("own", "wash", 2), arg("run", 3, 0, "own")], "");
    let run = with_facts("run", 20, &[runs("job", 21)], &job());
    let match_of = |name: &str, line: u32, more: &str| class(name, [line, line + 5], &[plain("kick", line + 1)], more);
    let above = [match_of("Fixture", 60, r#""kind":"interface""#), match_of("Cup", 70, "")];
    let file = fields(&[&functions(&[play, run, plain("wash", 80)]), &classes(&above)]);
    with_run(Given::of(&PATH_HOOKS, BY_PATH, &[(CLUB, &file)]), |cx| {
        let mut links = Links::default();
        links.add_made(Made { link: link_of(cx, ("play", 3, "run", "run", 20)), call: None });
        let fanouts = [links.keep(link_of(cx, ("Fixture.kick", 61, "kick", "Cup.kick", 71)), None)];
        let asked = FlowQuestions::new(cx, &mut links, [&fanouts, &[]], SolveOptions::default()).expect("the questions");
        let (file, text) = (Arg::File(cx.file_of(CLUB)), |name: &str| Arg::Text(cx.name(name)));
        let all = [
            ("cells", vec![]),
            ("cells.walk", vec![]),
            ("again", vec![]),
            ("links", vec![]),
            ("needs", vec![]),
            ("resolveSeed", vec![file, text("play"), text("wash"), Arg::Number(2)]),
            ("resolveSeed.within", vec![file, text("play"), text("nobody"), Arg::Number(2), Arg::Unsaid]),
            ("implementersOf", vec![file, text("Fixture.kick"), Arg::Number(61)]),
            ("nothing", vec![]),
        ];
        let answers = all.iter().map(|(name, args)| {
            let mut answer = Answer::new(cx, shown, false);
            asked.ask(name, Params(args), &mut answer).map(|said| {
                said.expect("an answer");
                answer.take()
            })
        });
        let answers: Vec<String> = answers.map(|answer| answer.unwrap_or_else(|| "no such question".into())).collect();
        let wash = r#"{"file":"src/club.ts","line":80,"symbol":"wash"}"#;
        let places = format!(r#"[["L\u0000src/club.ts\u0000play\u0000own",[{wash}],0],["L\u0000src/club.ts\u0000run\u0000job",[{wash}],0]]"#);
        assert_eq!(answers[..3], [&places, &places, "false"]);
        assert!(answers[3].contains(r#""targetSymbol":"wash""#) && answers[4].contains(r#":"hands""#));
        assert_eq!(answers[5..7], [wash, "null"]);
        assert!(answers[7].contains("Cup.kick"));
        assert_eq!(answers[8], "no such question");
    });
}
