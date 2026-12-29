//! The walks back through a graph that a test writes down, without the facts it would come from.
//!
//! A place is written `function.name`. It is in no function where that one is called `field`. A `*` in its name says that it
//! outlives a run of the function, a `?` that it may, and a `!` that something without a name may be in it. A place of the
//! function `kit` lies in another file. A call is written `caller:line`, with a `~` where a later one stands behind it.

use crate::classes::Hit;
use crate::tail::solve::arrivals::{Arrivals, FlowGraph, Lasting};
use crate::tail::solve::graph::{FlowStep, StepCall, TargetId};
use crate::tail::solve::handed::{HandedGraph, HandedNeeds};
use crate::tail::solve::keys::{Cell, SiteId};
use crate::tail::solve::scopes::Owner;
use crate::tail::{CallSiteKey, HandedNeed, NeedSite};
use crate::tests::{with_run, Given};
use crate::{Cx, Res};
use link_api::NumberTable;
use model::FileId;

const FIRST: TargetId = TargetId(1);
const SECOND: TargetId = TargetId(2);

/// From, to, and the call with its callee between them: `>` for an argument of it, `<` for its result.
type Step<'a> = (&'a str, &'a str, &'a str);

struct ByHand<'r, 'm> {
    cx: Cx<'r, 'm>,
    names: Vec<String>,
    sites: Vec<String>,
    steps: Vec<FlowStep>,
    seeds: Vec<(Cell, TargetId)>,
    held: Vec<Vec<TargetId>>,
    is_every_call: bool,
}

fn number_of(names: &mut Vec<String>, name: &str) -> usize {
    names.iter().position(|known| known == name).unwrap_or_else(|| {
        names.push(name.to_owned());
        names.len() - 1
    })
}

impl<'r, 'm> ByHand<'r, 'm> {
    /// Each place holds what comes to it.
    fn new(cx: Cx<'r, 'm>, steps: &[Step], seeds: &[(&str, TargetId)]) -> Self {
        let mut graph = ByHand { cx, names: Vec::new(), sites: Vec::new(), steps: Vec::new(), seeds: Vec::new(), held: Vec::new(), is_every_call: true };
        for (from, to, call) in steps {
            let (from, to) = (graph.cell(from), graph.cell(to));
            let call = call.split_once(['>', '<']).map(|(callee, site)| StepCall {
                callee: graph.owner(callee),
                site: SiteId(number_of(&mut graph.sites, site) as u32),
                result: call.contains('<'),
            });
            graph.steps.push(FlowStep { from, to, call });
        }
        for (name, target) in seeds {
            let cell = graph.cell(name);
            graph.seeds.push((cell, *target));
        }
        graph.held = vec![Vec::new(); graph.names.len()];
        for (cell, target) in graph.seeds.clone() {
            graph.put(cell, target);
        }
        graph
    }

    /// Each place holds both functions, whatever comes to it.
    fn full(mut self) -> Self {
        self.held.fill(vec![FIRST, SECOND]);
        self
    }

    fn cell(&mut self, name: &str) -> Cell {
        Cell::at(number_of(&mut self.names, name))
    }

    fn owner(&self, name: &str) -> Owner {
        (self.cx.file_of(if name == "kit" { "src/kit.ts" } else { "src/club.ts" }), self.cx.run.texts.keep(name))
    }

    fn put(&mut self, cell: Cell, target: TargetId) {
        if self.held[cell.index()].contains(&target) {
            return;
        }
        self.held[cell.index()].push(target);
        for next in self.steps.iter().filter(|step| step.from == cell).map(|step| step.to).collect::<Vec<_>>() {
            self.put(next, target);
        }
    }

    fn name(&self, cell: Cell) -> &str {
        &self.names[cell.index()]
    }

    fn arriving(&mut self, name: &str, maybe: bool) -> Option<Vec<TargetId>> {
        let cell = self.cell(name);
        Arrivals::default().ask(self, cell, &[FIRST, SECOND], maybe)
    }

