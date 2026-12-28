//! Which of the functions that a place holds can really be in it (`src/core/value-flow-arrivals.ts`).
//!
//! The solver does not tell the calls of one function apart: `wrap(view)` in two tests makes the result of each call hold both
//! `view`s, for `wrap` returns its parameter. The question is asked on the finished graph: a walk back from the place remembers
//! which call each result came out of, and enters a parameter of that callee through the arguments of that very call only. What
//! was stored where a later run still finds it may come from any call, so there the walk forgets them.

use super::graph::{FlowStep, TargetId};
use super::keys::{Cell, SiteId};
use super::scopes::Owner;
use link_api::{NumberMap, NumberSet};
use model::FileId;
use std::hash::{Hash, Hasher};

/// The calls that a walk remembers at most: a wrapper that calls itself passes any number. An older one is forgotten, and a
/// forgotten call refuses nothing.
pub(super) const DEPTH: usize = 4;
/// The places that a walk visits at most for one place, and all walks for the places of one file: a tangled file never costs
/// another one its answers.
const PLACES: usize = 20_000;
const PLACES_PER_FILE: usize = 200_000;

/// Whether what a function stores in a place outlives its run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Lasting {
    /// A static local, or what a parameter refers to.
    Yes,
    /// A member of a local, which holds an object of this run or an older one.
    Maybe,
}

/// The graph of a solve, as the walks back through it read it.
pub(super) trait FlowGraph {
    fn steps(&self) -> &[FlowStep];
    /// The functions that are written into the place by name.
    fn seeds(&self, cell: Cell) -> &[TargetId];
    fn held(&self, cell: Cell) -> &[TargetId];
    /// The function whose local, parameter or result the place is. `None` for what any call may have written.
    fn owner_of(&self, cell: Cell) -> Option<Owner>;
    fn outlives(&self, cell: Cell) -> Option<Lasting>;
    /// The file that pays for the walks of the place.
    fn file_of(&self, cell: Cell) -> FileId;
}

/// The steps into each place, by their places among all.
#[derive(Default)]
pub(super) struct Into {
    pub(super) every: Vec<Vec<u32>>,
    /// Those that no argument makes.
    pub(super) plain: Vec<Vec<u32>>,
    /// The calls whose arguments come in, in the order of their first one.
    pub(super) sites: Vec<Vec<SiteId>>,
    pub(super) arguments: NumberMap<(Cell, SiteId), Vec<u32>>,
}

impl Into {
    pub(super) fn of(steps: &[FlowStep]) -> Self {
        let cells = steps.iter().map(|step| step.to.index() + 1).max().unwrap_or_default();
        let empty = || vec![Vec::new(); cells];
        let mut into = Into { every: empty(), plain: empty(), sites: vec![Vec::new(); cells], arguments: NumberMap::default() };
        for (at, step) in (0..).zip(steps) {
            let to = step.to.index();
            into.every[to].push(at);
            match step.argument_of() {
                None => into.plain[to].push(at),
                Some(site) => {
                    let arguments = into.arguments.entry((step.to, site)).or_default();
                    if arguments.is_empty() {
                        into.sites[to].push(site);
                    }
                    arguments.push(at);
                }
            }
        }
        into
    }

    pub(super) fn plain(&self, cell: Cell) -> &[u32] {
        self.plain.get(cell.index()).map_or(&[], Vec::as_slice)
    }

    pub(super) fn sites(&self, cell: Cell) -> &[SiteId] {
        self.sites.get(cell.index()).map_or(&[], Vec::as_slice)
    }

    pub(super) fn arguments(&self, cell: Cell, site: SiteId) -> &[u32] {
        self.arguments.get(&(cell, site)).map_or(&[], Vec::as_slice)
    }

    /// Whether nothing flows into the place.
    pub(super) fn is_empty(&self, cell: Cell) -> bool {
        self.every.get(cell.index()).is_none_or(Vec::is_empty)
    }
}

/// A call that the walk went into from behind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct OpenCall {
    pub(super) callee: Owner,
    /// Where its result is read.
    pub(super) site: SiteId,
}

/// The calls that a walk is in, the last one last.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct OpenCalls([Option<OpenCall>; DEPTH]);

impl Hash for OpenCalls {
    fn hash<H: Hasher>(&self, state: &mut H) {
        for OpenCall { callee, site } in self.0.iter().flatten() {
            (callee, site).hash(state);
        }
    }
}

