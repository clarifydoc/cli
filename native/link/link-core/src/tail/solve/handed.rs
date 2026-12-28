//! Which callers of a function hand it the function that it calls through a parameter (`handedNeeds` of
//! `src/core/handed-calls.ts`).
//!
//! `save(block) { block() }` runs what each of its callers hands in, so the edge `save → write` is a fact about `save` and says
//! nothing of one caller. The solver knows more: which argument of which call holds `write`. That stands in a table of needs,
//! and a link names a row of it.

use super::arrivals::{FlowGraph, Into, Lasting, OpenCall, OpenCalls, Queue, DEPTH};
use super::graph::TargetId;
use super::keys::{Cell, SiteId};
use super::scopes::Owner;
use crate::tail::{CallSiteKey, HandedNeed, MethodRef, NeedSite};
use crate::Res;
use link_api::{NumberMap, NumberSet, NumberTable};
use model::FileId;
use std::rc::Rc;

/// The places that all walks for the places of one file visit at most. Past it a link states no need.
const PLACES_PER_FILE: usize = 200_000;

/// What the walks need beside the graph.
pub(super) trait HandedGraph: FlowGraph {
    /// Whether all that the place holds is known: it holds something, nothing of it was dropped for being too much, and nothing
    /// may be there without a name.
    fn is_told(&mut self, cell: Cell) -> Res<bool>;
    /// Whether the first function is the second one or is written in it.
    fn is_within(&self, inner: Owner, outer: Owner) -> bool;
    /// Whether running `held` may run `target`: an override of the held method, another overload of its name.
    fn may_run(&self, held: TargetId, target: TargetId) -> Res<bool>;
    /// The function that the call is written in.
    fn caller_of(&self, site: SiteId) -> Res<Owner>;
    /// Whether the function calls the same callee again with arguments that the solver did not bind.
    fn is_unread(&self, site: SiteId) -> bool;
    /// Whether every call of the function is one of these.
    fn is_every_call(&mut self, owner: Owner, sites: &NumberTable<SiteId, Vec<u32>>) -> bool;
    // port: src/core/handed-calls.ts#handedSite@74637c03cab4
    fn place_of(&self, site: SiteId) -> CallSiteKey;
    fn symbol_of(&self, owner: Owner) -> Res<MethodRef>;
}

/// What one call says of a function that its callee needs: it hands it over, hands something else, or hands what its own caller
/// must hand it. `None` where nothing is known.
type Handing = Option<NeedSite>;

/// Several calls read as one: one that hands it over is enough, and only when each hands something else does none.
// port: src/core/handed-calls.ts#combined@f992f6860b1a
fn combined(all: &[Handing]) -> Handing {
    if all.contains(&Some(NeedSite::Hands)) {
        return Some(NeedSite::Hands);
    }
    let mut needs = all.iter().flatten().filter(|one| matches!(one, NeedSite::Need(_)));
    if let Some(first) = needs.next() {
        return Some(*first).filter(|first| needs.all(|one| one == first));
    }
    Some(NeedSite::Other).filter(|_| !all.is_empty() && all.iter().all(|one| *one == Some(NeedSite::Other)))
}

/// Several arguments of one call read as one: only when each hands something else does the call.
// port: src/core/handed-calls.ts#among@8b3b2794e4e5
fn among(all: &[Handing]) -> Handing {
    if all.contains(&None) {
        None
    } else {
        combined(all)
    }
}

/// Where a function comes in that is in a place.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Entries {
    /// By these parameters alone, in the order of their numbers.
    Parameters(Rc<[Cell]>),
    /// Not by parameters alone: the function holds it whoever calls it.
    Within,
    /// The walk is too long to say.
    TooFar,
}

/// The question for one state of a solve.
pub(super) struct HandedNeeds<'n> {
    /// All needs that were found, those of other solves among them: solves that share a table never share a number.
    table: &'n mut Vec<HandedNeed>,
    /// Where the needs of this solve begin.
    first: u32,
    into: Option<Rc<Into>>,
    spent: NumberMap<FileId, usize>,
    walked: NumberMap<(Cell, TargetId, Owner), Entries>,
    needs: NumberMap<(TargetId, Rc<[Cell]>), u32>,
    /// The needs that each call of their owner answers with something else.
    nowhere: NumberSet<u32>,
}