    /// The needs that the call of a place in this function has: the number of its row, and all rows.
    fn needs(&mut self, name: &str, holder: &str) -> (Option<u32>, Vec<HandedNeed>) {
        let (cell, holder, mut table) = (self.cell(name), self.owner(holder), Vec::new());
        let need = HandedNeeds::new(&mut table, 0).ask(self, cell, FIRST, holder).expect("an answer");
        (need, table)
    }
}

impl FlowGraph for ByHand<'_, '_> {
    fn steps(&self) -> &[FlowStep] {
        &self.steps
    }

    fn seeds(&self, cell: Cell) -> &[TargetId] {
        match self.seeds.iter().find(|(seeded, _)| *seeded == cell) {
            Some((_, target)) => std::slice::from_ref(target),
            None => &[],
        }
    }

    fn held(&self, cell: Cell) -> &[TargetId] {
        self.held.get(cell.index()).map_or(&[], Vec::as_slice)
    }

    fn owner_of(&self, cell: Cell) -> Option<Owner> {
        let (function, _) = self.name(cell).split_once('.')?;
        (function != "field").then(|| self.owner(function))
    }

    fn outlives(&self, cell: Cell) -> Option<Lasting> {
        match self.name(cell) {
            name if name.contains('*') => Some(Lasting::Yes),
            name if name.contains('?') => Some(Lasting::Maybe),
            _ => None,
        }
    }

    fn file_of(&self, cell: Cell) -> FileId {
        self.owner(self.name(cell).split('.').next().unwrap_or_default()).0
    }
}

impl HandedGraph for ByHand<'_, '_> {
    fn is_told(&mut self, cell: Cell) -> Res<bool> {
        Ok(!self.held(cell).is_empty() && !self.name(cell).contains('!'))
    }

    /// `run/later` is written in `run`.
    fn is_within(&self, inner: Owner, outer: Owner) -> bool {
        let text = |owner: Owner| self.cx.run.texts.get(owner.1);
        text(inner).split('/').next() == Some(text(outer)) || inner == outer
    }

    /// The third function may run the first one.
    fn may_run(&self, held: TargetId, target: TargetId) -> Res<bool> {
        Ok(held == target || held == TargetId(3))
    }

    fn caller_of(&self, site: SiteId) -> Res<Owner> {
        Ok(self.owner(self.sites[site.index()].split(':').next().unwrap_or_default()))
    }

    fn is_unread(&self, site: SiteId) -> bool {
        self.sites[site.index()].contains('~')
    }

    fn is_every_call(&mut self, _: Owner, _: &NumberTable<SiteId, Vec<u32>>) -> bool {
        self.is_every_call
    }

    fn place_of(&self, site: SiteId) -> CallSiteKey {
        let line = self.sites[site.index()].split([':', '~']).nth(1).and_then(|line| line.parse().ok()).expect("a line");
        CallSiteKey { file: self.cx.file_of("src/club.ts"), line, call: self.cx.run.texts.keep("run") }
    }

    fn symbol_of(&self, (file, symbol): Owner) -> Res<Hit> {
        Ok(Hit { file, symbol, line: 1 })
    }
}

fn with_graph<T>(steps: &[Step], seeds: &[(&str, TargetId)], test: impl FnOnce(ByHand) -> T) -> T {
    let files = [("src/club.ts", ""), ("src/kit.ts", "")];
    with_run(Given { language: "typescript", files: &files, ..Given::default() }, |cx| test(ByHand::new(cx, steps, seeds)))
}

/// `home` and `away` each hand `wrap` their own function and hold what it gives back.
const HOME: [Step; 2] = [("home.kick", "wrap.job", "wrap>home:1"), ("wrap.result", "home.held", "wrap<home:1")];
const AWAY: [Step; 2] = [("away.kick", "wrap.job", "wrap>away:1"), ("wrap.result", "away.held", "wrap<away:1")];
const OWN: [(&str, TargetId); 2] = [("home.kick", FIRST), ("away.kick", SECOND)];

