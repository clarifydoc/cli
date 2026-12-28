//! One run of the solver, to be asked about.

use super::graph::TargetId;
use super::keys::{Cell, CellKey};
use super::solver::{self, Ground, Solved, Solver};
use super::SolveOptions;
use crate::dump::lines::{list, Record};
use crate::dump::{Answer, Params};
use crate::tail::values::host::HeldTarget;
use crate::tail::{FlowHost, HandedNeed, LinkId, Links, MethodRef};
use crate::{Cx, Res};
use model::{FunctionInfo, Id, Kind, Writer};
use std::cell::OnceCell;

/// What a solve over these links holds in the end, and the questions that it asked of the linker on the way.
pub struct FlowQuestions<'a, 'r, 'm> {
    host: FlowHost<'a, 'r, 'm>,
    first: OnceCell<First>,
}

/// What the first solve of a run came to.
struct First {
    /// The places before the first links are made, and at the end.
    walked: Vec<Seen>,
    ended: Vec<Seen>,
    targets: Vec<HeldTarget>,
    solved: Solved,
    needs: Vec<HandedNeed>,
}

/// A place with what it holds.
struct Seen {
    key: CellKey,
    held: Vec<TargetId>,
    /// 1: it gave up the functions written in place; 2: it would hold too many and says nothing.
    state: u32,
}

fn seen(solver: &Solver) -> Vec<Seen> {
    let of = |(at, key)| {
        let cell = Cell::at(at);
        let state = match (solver.graph.is_poisoned(cell), solver.graph.has_dropped_pseudos(cell)) {
            (true, _) => 2,
            (false, dropped) => u32::from(dropped),
        };
        Seen { key, held: solver.graph.held(cell).to_vec(), state }
    };
    solver.cells.keys().enumerate().map(of).collect()
}

impl First {
    fn places<'r, 'm>(&self, cx: Cx<'r, 'm>, places: &[Seen], answer: &mut Answer<'r, 'm>) -> Res<()> {
        let target = |line: &mut Writer, target: &TargetId| {
            let HeldTarget { file, symbol, line: at, column, overload, chosen, tied } = self.targets[target.index()];
            let of = Record::new(cx.run).file("file", file).text("symbol", symbol).number("line", at).number("column", column);
            of.flag("overload", overload).flag("chosen", chosen).flag("tied", tied).write(line);
        };
        answer.json(|line| {
            list(line, places, |line, place| {
                line.open(Kind::List);
                line.item();
                line.text(&place.key.spelled(cx));
                line.item();
                list(line, &place.held, target);
                line.item();
                line.whole(place.state.into());
                line.close(Kind::List);
            });
        })
    }
}

impl<'a, 'r, 'm> FlowQuestions<'a, 'r, 'm> {
    /// `fanouts` as for [`FlowHost::new`]. The list of the links stays as it is; copies of some of them come beside it.
    pub fn new(cx: Cx<'r, 'm>, links: &'a mut Links, fanouts: [&[LinkId]; 2], options: SolveOptions) -> Res<Self> {
        Ok(FlowQuestions { host: FlowHost::new(cx, links, fanouts, options)?, first: OnceCell::new() })
    }

    /// Answers the question of the name. `None`: there is none of it.
    ///
    /// * `cells`: every place in the order in which it was met, each as `[key, targets]`.
    /// * `cells.walk`: the same before the first links are made.
    /// * `callees`: every call with what it reaches.
    /// * `links`, `needs`: what the solve gives.
    /// * `again`: whether a second solve could find more.
    /// * `resolveSeed` (file, symbol, name, line): the function that a name means, or null.
    /// * `resolveSeed.within` (…, the calls of the function that it is written in): the same with that function.
    /// * `implementersOf` (file, symbol, line): the methods that answer the requirement.
    pub fn ask(&self, name: &str, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Option<Res<()>> {
        Some(match name {
            "cells" | "cells.walk" | "callees" | "links" | "needs" | "again" => self.solved(name, answer),
            "resolveSeed" => self.resolve_seed(asked, None, answer),
            "resolveSeed.within" => self.resolve_seed(asked, asked.function_or_none(self.host.cx.run, 4), answer),
            "implementersOf" => self.implementers_of(asked, answer),
            _ => return None,
        })
    }

    fn solved(&self, name: &str, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let cx = self.host.cx;
        let first = self.first()?;
        match name {
            "cells" => first.places(cx, &first.ended, answer),
            "cells.walk" => first.places(cx, &first.walked, answer),
            "links" => answer.json(|line| list(line, &first.solved.links, |line, link| line.json(&link.spelled(cx)))),
            "needs" => answer.json(|line| list(line, &first.needs, |line, need| line.json(&need.spelled(cx)))),
            "again" => answer.flag(first.solved.again),
            _ => unwritten!("solve", 423),
        }
    }

    /// The solve that comes first, made once.
    fn first(&self) -> Res<&First> {
        if let Some(first) = self.first.get() {
            return Ok(first);
        }
        let ground = Ground::of(self.host.cx)?;
        let mut solver = Solver::new(&self.host, &ground, solver::Kind::default());
        let (mut needs, mut walked) = (Vec::new(), Vec::new());
        let solved = solver.solve(&mut needs, |solver| walked = seen(solver))?;
        let (ended, targets) = (seen(&solver), solver.targets);
        Ok(self.first.get_or_init(|| First { walked, ended, targets, solved, needs }))
    }

    fn resolve_seed(&self, asked: Params<'r, 'm>, within: Option<Id<FunctionInfo>>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let found = self.host.resolve_seed(asked.file(0), asked.text(1), asked.text(2), asked.number(3), within)?;
        answer.record(found, |record, of| record.file("file", of.file).text("symbol", of.symbol).number("line", of.line).number("column", of.column))
    }

    fn implementers_of(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let requirement = MethodRef { file: asked.file(0), symbol: asked.text(1), line: asked.number(2) };
        answer.places(&self.host.implementers_of(requirement, None)?)
    }
}