// port: src/core/handed-calls.ts#handedNeeds@ab05db844a30
impl<'n> HandedNeeds<'n> {
    pub(super) fn new(table: &'n mut Vec<HandedNeed>, first: u32) -> Self {
        let (spent, walked, needs) = (NumberMap::default(), NumberMap::default(), NumberMap::default());
        HandedNeeds { table, first, into: None, spent, walked, needs, nowhere: NumberSet::default() }
    }

    /// The callers that hand `target` to the function around the place, as the number of a row. `None` where the function holds
    /// it whoever calls it (its own table, a field, a default), or where the walk is too long to say.
    pub(super) fn ask(&mut self, graph: &mut impl HandedGraph, cell: Cell, target: TargetId, holder: Owner) -> Res<Option<u32>> {
        if self.into.is_none() {
            self.into = Some(Rc::new(Into::of(graph.steps())));
        }
        match self.entries(graph, cell, target, holder) {
            Entries::Parameters(formals) => self.need_of(graph, &formals, target),
            Entries::Within | Entries::TooFar => Ok(None),
        }
    }

    fn inflow(&self) -> Rc<Into> {
        self.into.clone().unwrap_or_default()
    }

    /// The parameters of `holder`, or of a function around it, by which `target` arrives in the place.
    fn entries(&mut self, graph: &impl HandedGraph, start: Cell, target: TargetId, holder: Owner) -> Entries {
        if let Some(known) = self.walked.get(&(start, target, holder)) {
            return known.clone();
        }
        let answer = self.walk(graph, start, target, holder);
        self.walked.insert((start, target, holder), answer.clone());
        answer
    }

    fn walk(&mut self, graph: &impl HandedGraph, start: Cell, target: TargetId, holder: Owner) -> Entries {
        let (into, mut queue, mut formals) = (self.inflow(), Queue::default(), Vec::new());
        queue.visit(graph, start, OpenCalls::default());
        let spent = self.spent.entry(graph.file_of(start)).or_default();
        let is_held = |cell| graph.held(cell).contains(&target);
        let (mut at, mut answer) = (0, None);
        while let Some((cell, open)) = queue.get(at).filter(|_| answer.is_none()) {
            if *spent + at >= PLACES_PER_FILE {
                answer = Some(Entries::TooFar);
                break;
            }
            at += 1;
            // It is written here by name, or read from what any call may have written: whoever calls the holder runs it.
            if graph.owner_of(cell).is_none() || graph.seeds(cell).contains(&target) {
                answer = Some(Entries::Within);
                break;
            }
            let is_older = graph.outlives(cell) == Some(Lasting::Yes);
            for step in into.plain(cell).iter().map(|step| graph.steps()[*step as usize]).filter(|step| is_held(step.from)) {
                if is_older {
                    answer = Some(Entries::Within);
                    break;
                }
                queue.visit(graph, step.from, step.call.map_or(open, |call| open.with(OpenCall { callee: call.callee, site: call.site })));
            }
            if answer.is_some() {
                break;
            }
            if let Some(run) = open.last() {
                for step in into.arguments(cell, run.site).iter().map(|step| graph.steps()[*step as usize]).filter(|step| is_held(step.from)) {
                    queue.visit(graph, step.from, open.without_last());
                }
                continue;
            }
            let mut arguments = into.sites(cell).iter().flat_map(|site| into.arguments(cell, *site)).map(|step| graph.steps()[*step as usize]);
            let Some(entered) = arguments.find(|step| is_held(step.from)).and_then(|step| step.call) else { continue };
            if !graph.is_within(holder, entered.callee) {
                answer = Some(Entries::Within);
            } else if !formals.contains(&cell) {
                formals.push(cell);
            }
        }
        *spent += queue.len();
        answer.unwrap_or_else(|| {
            formals.sort_unstable_by_key(|cell| cell.index());
            if formals.is_empty() {
                Entries::Within
            } else {
                Entries::Parameters(formals.into())
            }
        })
    }

    /// The parameter of `holder`, or of a function around it, that a place stands for whole, through locals that hold nothing
    /// else.
    fn parameter_of(&self, graph: &impl HandedGraph, cell: Cell, holder: Owner) -> Option<Cell> {
        let (into, mut at) = (self.inflow(), cell);
        for _ in 0..DEPTH {
            if into.is_empty(at) || !graph.seeds(at).is_empty() || graph.outlives(at) == Some(Lasting::Yes) {
                return None;
            }
            let owner = graph.owner_of(at)?;
            let [step, others @ ..] = into.plain(at) else {
                return Some(at).filter(|_| graph.is_within(holder, owner));
            };
            let step = graph.steps()[*step as usize];
            if !others.is_empty() || !into.sites(at).is_empty() || step.call.is_some() {
                return None;
            }
            at = step.from;
        }
        None
    }

