//! The links of a solve, and who has to hand each function over.

use super::arrivals::{Arrivals, FlowGraph, Lasting};
use super::graph::{FlowStep, TargetId};
use super::handed::{HandedGraph, HandedNeeds};
use super::keys::{Cell, SiteId};
use super::scopes::{Named, Owner};
use super::solver::Solver;
use crate::classes::Hit;
use crate::tables::TypeRef;
use crate::tail::values::host::HeldTarget;
use crate::tail::{CallSiteKey, HandedNeed};
use crate::{Link, LinkForm, Res};
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use model::{ClassInfoKind, Confidence, FileId, Num, SymbolLinkStrategy, ValueFlowFact};
use std::rc::Rc;

/// How many functions a call may reach for each link to be more than a guess.
const INFERRED_TARGETS: usize = 4;

/// How many classes above the one of a method are asked whether they declare it.
const MOST_PARENTS: usize = 16;

/// The file, symbol, line and column of what a link reaches.
type Reached = (FileId, Text, u32, Option<u32>);

/// The links as far as they are made.
#[derive(Default)]
pub(super) struct Emitted {
    pub(super) links: Vec<Link>,
    /// Where each of them comes from.
    from: Vec<Origin>,
    /// What each is told from others by.
    known: NumberSet<(SiteId, Reached)>,
    /// How many functions each place held when its links were made.
    held_then: NumberMap<Cell, usize>,
    /// What the facts write, once somebody asked.
    written: Option<Rc<Written>>,
    /// The places that are only partly known, as the graph stands.
    partly: Option<NumberSet<Cell>>,
    /// The calls of each function, those whose arguments no fact states among them.
    calls_of: Option<NumberMap<Owner, Vec<SiteId>>>,
}

#[derive(Clone, Copy)]
struct Origin {
    cell: Cell,
    target: TargetId,
    /// The function that makes the call.
    holder: Owner,
}

/// What the facts write into the places, as far as the state of a solve says whether that is known.
#[derive(Default)]
struct Written {
    /// Places with something that nobody can say.
    open: Vec<Cell>,
    /// Places with what a call gives back.
    results: Vec<(Cell, SiteId)>,
    /// Places with what other places hold: one of those is enough.
    values: Vec<(Cell, Vec<Cell>)>,
}

impl FlowGraph for Solver<'_, '_, '_, '_> {
    fn steps(&self) -> &[FlowStep] {
        self.graph.steps()
    }

    fn seeds(&self, cell: Cell) -> &[TargetId] {
        self.graph.seeds(cell)
    }

    fn held(&self, cell: Cell) -> &[TargetId] {
        self.graph.held(cell)
    }

    fn owner_of(&self, cell: Cell) -> Option<Owner> {
        self.cells.key(cell).owner()
    }

    fn outlives(&self, cell: Cell) -> Option<Lasting> {
        self.lasting.get(&cell).copied()
    }

    fn file_of(&self, cell: Cell) -> FileId {
        self.cells.key(cell).file()
    }
}

impl HandedGraph for Solver<'_, '_, '_, '_> {
    fn is_told(&mut self, cell: Cell) -> Res<bool> {
        if self.graph.has_dropped_pseudos(cell) || self.graph.held(cell).is_empty() {
            return Ok(false);
        }
        if self.emitted.partly.is_none() {
            self.emitted.partly = Some(self.partly_known()?);
        }
        Ok(self.emitted.partly.as_ref().is_some_and(|partly| !partly.contains(&cell)))
    }

    fn is_within(&self, inner: Owner, outer: Owner) -> bool {
        let function = |owner| self.scopes.by_owner(owner).and_then(|scope| self.scopes.function(self.cx.run.model(), scope));
        inner == outer
            || inner.0 == outer.0
                && function(inner).zip(function(outer)).is_some_and(|(inner, outer)| outer.line <= inner.line && inner.end_line <= outer.end_line)
    }

