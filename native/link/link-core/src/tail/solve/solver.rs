//! One solve: its state, and the order in which it goes.

use super::arrivals::Lasting;
use super::bindings::Bindings;
use super::callees::{Callee, CalleeId, Fits, RequirementCall, Which};
use super::facts::{Lambdas, TargetKey};
use super::graph::{Graph, TargetId};
use super::keys::{Cell, CellKey, Cells, FlowSite, SiteId};
use super::links::Emitted;
use super::scopes::{ScopeId, Scopes};
use crate::name_set::NameSet;
use crate::tail::values::host::HeldTarget;
use crate::tail::{FlowHost, HandedNeed};
use crate::{Cx, Link, Res};
use link_api::{Cached, NumberMap, NumberSet, NumberTable, Text};
use model::{FileId, Id, Stored, ValueCell, ValueFlowFactSeed};

/// What no solve changes: the functions with their facts, and what they bind.
pub(super) struct Ground<'r, 'm> {
    pub(super) scopes: Scopes<'r, 'm>,
    pub(super) bindings: Bindings,
    /// What a name written in a function on a line means. Every solve asks for the same ones.
    pub(super) seeds: Cached<(ScopeId, Text, u32), Option<HeldTarget>>,
}

impl<'r, 'm> Ground<'r, 'm> {
    pub(super) fn of(cx: Cx<'r, 'm>) -> Res<Self> {
        let Some(twins) = &cx.tables.line_twins else { outside!("value-flow", 396) };
        let scopes = Scopes::of(cx, twins)?;
        Ok(Ground { bindings: Bindings::of(cx, &scopes), scopes, seeds: Cached::default() })
    }
}

/// Which of the solves it is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Kind {
    /// It binds the arguments of a later call of a callee too that the same function called before.
    pub(super) with_repeated: bool,
    /// It says who hands a function over, though another solve will say it as well.
    pub(super) say_handed: bool,
}

/// What a solve finds.
#[derive(Debug, Default)]
pub(super) struct Solved {
    pub(super) links: Vec<Link>,
    /// A solve with the arguments of the repeated calls could add a link.
    pub(super) again: bool,
}

/// An argument: the place of its value, and which parameter it fills.
#[derive(Clone, Copy, Debug)]
pub(super) struct ArgUse {
    pub(super) index: i64,
    pub(super) cell: Cell,
    pub(super) name: Option<Text>,
    /// It is a list or a map, whose elements are handed over with it.
    pub(super) elements: bool,
}

/// A call that runs what a place holds.
#[derive(Clone, Copy, Debug)]
pub(super) struct InvokeSite {
    pub(super) scope: ScopeId,
    pub(super) call: Text,
    pub(super) line: u32,
    pub(super) site: SiteId,
    /// Where the call stands, in a function that shares its line with another one of its name.
    pub(super) column: Option<u32>,
    /// The call runs a nearer binding of the name and not what the place holds. It gets no link.
    pub(super) nearer: bool,
}

/// What is known of the call at one place.
pub(super) struct CallAt {
    pub(super) key: FlowSite,
    /// The function that the arguments are written in.
    pub(super) caller: Option<ScopeId>,
    pub(super) arguments: Vec<ArgUse>,
    /// The places that its result goes to.
    pub(super) results: Vec<Cell>,
    /// A fact speaks of it.
    pub(super) is_stated: bool,
    /// What the links say that it calls.
    pub(super) linked: Vec<CalleeId>,
    /// What it reaches in the solve.
    pub(super) callees: Vec<CalleeId>,
    /// It stands for a later call of the name too, whose arguments this solve does not bind.
    pub(super) is_unread: bool,
}

/// What the calls of one name in a function reach by the links.
pub(super) struct NamedCall {
    /// The first of them, where the result of a repeated call is read.
    pub(super) site: SiteId,
    pub(super) callees: Vec<CalleeId>,
}