    /// What an argument says in which `target` never arrives: what the caller's own caller hands it where it is a parameter,
    /// else something else where all that it holds is known.
    fn besides(&mut self, graph: &mut impl HandedGraph, cell: Cell, target: TargetId, holder: Owner) -> Res<Handing> {
        // Nobody hands `target` to that parameter, or it would arrive: each caller says something else, or nothing.
        if let Some(formal) = self.parameter_of(graph, cell, holder) {
            let Some(need) = self.need_of(graph, &Rc::from([formal]), target)? else { return Ok(None) };
            if self.nowhere.contains(&need) {
                return Ok(Some(NeedSite::Other));
            }
            self.table[need as usize].unknown = true;
            return Ok(Some(NeedSite::Need(need)));
        }
        if !graph.is_told(cell)? {
            return Ok(None);
        }
        for at in 0..graph.held(cell).len() {
            if graph.may_run(graph.held(cell)[at], target)? {
                return Ok(None);
            }
        }
        Ok(Some(NeedSite::Other))
    }

    fn need_of(&mut self, graph: &mut impl HandedGraph, formals: &Rc<[Cell]>, target: TargetId) -> Res<Option<u32>> {
        let Some(owner) = graph.owner_of(formals[0]).filter(|owner| formals.iter().all(|formal| graph.owner_of(*formal) == Some(*owner))) else {
            return Ok(None);
        };
        let key = (target, Rc::clone(formals));
        if let Some(known) = self.needs.get(&key) {
            return Ok(Some(*known));
        }
        let need = self.table.len() as u32;
        self.table.push(HandedNeed { id: need, in_solve: need - self.first, owner: graph.symbol_of(owner)?, sites: Vec::new(), unknown: false });
        // It is kept before its sites are read: a function that hands its parameter on to itself needs what it needs.
        self.needs.insert(key, need);
        let (into, mut sites) = (self.inflow(), NumberTable::<SiteId, Vec<u32>>::default());
        for formal in formals.iter() {
            for site in into.sites(*formal) {
                sites.get_or_set(*site, Vec::new).extend(into.arguments(*formal, *site));
            }
        }
        let mut says = NumberTable::<CallSiteKey, Vec<Handing>>::default();
        for (site, arguments) in sites.rows() {
            let handings = self.handings(graph, (*site, arguments), formals.len(), target)?;
            says.get_or_set(graph.place_of(*site), Vec::new).extend(handings);
        }
        let mut is_elsewhere = !says.is_empty() && graph.is_every_call(owner, &sites);
        for (place, all) in says.rows() {
            let one = combined(all);
            self.table[need as usize].sites.extend(one.map(|one| (*place, one)));
            if one != Some(NeedSite::Other) && one != Some(NeedSite::Need(need)) {
                is_elsewhere = false;
            }
        }
        if is_elsewhere {
            self.nowhere.insert(need);
        }
        Ok(Some(need))
    }

    /// What one call with these arguments says, which is one thing for all of them where none holds `target`.
    fn handings(&mut self, graph: &mut impl HandedGraph, (site, arguments): (SiteId, &[u32]), formals: usize, target: TargetId) -> Res<Vec<Handing>> {
        let steps: Vec<(Cell, Cell)> = arguments.iter().map(|step| graph.steps()[*step as usize]).map(|step| (step.from, step.to)).collect();
        let (mut says, mut entered) = (Vec::new(), NumberSet::default());
        for from in steps.iter().map(|(from, _)| *from).filter(|from| graph.held(*from).contains(&target)).collect::<Vec<_>>() {
            says.push(match self.entries(graph, from, target, graph.caller_of(site)?) {
                Entries::Parameters(formals) => self.need_of(graph, &formals, target)?.map(NeedSite::Need),
                Entries::Within => Some(NeedSite::Hands),
                Entries::TooFar => None,
            });
        }
        if !says.is_empty() {
            return Ok(says);
        }
        let has_every = steps.iter().filter(|(_, to)| entered.insert(*to)).count() == formals;
        if !has_every || graph.is_unread(site) {
            return Ok(vec![None]);
        }
        for (from, _) in steps {
            says.push(self.besides(graph, from, target, graph.caller_of(site)?)?);
        }
        Ok(vec![among(&says)])
    }
}