    /// It is `mayRun` of `solve`.
    fn may_run(&self, held: TargetId, target: TargetId) -> Res<bool> {
        let texts = &self.cx.run.texts;
        let [HeldTarget { file, symbol, .. }, other] = [held, target].map(|target| self.targets[target.index()]);
        if (file, symbol) == (other.file, other.symbol) {
            return Ok(true);
        }
        let [Some((above, method)), Some((below, same))] = [symbol, other.symbol].map(|symbol| texts.get(symbol).rsplit_once('.')) else { return Ok(false) };
        if method != same {
            return Ok(false);
        }
        let above = TypeRef { name: texts.keep(above), file };
        if self.host.class_at(file, above.name).is_some_and(|class| class.of(self.cx.run.model()).kind == Some(ClassInfoKind::Interface)) {
            return Ok(true);
        }
        let mut at = Some(TypeRef { name: texts.keep(below), file: other.file });
        for _ in 0..MOST_PARENTS {
            let Some(class) = at else { break };
            if class == above {
                return Ok(true);
            }
            at = self.host.parent_of(class.file, class.name)?;
        }
        Ok(false)
    }

    fn caller_of(&self, site: SiteId) -> Res<Owner> {
        let Some(caller) = self.calls[site.index()].caller else { outside!("value-flow", 1443) };
        Ok(self.scopes.get(caller).owner())
    }

    fn is_unread(&self, site: SiteId) -> bool {
        self.calls[site.index()].is_unread
    }

    fn is_every_call(&mut self, owner: Owner, sites: &NumberTable<SiteId, Vec<u32>>) -> bool {
        if self.emitted.calls_of.is_none() {
            self.emitted.calls_of = Some(self.calls_by_callee());
        }
        let calls = self.emitted.calls_of.as_ref().and_then(|calls| calls.get(&owner));
        calls.is_none_or(|calls| calls.iter().all(|site| sites.contains(*site)))
    }

    fn place_of(&self, site: SiteId) -> CallSiteKey {
        let key = self.calls[site.index()].key;
        CallSiteKey { file: key.file, line: key.line, call: key.call }
    }

    fn symbol_of(&self, owner: Owner) -> Res<Hit> {
        let Some(scope) = self.scopes.by_owner(owner) else { outside!("value-flow", 1445) };
        let of = self.scopes.get(scope);
        Ok(Hit { file: of.file, symbol: of.symbol, line: self.scopes.function(self.cx.run.model(), scope).map_or(0, |function| function.line) })
    }
}