/// Which of the two functions the place can hold, where each place seems to hold both.
fn arrives(name: &str, steps: &[Step]) -> [bool; 2] {
    arrives_or_may(name, steps, false)
}

fn arrives_or_may(name: &str, steps: &[Step], maybe: bool) -> [bool; 2] {
    with_graph(steps, &OWN, |graph| {
        let arriving = graph.full().arriving(name, maybe).expect("an answer");
        [FIRST, SECOND].map(|target| arriving.contains(&target))
    })
}

fn wrapped(steps: &[Step<'static>]) -> Vec<Step<'static>> {
    [steps, &HOME, &AWAY].concat()
}

#[test]
fn a_result_is_never_the_argument_of_another_call() {
    let steps = wrapped(&[("wrap.job", "wrap.result", "")]);
    assert_eq!([arrives("home.held", &steps), arrives("away.held", &steps), arrives("wrap.job", &steps)], [[true, false], [false, true], [true, true]]);
    let through = wrapped(&[("inner.job", "inner.result", ""), ("wrap.job", "inner.job", "inner>wrap:5"), ("inner.result", "wrap.result", "inner<wrap:5")]);
    assert_eq!(arrives("home.held", &through), [true, false]);
}

#[test]
fn past_the_calls_that_it_remembers_a_walk_refuses_nothing() {
    let itself = wrapped(&[("wrap.job", "wrap.job", "wrap>wrap:5"), ("wrap.result", "wrap.result", "wrap<wrap:5"), ("wrap.job", "wrap.result", "")]);
    assert_eq!(arrives("home.held", &itself), [true, true]);
    let three: [Step; 7] = [
        ("wrap.job", "b.job", "b>wrap:5"),
        ("b.result", "wrap.result", "b<wrap:5"),
        ("b.job", "c.job", "c>b:5"),
        ("c.result", "b.result", "c<b:5"),
        ("c.job", "d.job", "d>c:5"),
        ("d.result", "c.result", "d<c:5"),
        ("d.job", "d.result", ""),
    ];
    assert_eq!(arrives("home.held", &wrapped(&three)), [true, false]);
    let four = [&three[..6], &[("d.job", "e.job", "e>d:5"), ("e.result", "d.result", "e<d:5"), ("e.job", "e.result", "")]].concat();
    assert_eq!(arrives("home.held", &wrapped(&four)), [true, true]);
}

#[test]
fn what_lies_outside_the_callee_holds_what_any_call_wrote() {
    for store in ["field.store", "board.store"] {
        let steps = [
            ("home.kick", "wrap.job", "wrap>home:1"),
            ("away.kick", "wrap.job", "wrap>away:1"),
            ("wrap.job", store, ""),
            (store, "wrap.result", ""),
            ("wrap.result", "home.held", "wrap<home:2"),
        ];
        assert_eq!(arrives("home.held", &steps), [true, true], "{store}");
    }
    // The variable of the function around the caller goes through a wrapper of its own.
    let shifted = [
        ("home.kick", "shift.job", "shift>home:1"),
        ("away.kick", "shift.job", "shift>away:1"),
        ("shift.job", "board.store", ""),
        ("board.store", "wrap.job", "wrap>shift:5"),
        ("wrap.job", "wrap.result", ""),
        ("wrap.result", "shift.result", "wrap<shift:5"),
        ("shift.result", "home.held", "shift<home:2"),
    ];
    assert_eq!(arrives("home.held", &shifted), [true, true]);
}

#[test]
fn what_outlives_a_run_holds_what_any_run_stored_there() {
    let stored = wrapped(&[("wrap.job", "wrap.slot*", ""), ("wrap.slot*", "wrap.result", "")]);
    assert_eq!(arrives("home.held", &stored), [true, true]);
    // Of what is handed in there, only what this call hands in.
    let handed = wrapped(&[("wrap.slot*", "wrap.result", "")])
        .into_iter()
        .map(|(from, to, call)| (from, if to == "wrap.job" { "wrap.slot*" } else { to }, call))
        .collect::<Vec<_>>();
    assert_eq!(arrives("home.held", &handed), [true, false]);
    // The same where it is stored through the result of a call.
    let made = wrapped(&[
        ("make.job", "make.result", ""),
        ("wrap.job", "make.job", "make>wrap:5"),
        ("make.result", "wrap.slot*", "make<wrap:5"),
        ("wrap.slot*", "wrap.result", ""),
    ]);
    assert_eq!(arrives("home.held", &made), [true, true]);
}

#[test]
fn what_an_older_run_may_have_stored_arrives_only_when_asked_for() {
    let steps = wrapped(&[("wrap.job", "wrap.kit?", ""), ("wrap.kit?", "wrap.result", "")]);
    assert_eq!([false, true].map(|maybe| arrives_or_may("home.held", &steps, maybe)), [[true, false], [true, true]]);
}

/// A graph in which each place takes what the next one holds, the first one of all what comes from `last`.
fn chain<T>(last: usize, of: impl Fn(usize) -> &'static str, test: impl FnOnce(ByHand) -> T) -> T {
    with_graph(&[], &[], |mut graph| {
        graph.names = (0..=last).map(|at| format!("{}.{at}", of(at))).collect();
        graph.steps = (0..last).map(|at| FlowStep { from: Cell::at(at + 1), to: Cell::at(at), call: None }).collect();
        graph.held = vec![vec![FIRST]; last + 1];
        graph.seeds = vec![(Cell::at(last), FIRST)];
        test(graph)
    })
}

#[test]
fn a_walk_that_is_too_long_says_nothing() {
    let ask = |last| chain(last, |_| "home", |graph| Arrivals::default().ask(&graph, Cell::at(0), &[FIRST], false));
    assert_eq!([ask(19_000), ask(20_001)], [Some(vec![FIRST]), None]);
}

#[test]
fn a_file_that_used_up_its_places_costs_another_one_nothing() {
    chain(
        19_000,
        |at| if at == 18_999 { "kit" } else { "home" },
        |graph| {
            let mut arrivals = Arrivals::default();
            let mut ask = |at| arrivals.ask(&graph, Cell::at(at), &[FIRST], false);
            assert!((0..10).all(|at| ask(at) == Some(vec![FIRST])));
            assert_eq!([ask(10), ask(18_999)], [None, Some(vec![FIRST])]);
        },
    );
}

/// What the callers of `run` say of the first function, which `run` calls through `run.job`: each line of a call with it.
fn handing(steps: &[Step], seeds: &[(&str, TargetId)]) -> Vec<(u32, NeedSite)> {
    with_graph(steps, seeds, |mut graph| {
        let (need, table) = graph.needs("run.job", "run");
        lines_of(&table[need.expect("a need") as usize])
    })
}

fn lines_of(need: &HandedNeed) -> Vec<(u32, NeedSite)> {
    need.sites.iter().map(|(site, says)| (site.line, *says)).collect()
}

#[test]
fn a_need_says_which_calls_hand_the_function_over() {
    let steps = [
        ("home.kick", "run.job", "run>home:1"),
        ("away.kick", "run.job", "run>away:2"),
        ("cup.kick!", "run.job", "run>cup:3"),
        ("bare.kick", "run.job", "run>bare:4"),
    ];
    let seeds = [("home.kick", FIRST), ("away.kick", SECOND), ("cup.kick!", SECOND)];
    assert_eq!(handing(&steps, &seeds), [(1, NeedSite::Hands), (2, NeedSite::Other)]);
    // Another method of the same name may run it, so nothing is known of that call.
    assert_eq!(handing(&steps[..2], &[OWN[0], ("away.kick", TargetId(3))]), [(1, NeedSite::Hands)]);
    // A later call of the same name stands behind this one, whose argument nobody read.
    let unread = [steps[0], ("away.kick", "run.job", "run>away:2~")];
    assert_eq!(handing(&unread, &OWN), [(1, NeedSite::Hands)]);
}

#[test]
fn calls_on_one_line_are_one() {
    let on_a_line = |of_away: TargetId| {
        let steps = [("home.kick", "run.job", "run>home:1"), ("away.kick", "run.job", "run>away:1"), ("cup.kick", "run.job", "run>cup:2")];
        handing(&steps, &[("home.kick", FIRST), ("away.kick", of_away), ("cup.kick", SECOND)])
    };
    assert_eq!(on_a_line(SECOND), [(1, NeedSite::Hands), (2, NeedSite::Other)]);
}

#[test]
fn a_function_holds_what_does_not_come_by_a_parameter_alone() {
    let need = |steps: &[Step], seeds: &[(&str, TargetId)], holder: &str| with_graph(steps, seeds, |mut graph| graph.needs("run.held", holder).0);
    let [handed, copied] = [("home.kick", "run.job", "run>home:1"), ("run.job", "run.held", "")];
    assert_eq!(need(&[handed, copied], &OWN[..1], "run"), Some(0));
    // Its own default, a field, and a place that an older run wrote.
    assert_eq!(need(&[handed, copied], &[OWN[0], ("run.job", FIRST)], "run"), None);
    assert_eq!(need(&[handed, copied, ("field.job", "run.held", "")], &[OWN[0], ("field.job", FIRST)], "run"), None);
    assert_eq!(need(&[handed, ("run.job", "run.slot*", ""), ("run.slot*", "run.held", "")], &OWN[..1], "run"), None);
    // A function written in `run` has its needs, one beside it has not.
    assert_eq!([need(&[handed, copied], &OWN[..1], "run/later"), need(&[handed, copied], &OWN[..1], "walk")], [Some(0), None]);
}

#[test]
fn a_wrapper_in_between_takes_the_walk_back_to_its_own_call() {
    let steps = [
        ("home.kick", "run.job", "run>home:1"),
        ("run.job", "wrap.job", "wrap>run:5"),
        ("wrap.job", "wrap.result", ""),
        ("wrap.result", "run.held", "wrap<run:5"),
    ];
    with_graph(&steps, &OWN[..1], |mut graph| {
        let (need, table) = graph.needs("run.held", "run");
        assert_eq!((need, table.iter().map(lines_of).collect::<Vec<_>>()), (Some(0), vec![vec![(1, NeedSite::Hands)]]));
    });
}

#[test]
fn a_caller_that_hands_its_parameter_on_needs_it_of_its_own_callers() {
    let steps = [("pass.job", "run.job", "run>pass:5"), ("home.kick", "pass.job", "pass>home:1"), ("away.kick", "run.job", "run>away:2")];
    let rows = |steps: &[Step], seeds: &[(&str, TargetId)]| {
        with_graph(steps, seeds, |mut graph| graph.needs("run.job", "run").1.iter().map(|need| (lines_of(need), need.unknown)).collect::<Vec<_>>())
    };
    assert_eq!(rows(&steps, &OWN), [(vec![(5, NeedSite::Need(1)), (2, NeedSite::Other)], false), (vec![(1, NeedSite::Hands)], false)]);
    // Nobody hands it to `pass`: it says something else where each of its calls does, and may have it of a call nobody knows.
    let without = |home: &'static str| [("pass.job", "run.job", "run>pass:5"), (home, "pass.job", "pass>home:1"), ("away.kick", "run.job", "run>away:2")];
    let seeds = |home| [("away.kick", FIRST), (home, SECOND)];
    assert_eq!(
        rows(&without("home.kick"), &seeds("home.kick")),
        [(vec![(5, NeedSite::Other), (2, NeedSite::Hands)], false), (vec![(1, NeedSite::Other)], false)]
    );
    assert_eq!(rows(&without("home.kick!"), &seeds("home.kick!")), [(vec![(5, NeedSite::Need(1)), (2, NeedSite::Hands)], false), (vec![], true)]);
}

#[test]
fn a_parameter_is_handed_on_through_three_locals_and_no_further() {
    let says = |locals: usize| {
        let names: Vec<String> = (0..=locals).map(|at| format!("pass.{at}")).collect();
        let mut steps =
            vec![("away.kick", "run.job", "run>away:2"), (names[locals].as_str(), "run.job", "run>pass:5"), ("home.kick!", "pass.0", "pass>home:1")];
        steps.extend(names.windows(2).map(|pair| (pair[0].as_str(), pair[1].as_str(), "")));
        handing(&steps, &[("away.kick", FIRST), ("home.kick!", SECOND)])
    };
    let away = (2, NeedSite::Hands);
    assert_eq!([says(0), says(3)], [[away, (5, NeedSite::Need(1))], [away, (5, NeedSite::Need(1))]]);
    // What the last local holds is known, and it is not the function.
    assert_eq!(says(4), [away, (5, NeedSite::Other)]);
}

#[test]
fn a_function_that_hands_its_parameter_to_itself_needs_what_it_needs() {
    let steps = [("run.job", "run.job", "run>run:5"), ("home.kick", "run.job", "run>home:1")];
    assert_eq!(handing(&steps, &OWN[..1]), [(5, NeedSite::Need(0)), (1, NeedSite::Hands)]);
}

#[test]
fn only_where_every_call_is_known_does_none_hand_it_over() {
    let says = |is_every_call: bool| {
        let steps = [("away.kick", "run.job", "run>away:2"), ("pass.job", "run.job", "run>pass:5"), ("home.kick", "pass.job", "pass>home:1")];
        with_graph(&steps, &[("away.kick", FIRST), ("home.kick", SECOND)], |mut graph| {
            graph.is_every_call = is_every_call;
            lines_of(&graph.needs("run.job", "run").1[0])[1]
        })
    };
    assert_eq!([says(true), says(false)], [(5, NeedSite::Other), (5, NeedSite::Need(1))]);
}

#[test]
fn a_need_of_two_parameters_takes_a_call_that_fills_both() {
    let says = |filled: &[Step<'static>]| {
        let both =
            [("run.job", "run.held", ""), ("run.other", "run.held", ""), ("home.kick", "run.job", "run>home:1"), ("home.kick", "run.other", "run>home:1")];
        with_graph(&[&both, filled].concat(), &OWN, |mut graph| lines_of(&graph.needs("run.held", "run").1[0]))
    };
    let [first, second] = [("away.kick", "run.job", "run>away:2"), ("away.kick", "run.other", "run>away:2")];
    assert_eq!(says(&[first, second]), [(1, NeedSite::Hands), (2, NeedSite::Other)]);
    assert_eq!(says(&[first]), [(1, NeedSite::Hands)]);
}

#[test]
fn a_file_that_used_up_its_places_states_no_needs() {
    chain(
        19_000,
        |_| "home",
        |mut graph| {
            // The function comes in by the parameter at the end.
            graph.seeds.clear();
            let (site, last) = (SiteId(number_of(&mut graph.sites, "cup:1") as u32), Cell::at(19_000));
            let from = graph.cell("cup.kick");
            graph.held.push(vec![FIRST]);
            graph.seeds.push((from, FIRST));
            let callee = graph.owner("home");
            graph.steps.push(FlowStep { from, to: last, call: Some(StepCall { callee, site, result: false }) });
            let mut table = Vec::new();
            let mut needs = HandedNeeds::new(&mut table, 0);
            let mut ask = |at| needs.ask(&mut graph, Cell::at(at), FIRST, callee).expect("an answer");
            assert!((0..10).all(|at| ask(at) == Some(0)));
            assert_eq!(ask(10), None);
            // What was asked before is known without another walk.
            assert_eq!(ask(9), Some(0));
        },
    );
}
