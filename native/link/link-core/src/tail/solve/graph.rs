//! What each place holds and where it flows: the state of a solve.

use super::keys::{Cell, SiteId};
use super::scopes::Owner;
use link_api::NumberSet;
use std::collections::VecDeque;

/// How many functions a place may hold. One that would hold more says nothing.
pub(super) const MAX_TARGETS: usize = 32;

/// A function that places hold, by the order in which the functions were met.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct TargetId(pub(super) u32);

impl TargetId {
    pub(super) fn index(self) -> usize {
        self.0 as usize
    }
}

/// From one place to another.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct FlowStep {
    pub(super) from: Cell,
    pub(super) to: Cell,
    /// The call that makes the step, for an argument and for what comes back.
    pub(super) call: Option<StepCall>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct StepCall {
    pub(super) callee: Owner,
    pub(super) site: SiteId,
    /// The step brings back what the callee gives.
    pub(super) result: bool,
}

impl FlowStep {
    /// The call that hands the value over as an argument.
    pub(super) fn argument_of(&self) -> Option<SiteId> {
        self.call.filter(|call| !call.result).map(|call| call.site)
    }
}

#[derive(Default)]
struct Place {
    /// In the order in which they came. Those of a poisoned place stay for the walk that is in them.
    held: Vec<TargetId>,
    /// Something was put here once.
    made: bool,
    poisoned: bool,
    pseudo_dropped: bool,
    queued: bool,
    next: Vec<Cell>,
    /// The functions that are written here by name.
    seeds: Vec<TargetId>,
}

/// The walk over what a place holds. The place may get more meanwhile, which the walk reaches, and may lose what is ahead.
#[derive(Clone, Copy)]
struct Walk {
    cell: Cell,
    next: usize,
}

#[derive(Default)]
pub(super) struct Graph {
    places: Vec<Place>,
    edges: NumberSet<(Cell, Cell)>,
    /// The edges with the call that makes each.
    steps: Vec<FlowStep>,
    /// Which targets are functions written in place.
    pseudo: Vec<bool>,
    queue: VecDeque<Cell>,
    walk: Option<Walk>,
    /// How much was done.
    work: u64,
}

impl Graph {
    fn place(&self, cell: Cell) -> Option<&Place> {
        self.places.get(cell.index())
    }

    fn place_mut(&mut self, cell: Cell) -> &mut Place {
        if self.places.len() <= cell.index() {
            self.places.resize_with(cell.index() + 1, Place::default);
        }
        &mut self.places[cell.index()]
    }

    /// A function that no place holds yet.
    pub(super) fn add_function(&mut self, is_pseudo: bool) -> TargetId {
        self.pseudo.push(is_pseudo);
        TargetId(self.pseudo.len() as u32 - 1)
    }

    /// What a place holds; nothing where it is poisoned.
    pub(super) fn held(&self, cell: Cell) -> &[TargetId] {
        self.place(cell).filter(|place| !place.poisoned).map_or(&[], |place| &place.held)
    }

    pub(super) fn is_poisoned(&self, cell: Cell) -> bool {
        self.place(cell).is_some_and(|place| place.poisoned)
    }

    /// Whether the place gave up the functions written in place that it held.
    pub(super) fn has_dropped_pseudos(&self, cell: Cell) -> bool {
        self.place(cell).is_some_and(|place| place.pseudo_dropped)
    }

    /// Whether nothing ever was here, or it left again without a trace.
    pub(super) fn is_empty(&self, cell: Cell) -> bool {
        self.held(cell).is_empty() && !self.is_poisoned(cell) && !self.has_dropped_pseudos(cell)
    }

    pub(super) fn seeds(&self, cell: Cell) -> &[TargetId] {
        self.place(cell).map_or(&[], |place| &place.seeds)
    }

    pub(super) fn steps(&self) -> &[FlowStep] {
        &self.steps
    }

    pub(super) fn work(&self) -> u64 {
        self.work
    }

    pub(super) fn is_settled(&self) -> bool {
        self.queue.is_empty()
    }

    fn enqueue(&mut self, cell: Cell) {
        if !std::mem::replace(&mut self.place_mut(cell).queued, true) {
            self.queue.push_back(cell);
        }
    }

    /// Puts every place that something was put into on the queue.
    pub(super) fn enqueue_all(&mut self) {
        for cell in (0..self.places.len()).map(Cell::at) {
            if self.is_filled(cell) {
                self.enqueue(cell);
            }
        }
    }

    /// The next place whose contents changed, with one step of work done for it.
    pub(super) fn take(&mut self) -> Option<Cell> {
        let cell = self.queue.pop_front()?;
        self.place_mut(cell).queued = false;
        self.work += 1;
        Some(cell)
    }