pub(super) struct Solver<'s, 'h, 'r, 'm> {
    pub(super) host: &'s FlowHost<'h, 'r, 'm>,
    pub(super) cx: Cx<'r, 'm>,
    pub(super) scopes: &'s Scopes<'r, 'm>,
    pub(super) bindings: &'s Bindings,
    pub(super) seeds: &'s Cached<(ScopeId, Text, u32), Option<HeldTarget>>,
    pub(super) kind: Kind,
    budget: u64,

    pub(super) cells: Cells,
    /// The place of each name of a fact that was asked for, by the number of the name ([`Solver::cell_of_fact`]).
    pub(super) fact_cells: Vec<Option<Option<Cell>>>,
    pub(super) graph: Graph,
    /// The places of a function whose contents outlive its run.
    pub(super) lasting: NumberMap<Cell, Lasting>,
    /// The members that each local object without a type is given, by the place of the object.
    pub(super) members: NumberMap<CellKey, Vec<(Text, Cell)>>,
    pub(super) package_owners: NumberMap<(FileId, Text), Option<FileId>>,

    pub(super) calls: Vec<CallAt>,
    pub(super) sites: NumberMap<FlowSite, SiteId>,
    /// The calls that a fact speaks of, in the order of the facts.
    pub(super) stated: Vec<SiteId>,
    /// By the file, the caller and the name of the call.
    pub(super) by_name: NumberMap<(FileId, Text, Text), NamedCall>,
    pub(super) callees: Vec<Callee>,
    pub(super) callee_ids: NumberMap<Callee, CalleeId>,
    pub(super) fits: Fits<'m>,
    /// The calls of requirements that the first walk met; `None` once each is bound where it is met.
    pub(super) requirement_calls: Option<Vec<RequirementCall>>,
    pub(super) overloaded_names: NumberMap<FileId, NameSet>,

    pub(super) targets: Vec<HeldTarget>,
    pub(super) target_ids: NumberMap<TargetKey, TargetId>,
    pub(super) invokes: NumberTable<Cell, Vec<InvokeSite>>,
    pub(super) invoke_keys: NumberSet<(Cell, SiteId)>,
    pub(super) lambdas: Lambdas,
    /// The seeds whose names mean nothing that is known.
    pub(super) unresolved: NumberSet<Id<ValueFlowFactSeed>>,
    pub(super) repeated: Vec<ArgUse>,
    pub(super) emitted: Emitted,
}

impl<'s, 'h, 'r, 'm> Solver<'s, 'h, 'r, 'm> {
    // port: src/core/value-flow.ts#solve@a70ddfba2bea
    pub(super) fn new(host: &'s FlowHost<'h, 'r, 'm>, ground: &'s Ground<'r, 'm>, kind: Kind) -> Self {
        let Ground { scopes, bindings, seeds } = ground;
        Solver {
            host,
            cx: host.cx,
            scopes,
            bindings,
            seeds,
            kind,
            budget: host.options.base_budget + scopes.count_facts() * host.options.budget_per_fact,
            cells: Cells::default(),
            fact_cells: vec![None; ValueCell::arena(host.cx.run.model()).len()],
            graph: Graph::default(),
            lasting: NumberMap::default(),
            members: NumberMap::default(),
            package_owners: NumberMap::default(),
            calls: Vec::new(),
            sites: NumberMap::default(),
            stated: Vec::new(),
            by_name: NumberMap::default(),
            callees: Vec::new(),
            callee_ids: NumberMap::default(),
            fits: NumberMap::default(),
            requirement_calls: Some(Vec::new()),
            overloaded_names: NumberMap::default(),
            targets: Vec::new(),
            target_ids: NumberMap::default(),
            invokes: NumberTable::default(),
            invoke_keys: NumberSet::default(),
            lambdas: Lambdas::default(),
            unresolved: NumberSet::default(),
            repeated: Vec::new(),
            emitted: Emitted::default(),
        }
    }