impl OpenCalls {
    fn len(&self) -> usize {
        self.0.iter().flatten().count()
    }

    pub(super) fn last(&self) -> Option<OpenCall> {
        self.0.iter().flatten().last().copied()
    }

    pub(super) fn without_last(mut self) -> Self {
        if let Some(last) = self.len().checked_sub(1) {
            self.0[last] = None;
        }
        self
    }

    /// With one more behind the others. The oldest one goes where there is no room.
    pub(super) fn with(mut self, call: OpenCall) -> Self {
        let mut len = self.len();
        if len == DEPTH {
            self.0.rotate_left(1);
            len -= 1;
        }
        self.0[len] = Some(call);
        self
    }

    /// Those that still say something in a place of the function: up to its own run, which is then the last one. Any run of a
    /// closure may have written a variable of the function around it.
    // port: src/core/value-flow-arrivals.ts#standing@STANDING
    pub(super) fn standing(mut self, owner: Option<Owner>) -> Self {
        while self.last().is_some_and(|last| Some(last.callee) != owner) {
            self = self.without_last();
        }
        self
    }
}

/// The places that a walk is to visit, each once with the same open calls.
#[derive(Default)]
pub(super) struct Queue {
    seen: NumberSet<(Cell, OpenCalls)>,
    places: Vec<(Cell, OpenCalls)>,
}

impl Queue {
    // port: src/core/value-flow-arrivals.ts#visit@VISIT
    pub(super) fn visit(&mut self, graph: &impl FlowGraph, cell: Cell, open: OpenCalls) {
        let place = (cell, open.standing(graph.owner_of(cell)));
        if self.seen.insert(place) {
            self.places.push(place);
        }
    }

    pub(super) fn get(&self, at: usize) -> Option<(Cell, OpenCalls)> {
        self.places.get(at).copied()
    }

    pub(super) fn len(&self) -> usize {
        self.places.len()
    }
}

/// The question for one state of a solve.
// port: src/core/value-flow-arrivals.ts#arrivals@85808d3ea531
#[derive(Default)]
pub(super) struct Arrivals {
    into: Option<Into>,
    spent: NumberMap<FileId, usize>,
}

impl Arrivals {
    /// Of the functions `wanted`, those that reach the place; `None` where the walk is too long to say. `maybe`: also those that
    /// do only when the object of a local is older than the run.
    pub(super) fn ask(&mut self, graph: &impl FlowGraph, cell: Cell, wanted: &[TargetId], maybe: bool) -> Option<Vec<TargetId>> {
        let into = self.into.get_or_insert_with(|| Into::of(graph.steps()));
        let (mut found, mut queue) = (Vec::new(), Queue::default());
        queue.visit(graph, cell, OpenCalls::default());
        let spent = self.spent.entry(graph.file_of(cell)).or_default();
        let mut at = 0;
        while let Some((cell, open)) = queue.get(at).filter(|_| found.len() < wanted.len()) {
            if at >= PLACES || *spent + at >= PLACES_PER_FILE {
                *spent += at;
                return None;
            }
            at += 1;
            for target in graph.seeds(cell) {
                if wanted.contains(target) && !found.contains(target) {
                    found.push(*target);
                }
            }
            if into.is_empty(cell) {
                continue;
            }
            // What the function itself stores where it outlives the run may be an earlier run's. What the call hands in is this one's.
            let lasting = graph.outlives(cell);
            let storing = if lasting == Some(Lasting::Yes) || maybe && lasting == Some(Lasting::Maybe) { OpenCalls::default() } else { open };
            // Out of a run whose call is known a parameter leads to the arguments of that call only.
            let steps = match open.last() {
                Some(run) => [into.plain(cell), into.arguments(cell, run.site)],
                None => [&into.every[cell.index()], &[]],
            };
            for step in steps.into_iter().flatten().map(|step| graph.steps()[*step as usize]) {
                if !graph.held(step.from).iter().any(|target| wanted.contains(target) && !found.contains(target)) {
                    continue;
                }
                let open = match step.call {
                    None => storing,
                    Some(call) if call.result => storing.with(OpenCall { callee: call.callee, site: call.site }),
                    Some(_) => open.without_last(),
                };
                queue.visit(graph, step.from, open);
            }
        }
        *spent += queue.len();
        Some(found)
    }
}