    /// Whether the place has a set, which may be empty again.
    pub(super) fn is_filled(&self, cell: Cell) -> bool {
        self.place(cell).is_some_and(|place| place.made && !place.poisoned)
    }

    // port: src/core/value-flow.ts#solve.poison@POISON
    fn poison(&mut self, cell: Cell) {
        if !std::mem::replace(&mut self.place_mut(cell).poisoned, true) {
            self.enqueue(cell);
        }
    }

    /// Takes the functions written in place out of a place that would hold too many, so that the named ones stay when they fit:
    /// a closure at each of many calls never costs the place the function that another call hands over. None of them stays, for a
    /// part of them would be a choice without a reason, and every place that this one flows into drops its own too.
    // port: src/core/value-flow.ts#solve.dropPseudos@DROPPSEUDOS
    fn drop_pseudos(&mut self, cell: Cell) {
        let pseudo = std::mem::take(&mut self.pseudo);
        let place = self.place_mut(cell);
        let (first, before) = (!std::mem::replace(&mut place.pseudo_dropped, true), place.held.len());
        let mut passed = 0;
        if first && !place.poisoned {
            let mut at = 0;
            let walked = self.walk.filter(|walk| walk.cell == cell).map_or(0, |walk| walk.next);
            self.places[cell.index()].held.retain(|target| {
                let goes = pseudo[target.index()];
                passed += usize::from(goes && at < walked);
                at += 1;
                !goes
            });
        }
        self.pseudo = pseudo;
        if self.places[cell.index()].held.len() < before {
            if let Some(walk) = self.walk.as_mut().filter(|walk| walk.cell == cell) {
                walk.next -= passed;
            }
            self.enqueue(cell);
        }
    }

    // port: src/core/value-flow.ts#solve.addTarget@ADDTARGET
    fn add_target(&mut self, cell: Cell, target: TargetId) {
        let is_pseudo = self.pseudo[target.index()];
        let place = self.place_mut(cell);
        if place.poisoned || is_pseudo && place.pseudo_dropped {
            return;
        }
        place.made = true;
        if place.held.contains(&target) {
            return;
        }
        if place.held.len() >= MAX_TARGETS {
            self.drop_pseudos(cell);
            if is_pseudo {
                return;
            }
            if self.places[cell.index()].held.len() >= MAX_TARGETS {
                self.poison(cell);
                return;
            }
        }
        self.places[cell.index()].held.push(target);
        self.enqueue(cell);
    }

    /// Writes a function into a place by its name.
    pub(super) fn seed(&mut self, cell: Cell, target: TargetId) {
        self.place_mut(cell).seeds.push(target);
        self.add_target(cell, target);
    }

    // port: src/core/value-flow.ts#solve.flow@FLOW
    fn flow(&mut self, from: Cell, to: Cell) {
        if from == to {
            return;
        }
        self.work += 1;
        if self.is_poisoned(to) {
            return;
        }
        if self.is_poisoned(from) {
            self.poison(to);
            return;
        }
        if self.has_dropped_pseudos(from) {
            self.drop_pseudos(to);
        }
        // The place that is read is another one than the one that is written, so it stays as it is.
        let mut at = 0;
        while let Some(target) = self.held(from).get(at).copied() {
            self.add_target(to, target);
            if self.is_poisoned(to) {
                return;
            }
            at += 1;
        }
    }

    /// Hands what a place holds on to those behind it.
    pub(super) fn flow_on(&mut self, cell: Cell) {
        let mut at = 0;
        while let Some(to) = self.place(cell).and_then(|place| place.next.get(at)).copied() {
            self.flow(cell, to);
            at += 1;
        }
    }

    // port: src/core/value-flow.ts#solve.addEdge@ADDEDGE
    pub(super) fn add_edge(&mut self, from: Cell, to: Cell, call: Option<StepCall>) {
        let step = FlowStep { from, to, call };
        if call.is_some() {
            self.steps.push(step);
        }
        if from == to || !self.edges.insert((from, to)) {
            return;
        }
        if call.is_none() {
            self.steps.push(step);
        }
        self.place_mut(from).next.push(to);
        self.flow(from, to);
    }

    /// Begins a walk over what the place holds now and gets on the way.
    pub(super) fn begin_walk(&mut self, cell: Cell) {
        self.walk = Some(Walk { cell, next: 0 });
    }

    /// The next one of the walk. What a place held when it was poisoned is walked to its end.
    pub(super) fn walk_on(&mut self) -> Option<TargetId> {
        let walk = self.walk.as_mut()?;
        let target = self.places[walk.cell.index()].held.get(walk.next).copied();
        walk.next += 1;
        if target.is_none() {
            self.walk = None;
        }
        target
    }
}