    /// Solves. `needs` takes who hands a function over; `walked` sees the solve once it is walked and before it makes links.
    // port: src/core/value-flow.ts#solve@a70ddfba2bea
    pub(super) fn solve(&mut self, needs: &mut Vec<HandedNeed>, walked: impl FnOnce(&Self)) -> Res<Solved> {
        let first_need = needs.len() as u32;
        let host = self.host;
        for link in host.read_links() {
            self.read_link(*link)?;
        }
        self.weigh_lambdas()?;
        for scope in self.scopes.ids() {
            self.add_facts(scope)?;
            self.add_bare_calls(scope)?;
        }
        self.bind_stated_calls()?;
        self.graph.enqueue_all();
        if !self.settle()? {
            return Ok(Solved { links: Vec::new(), again: !self.repeated.is_empty() });
        }
        let again = !self.kind.with_repeated && self.repeated.iter().any(|argument| self.may_hand_on(argument));
        walked(self);
        self.emit();
        self.state_needs(needs, first_need, again)?;

        // Last, once the links above stand: a parameter that overflows with what the callers of an interface hand it keeps those
        // that its own callers gave it.
        let met = self.requirement_calls.take().unwrap_or_default();
        for call in &met {
            self.hand_to_implementers(call)?;
        }
        if !met.is_empty() && !self.graph.is_settled() && self.settle()? {
            self.emit();
            self.state_needs(needs, first_need, again)?;
        }
        Ok(Solved { links: std::mem::take(&mut self.emitted.links), again })
    }

    /// Works the queue off. `false` where the budget is spent before.
    /// It is `settle` of `solve`.
    fn settle(&mut self) -> Res<bool> {
        while !self.graph.is_settled() {
            if self.graph.work() > self.budget {
                return Ok(false);
            }
            let Some(cell) = self.graph.take() else { break };
            self.graph.flow_on(cell);
            if !self.graph.is_filled(cell) {
                continue;
            }
            let mut at = 0;
            while let Some(site) = self.invokes.get(cell).and_then(|invokes| invokes.get(at)).map(|invoke| invoke.site) {
                at += 1;
                self.graph.begin_walk(cell);
                while let Some(target) = self.graph.walk_on() {
                    let HeldTarget { file, symbol, line, column, .. } = self.targets[target.index()];
                    let which = self.twin_at((file, symbol), line, column).map_or_else(|| self.callee_at((file, symbol), Some(&[line]), line), Which::One);
                    let callee = self.callee_of((file, symbol), which, None);
                    self.add_callee(site, callee, None)?;
                }
            }
        }
        Ok(true)
    }

    /// Whether a repeated call would hand something on: its edges begin at the place of an argument, at its elements or at its
    /// members, and one from a place that holds nothing adds nothing.
    fn may_hand_on(&self, argument: &ArgUse) -> bool {
        let holds = |cell| !self.graph.is_empty(cell);
        let key = self.cells.key(argument.cell);
        let elements = || self.cells.known(key.member(self.cx, self.cx.run.texts.keep("[]")));
        holds(argument.cell)
            || argument.elements && elements().is_some_and(holds)
            || self.members.get(&key).is_some_and(|members| members.iter().any(|(_, cell)| holds(*cell)))
    }

    /// The call at a place of a function.
    pub(super) fn site(&mut self, key: FlowSite) -> SiteId {
        let known = self.sites.entry(key).or_insert(SiteId(self.calls.len() as u32));
        if known.index() == self.calls.len() {
            let (caller, arguments, results) = (None, Vec::new(), Vec::new());
            self.calls.push(CallAt { key, caller, arguments, results, is_stated: false, linked: Vec::new(), callees: Vec::new(), is_unread: false });
        }
        *known
    }

    pub(super) fn site_of(&mut self, scope: ScopeId, line: u32, call: Text) -> SiteId {
        let of = self.scopes.get(scope);
        self.site(FlowSite { file: of.file, caller: of.caller, line, call })
    }
}
