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

    /// It is `poison` of `solve`.
    fn poison(&mut self, cell: Cell) {
        if !std::mem::replace(&mut self.place_mut(cell).poisoned, true) {
            self.enqueue(cell);
        }
    }

    /// Takes the functions written in place out of a place that would hold too many, so that the named ones stay when they fit:
    /// a closure at each of many calls never costs the place the function that another call hands over. None of them stays, for a
    /// part of them would be a choice without a reason, and every place that this one flows into drops its own too.
    /// It is `dropPseudos` of `solve`.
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

    /// It is `addTarget` of `solve`.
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

    /// It is `flow` of `solve`.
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

    /// It is `addEdge` of `solve`.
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};
    use link_api::Text;

    const HERE: Cell = Cell::at(0);
    const THERE: Cell = Cell::at(1);
    const BEHIND: Cell = Cell::at(2);

    /// This many functions with a name, then this many written in place, none of them anywhere.
    fn squad(named: u32, pseudo: u32) -> (Graph, Vec<TargetId>, Vec<TargetId>) {
        let mut graph = Graph::default();
        let named = (0..named).map(|_| graph.add_function(false)).collect();
        let pseudo = (0..pseudo).map(|_| graph.add_function(true)).collect();
        (graph, named, pseudo)
    }

    fn put(graph: &mut Graph, cell: Cell, all: &[TargetId]) {
        all.iter().for_each(|target| graph.seed(cell, *target));
    }

    /// Hands everything on until nothing changes.
    fn settle(graph: &mut Graph) {
        while let Some(cell) = graph.take() {
            graph.flow_on(cell);
        }
    }

    #[test]
    fn a_place_with_too_many_functions_holds_none_and_neither_do_those_behind_it() {
        let (mut graph, named, _) = squad(33, 0);
        graph.add_edge(HERE, THERE, None);
        graph.add_edge(THERE, BEHIND, None);
        put(&mut graph, HERE, &named[..32]);
        settle(&mut graph);
        assert_eq!([HERE, THERE, BEHIND].map(|cell| graph.held(cell).len()), [32; 3]);
        put(&mut graph, HERE, &named[31..]);
        settle(&mut graph);
        assert_eq!([HERE, THERE, BEHIND].map(|cell| (graph.held(cell).len(), graph.is_poisoned(cell), graph.is_empty(cell))), [(0, true, false); 3]);
        // Nothing comes back into it, but what was written there by name is known.
        graph.seed(HERE, named[0]);
        assert_eq!((graph.held(HERE).len(), graph.seeds(HERE).len(), graph.is_filled(HERE)), (0, 35, false));
    }

    #[test]
    fn the_functions_written_in_place_go_first_and_from_all_places_behind() {
        let (mut graph, named, pseudo) = squad(31, 2);
        graph.add_edge(HERE, THERE, None);
        put(&mut graph, THERE, &pseudo[1..]);
        put(&mut graph, HERE, &named[..30]);
        put(&mut graph, HERE, &pseudo);
        assert!(!graph.has_dropped_pseudos(HERE));
        put(&mut graph, HERE, &named[30..]);
        settle(&mut graph);
        for cell in [HERE, THERE] {
            assert_eq!((graph.held(cell), graph.has_dropped_pseudos(cell), graph.is_poisoned(cell)), (named.as_slice(), true, false));
        }
        // None gets in again, and one alone is no trace of nothing.
        put(&mut graph, THERE, &pseudo);
        assert_eq!(graph.held(THERE), named);
    }

    #[test]
    fn a_function_written_in_place_that_finds_no_room_changes_no_named_one() {
        let (mut graph, named, pseudo) = squad(32, 1);
        put(&mut graph, HERE, &named);
        put(&mut graph, HERE, &pseudo);
        assert_eq!((graph.held(HERE), graph.has_dropped_pseudos(HERE)), (named.as_slice(), true));
    }

    #[test]
    fn a_walk_reaches_what_comes_meanwhile_and_not_what_goes() {
        let (mut graph, named, pseudo) = squad(32, 2);
        put(&mut graph, HERE, &[pseudo[0], named[0], named[1], pseudo[1], named[2]]);
        graph.begin_walk(HERE);
        assert_eq!([graph.walk_on(), graph.walk_on()], [Some(pseudo[0]), Some(named[0])]);
        // The first of the walked ones goes and one that is ahead: the walk goes on behind the last that it was at.
        put(&mut graph, HERE, &named[3..]);
        let mut rest = Vec::new();
        while let Some(target) = graph.walk_on() {
            rest.push(target);
        }
        assert_eq!(rest, named[1..]);
        assert_eq!(graph.walk_on(), None);
    }

    #[test]
    fn a_walk_goes_to_the_end_of_a_place_that_is_poisoned_meanwhile() {
        let (mut graph, named, _) = squad(33, 0);
        put(&mut graph, HERE, &named[..32]);
        graph.begin_walk(HERE);
        graph.walk_on();
        put(&mut graph, HERE, &named[32..]);
        assert!(graph.is_poisoned(HERE));
        assert_eq!(std::iter::from_fn(|| graph.walk_on()).count(), 31);
    }

    #[test]
    fn each_edge_flows_once_and_each_call_that_makes_it_is_a_step() {
        let (mut graph, named, _) = squad(1, 0);
        put(&mut graph, HERE, &named);
        let callee = with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| (cx.file_of("src/club.ts"), Text::EMPTY));
        let call = |site| Some(StepCall { callee, site: SiteId(site), result: false });
        graph.add_edge(HERE, THERE, None);
        graph.add_edge(HERE, THERE, None);
        graph.add_edge(HERE, THERE, call(0));
        graph.add_edge(HERE, THERE, call(1));
        graph.add_edge(HERE, HERE, None);
        graph.add_edge(HERE, HERE, call(2));
        assert_eq!((graph.steps().len(), graph.work(), graph.held(THERE)), (4, 1, named.as_slice()));
        assert_eq!(graph.steps().iter().map(FlowStep::argument_of).collect::<Vec<_>>(), [None, Some(SiteId(0)), Some(SiteId(1)), Some(SiteId(2))]);
        // A place that is taken off the queue is work, and so is each edge from it.
        settle(&mut graph);
        assert_eq!((graph.work(), graph.is_settled()), (4, true));
        graph.enqueue_all();
        assert_eq!([graph.take(), graph.take(), graph.take()], [Some(HERE), Some(THERE), None]);
    }
}