impl Solver<'_, '_, '_, '_> {
    /// What the facts write. The names are asked for their places anew, so some places can come to be here.
    ///
    /// It is `readWritten` of `solve`.
    fn read_written(&mut self) -> Res<Written> {
        /// What is written on a line under a name: a seed and a copy of a name that is a function or a variable say one thing.
        #[derive(Default)]
        struct Value {
            known: bool,
            from: Vec<Cell>,
        }
        let (scopes, texts, model) = (self.scopes, &self.cx.run.texts, self.cx.run.model());
        let named_as = |name: Text| texts.keep(written_name(texts.get(name)));
        let mut written = Written::default();
        let mut values: NumberTable<(Cell, u32, Text), Value> = NumberTable::default();
        for scope in scopes.ids() {
            for fact in &scopes.get(scope).facts {
                if self.is_handed_on(fact) {
                    continue;
                }
                let to = match fact {
                    ValueFlowFact::Arg(_) | ValueFlowFact::Invoke(_) => continue,
                    ValueFlowFact::Return(_) => Some(self.result_cell(scope)),
                    ValueFlowFact::Seed(id) => self.cell_of(scope, Named::of(model, id.of(model).to))?,
                    ValueFlowFact::Copy(id) => self.cell_of(scope, Named::of(model, id.of(model).to))?,
                    ValueFlowFact::Result(id) => self.cell_of(scope, Named::of(model, id.of(model).to))?,
                };
                let Some(to) = to else { continue };
                let from = match fact {
                    ValueFlowFact::Result(id) => {
                        let result = id.of(model);
                        let site = self.site_of(scope, result.line, result.call.into());
                        written.results.push((to, site));
                        continue;
                    }
                    ValueFlowFact::Seed(id) if id.of(model).lambda.is_none() => {
                        let (seed, known) = (id.of(model), !self.unresolved.contains(id));
                        values.get_or_set((to, seed.line, named_as(seed.r#fn.into())), Value::default).known |= known;
                        continue;
                    }
                    ValueFlowFact::Copy(id) if id.of(model).lambda.is_none() => id.of(model).from,
                    ValueFlowFact::Return(id) => id.of(model).from,
                    _ => {
                        if self.is_dropped(scope, fact) {
                            written.open.push(to);
                        }
                        continue;
                    }
                };
                let from = Named::of(model, from);
                if texts.get(from.name) == "<literal>" {
                    continue;
                }
                let cell = self.cell_of(scope, from)?;
                match fact {
                    ValueFlowFact::Copy(id) => values.get_or_set((to, id.of(model).line, named_as(from.name)), Value::default).from.extend(cell),
                    _ => written.values.push((to, cell.into_iter().collect())),
                }
            }
        }
        let unknown = values.rows().iter().filter(|(_, value)| !value.known);
        written.values.extend(unknown.map(|((to, ..), value)| (*to, value.from.clone())));
        Ok(written)
    }

    /// The places that something may be in which no fact names: a written name that means nothing here, the result of a call that
    /// nobody resolved, a branch that could not be followed, and all that these flow into. Read when the solve has ended.
    ///
    /// It is `partlyKnown` of `solve`.
    fn partly_known(&mut self) -> Res<NumberSet<Cell>> {
        let written = match &self.emitted.written {
            Some(written) => written.clone(),
            None => {
                let written = Rc::new(self.read_written()?);
                self.emitted.written.insert(written).clone()
            }
        };
        let is_empty = |cell: Cell| self.graph.is_empty(cell);
        let mut open: Vec<Cell> = written.open.clone();
        open.extend(written.results.iter().filter(|(_, site)| self.calls[site.index()].callees.is_empty()).map(|(to, _)| *to));
        open.extend(written.values.iter().filter(|(_, from)| from.iter().all(|cell| is_empty(*cell))).map(|(to, _)| *to));
        let mut next: NumberMap<Cell, Vec<Cell>> = NumberMap::default();
        for step in self.graph.steps() {
            next.entry(step.from).or_default().push(step.to);
            if step.call.is_some() && is_empty(step.from) {
                open.push(step.to);
            }
        }
        let mut found = NumberSet::default();
        while let Some(cell) = open.pop() {
            if found.insert(cell) {
                open.extend(next.get(&cell).into_iter().flatten());
            }
        }
        Ok(found)
    }

    /// Where the calls of each function stand by the links.
    ///
    /// It is `callsByCallee` of `solve`.
    fn calls_by_callee(&self) -> NumberMap<Owner, Vec<SiteId>> {
        use super::callees::Which;
        let mut calls: NumberMap<Owner, Vec<SiteId>> = NumberMap::default();
        for (site, call) in (0..).map(SiteId).zip(&self.calls) {
            for callee in call.linked.iter().map(|callee| self.callee(*callee)) {
                let (lines, one) = match &callee.which {
                    Which::All => (None, None),
                    Which::Lines(lines) => (Some(&**lines), None),
                    Which::One(scope) => (None, Some(*scope)),
                };
                for (scope, _) in self.callee_scopes(callee.symbol, lines, one) {
                    calls.entry(self.scopes.get(scope).owner()).or_default().push(site);
                }
            }
        }
        calls
    }

    /// Makes the links of every place that holds more functions than when its links were made last.
    ///
    /// What the result of a wrapper holds of the argument of another call is not what this call runs. A walk that is too long to say so
    /// drops nothing, and its links are guesses; so is what arrives only where the object of a local is older than the run.
    ///
    /// It is `emit` of `solve`.
    pub(super) fn emit(&mut self) {
        let mut arrivals = Arrivals::default();
        let mut emitted = std::mem::take(&mut self.emitted);
        for (cell, sites) in self.invokes.rows() {
            let held = self.graph.held(*cell);
            if held.is_empty() || emitted.held_then.get(cell) == Some(&held.len()) {
                continue;
            }
            emitted.held_then.insert(*cell, held.len());
            let of = |target: TargetId| self.targets[target.index()];
            let sure = arrivals.ask(self, *cell, held, false);
            let arrived = if sure.as_ref().is_some_and(|sure| sure.len() < held.len()) { arrivals.ask(self, *cell, held, true) } else { sure.clone() };
            let mut reached: Vec<TargetId> = held.iter().copied().filter(|target| arrived.as_ref().is_none_or(|arrived| arrived.contains(target))).collect();
            // A call that settles on an overload goes before a tie that rests on it.
            reached.sort_by_key(|target| of(*target).tied);
            let is_few = reached.len() <= INFERRED_TARGETS || count_names(reached.iter().map(|target| of(*target))) <= INFERRED_TARGETS;
            for invoke in sites.iter().filter(|invoke| !invoke.nearer) {
                let source = self.scopes.get(invoke.scope);
                let is_test = self.cx.is_test_support(source.file);
                for target in &reached {
                    let HeldTarget { file, symbol, line, column, overload, chosen, tied } = of(*target);
                    if !is_test && self.cx.is_test_support(file) {
                        continue;
                    }
                    // The order of what is written is not known here, so a wrapper written in place that reads a member and then replaces
                    // it (`const old = x.f; x.f = () => old()`) would call itself. A function with a name that hands itself on is
                    // recursion.
                    if (file, symbol) == (source.file, source.symbol) && self.cx.run.texts.get(symbol).starts_with('<') {
                        continue;
                    }
                    if !emitted.known.insert((invoke.site, (file, symbol, line, column))) {
                        continue;
                    }
                    let is_sure = is_few && !tied && sure.as_ref().is_some_and(|sure| sure.contains(target));
                    emitted.from.push(Origin { cell: *cell, target: *target, holder: source.owner() });
                    emitted.links.push(Link {
                        confidence: Some(if is_sure { Confidence::Inferred } else { Confidence::Ambiguous }),
                        source_column: invoke.column.and_then(Num::new),
                        target_column: column.and_then(Num::new),
                        overload,
                        chosen,
                        resolved_by_text: true,
                        form: LinkForm::Made,
                        ..Link::between((source.file, source.symbol, invoke.line), invoke.call, (file, symbol, line).into()).by(SymbolLinkStrategy::ValueFlow)
                    });
                }
            }
        }
        self.emitted = emitted;
    }

    /// Says for each link what the callers must hand over, as the graph stands: it is asked again when the callers of an interface
    /// have been bound. A link whose place overflowed since keeps what it had.
    ///
    /// It is `stateNeeds` of `solve`.
    pub(super) fn state_needs(&mut self, needs: &mut Vec<HandedNeed>, first: u32, again: bool) -> Res<()> {
        if again && !self.kind.say_handed {
            return Ok(());
        }
        self.emitted.partly = None;
        let mut handed = HandedNeeds::new(needs, first);
        for at in 0..self.emitted.links.len() {
            let Origin { cell, target, holder } = self.emitted.from[at];
            if let Some(need) = handed.ask(self, cell, target, holder)? {
                self.emitted.links[at].handed = Num::new(need);
            }
        }
        Ok(())
    }
}

/// How many functions there are, where the overloads of a name are one.
pub(super) fn count_names(targets: impl Iterator<Item = HeldTarget>) -> usize {
    let (mut names, mut others) = (NumberSet::default(), 0);
    let mut count = 0;
    for target in targets {
        if target.overload {
            count += usize::from(names.insert((target.file, target.symbol)));
        } else {
            others += 1;
        }
    }
    count + others
}

/// What of a written name tells one value from another: a function written in place whole, else what stands before the first
/// point, colon or bracket.
pub(super) fn written_name(name: &str) -> &str {
    let end = if name.starts_with('<') { None } else { name.find(['.', ':', '(', '[']) };
    end.filter(|end| *end > 0).map_or(name, |end| &name[..end])
}
