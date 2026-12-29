//! What the links and the facts put into the graph, before anything flows.

use super::callees::{CalleeId, Which};
use super::graph::TargetId;
use super::keys::{Cell, CellKey, FlowSite, SiteId};
use super::scopes::{Named, ScopeId};
use super::solver::{ArgUse, InvokeSite, NamedCall, Solver};
use crate::basics::names::without_parameters;
use crate::groups::add_once;
use crate::tables::written_twice;
use crate::tail::values::host::HeldTarget;
use crate::tail::LinkId;
use crate::Res;
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use model::{FileId, Id, Num, SymbolLinkRelation, ValueCell, ValueFlowFact, ValueFlowFactSeed};

/// How many functions a lambda may stand for. One whose body calls more of them stands for none.
const LAMBDA_TARGETS: usize = 4;

/// What tells one held function from another: its file, symbol, line and column, and whether it is one of a tie. Two functions of
/// a name in one file are two of them.
pub(super) type TargetKey = (FileId, Text, u32, Option<u32>, bool);

/// What was found of the lambdas that stand for the functions that their bodies call.
#[derive(Default)]
pub(super) struct Lambdas {
    /// What the seeds of the lambdas name.
    targets: NumberMap<Id<ValueFlowFactSeed>, Option<HeldTarget>>,
    /// The lambdas that stand for nothing, each by its function.
    dropped: NumberSet<(FileId, Text, Text)>,
    /// The seeds that leave their lambda: who the lambda hands them to runs them.
    handed_on: NumberSet<Id<ValueFlowFactSeed>>,
}

/// The facts of one lambda.
#[derive(Default)]
struct Group {
    targets: Vec<TargetKey>,
    /// Those that the body calls itself, which never leave.
    own: Vec<TargetKey>,
    copies: Vec<Named>,
    /// Those that are written in a lambda which the body hands on.
    within: Vec<(Id<ValueFlowFactSeed>, HeldTarget)>,
}

fn key_of(target: &HeldTarget) -> TargetKey {
    (target.file, target.symbol, target.line, target.column, target.tied)
}

impl<'m> Solver<'_, '_, '_, 'm> {
    /// Notes what the call of a link reaches.
    pub(super) fn read_link(&mut self, id: LinkId) -> Res<()> {
        let link = self.host.links().get(id);
        if !matches!(link.relation, SymbolLinkRelation::Calls | SymbolLinkRelation::Instantiates | SymbolLinkRelation::Dispatch) || link.navigational {
            return Ok(());
        }
        let target = (link.target_file, link.target_symbol);
        let which = match self.twin_at(target, link.target_line, link.target_column.map(Num::get)) {
            Some(scope) => Which::One(scope),
            None => {
                let chosen = [link.target_line];
                let lines = if link.overloads_fit.is_some() { self.host.tied_overloads(id) } else { link.overload.then_some(&chosen[..]) };
                self.callee_at(target, lines, link.target_line)
            }
        };
        let receiver = self.host.receiver_of(id)?;
        let callee = self.callee_of(target, which, receiver);
        let column = link.source_column.map(Num::get);
        for caller in self.scopes.twins.ids_at(self.cx, link.source_file, link.source_symbol, link.source_line, column, link.call_name) {
            let site = self.site(FlowSite { file: link.source_file, caller, line: link.source_line, call: link.call_name });
            add_once(&mut self.calls[site.index()].linked, callee);
            // A function has one row for each name that it calls, so a later call of the name has no link of its own.
            let named = self.by_name.entry((link.source_file, caller, link.call_name)).or_insert_with(|| NamedCall { site, callees: Vec::new() });
            add_once(&mut named.callees, callee);
        }
        Ok(())
    }

    /// The number of a held function. A later mention that is one of several overloads says so of the first one too, and one that
    /// no call settles on takes that away.
    ///
    /// It is `targetId` of `solve`.
    pub(super) fn target(&mut self, target: HeldTarget) -> TargetId {
        if let Some(known) = self.target_ids.get(&key_of(&target)).copied() {
            let held = &mut self.targets[known.index()];
            held.overload |= target.overload;
            held.chosen &= target.chosen;
            return known;
        }
        let is_pseudo = js_regex!(r"<[^<>]*@\d+>$").test(self.cx.run.texts.get(target.symbol));
        let id = self.graph.add_function(is_pseudo);
        self.target_ids.insert(key_of(&target), id);
        self.targets.push(target);
        id
    }

    /// The function with its column only where another one of its name shares its lines.
    fn placed(&self, target: HeldTarget) -> HeldTarget {
        let column = target.column.filter(|_| self.twin_at((target.file, target.symbol), target.line, target.column).is_some());
        HeldTarget { column, ..target }
    }

    /// The function that a name written in the scope means.
    ///
    /// It is `seedOf` of `solve`.
    fn seed_of(&self, scope: ScopeId, name: Text, line: u32) -> Res<Option<HeldTarget>> {
        self.seeds.get_or_try((scope, name, line), || {
            let model = self.cx.run.model();
            let of = self.scopes.get(scope);
            let states_columns =
                |function: &Id<model::FunctionInfo>| function.of(model).column(model).is_some() && function.of(model).end_column(model).is_some();
            let found = self.host.resolve_seed(of.file, of.symbol, name, line, of.function.filter(states_columns))?;
            Ok(found.map(|target| self.placed(target)))
        })
    }

    /// Weighs the lambdas: each stands for the functions that its body calls and the held values that it runs, and for none
    /// where they are too many. Over that, what is written in a lambda that the body hands to a function of the project is that
    /// function's to run: it leaves, and the rest is counted again.
    pub(super) fn weigh_lambdas(&mut self) -> Res<()> {
        let model = self.cx.run.model();
        let scopes = self.scopes;
        for scope in scopes.ids() {
            let of = scopes.get(scope);
            let mut groups: NumberTable<Text, Group> = NumberTable::default();
            for fact in &of.facts {
                match fact {
                    ValueFlowFact::Seed(id) => {
                        let seed = id.of(model);
                        let Some(lambda) = seed.lambda else { continue };
                        groups.get_or_set(lambda.into(), Group::default);
                        let target = self.seed_of(scope, seed.r#fn.into(), seed.line)?;
                        self.lambdas.targets.insert(*id, target);
                        let (Some(target), Some(group)) = (target, groups.get_mut(lambda.into())) else { continue };
                        add_once(&mut group.targets, key_of(&target));
                        if seed.within.is_some() {
                            group.within.push((*id, target));
                        } else {
                            add_once(&mut group.own, key_of(&target));
                        }
                    }
                    ValueFlowFact::Copy(id) => {
                        let copy = id.of(model);
                        let Some(lambda) = copy.lambda else { continue };
                        // A held value counts once, however many facts copy it.
                        add_once(&mut groups.get_or_set(lambda.into(), Group::default).copies, Named::of(model, copy.from));
                    }
                    _ => {}
                }
            }
            for (lambda, group) in groups.rows() {
                if group.targets.len() + group.copies.len() <= LAMBDA_TARGETS {
                    continue;
                }
                let (mut left, mut leaving) = (group.own.clone(), Vec::new());
                for (id, target) in &group.within {
                    let seed = id.of(model);
                    let mut is_handed_on = false;
                    for name in seed.within.unwrap_or_default().of(model) {
                        is_handed_on = is_handed_on || self.seed_of(scope, (*name).into(), seed.line)?.is_some();
                    }
                    if is_handed_on {
                        leaving.push(*id);
                    } else {
                        add_once(&mut left, key_of(target));
                    }
                }
                if !leaving.is_empty() && left.len() + group.copies.len() <= LAMBDA_TARGETS {
                    for id in leaving {
                        self.lambdas.handed_on.insert(id);
                    }
                } else {
                    self.lambdas.dropped.insert((of.file, of.symbol, *lambda));
                }
            }
        }
        Ok(())
    }

    pub(super) fn is_handed_on(&self, fact: &ValueFlowFact) -> bool {
        matches!(fact, ValueFlowFact::Seed(id) if self.lambdas.handed_on.contains(id))
    }

    /// Whether the fact belongs to a lambda that stands for nothing, or left the one it was in.
    ///
    /// It is `dropped` of `solve`.
    pub(super) fn is_dropped(&self, scope: ScopeId, fact: &ValueFlowFact) -> bool {
        let (of, model) = (self.scopes.get(scope), self.cx.run.model());
        let lambda = match fact {
            ValueFlowFact::Seed(id) => id.of(model).lambda,
            ValueFlowFact::Copy(id) => id.of(model).lambda,
            _ => None,
        };
        self.is_handed_on(fact) || lambda.is_some_and(|lambda| self.lambdas.dropped.contains(&(of.file, of.symbol, lambda.into())))
    }

    /// Where a call stands for its link, in a function that shares its line with another one of its name: its own column, else
    /// where the function begins if it begins on that line.
    ///
    /// It is `columnOf` of `solve`.
    fn column_of(&self, scope: ScopeId, line: u32, call: Text) -> Option<u32> {
        let (scopes, model) = (self.scopes, self.cx.run.model());
        let function = scopes.function(model, scope).filter(|_| scopes.twins.is_twin(scopes.get(scope).function))?;
        let made = function.calls.of(model).iter().find(|made| made.line == line && made.name == call);
        let starts = || if line == function.line { scopes.starts_at(model, scope) } else { None };
        Some(made.and_then(|made| made.column.map(Num::get)).or_else(starts).unwrap_or(0))
    }

    /// The place that a name of a fact means, kept by the number of the name.
    ///
    /// Such a name belongs to one scope: it was read with its fact and no other fact refers to it, a fact is in the list of one
    /// function, and the facts of a module go to one scope of its file. And [`Solver::cell_of`] says the same of it all through a
    /// solve: the scopes and what they bind stand before the solve begins, a place keeps its number, and what the question notes
    /// it notes once.
    pub(super) fn cell_of_fact(&mut self, scope: ScopeId, cell: Id<ValueCell>) -> Res<Option<Cell>> {
        if let Some(known) = self.fact_cells[cell.index()] {
            return Ok(known);
        }
        let found = self.cell_of(scope, Named::of(self.cx.run.model(), cell))?;
        self.fact_cells[cell.index()] = Some(found);
        Ok(found)
    }

    /// The place that a fact writes to, which outlives a run where the fact says so.
    fn stored(&mut self, scope: ScopeId, cell: Id<ValueCell>) -> Res<Option<Cell>> {
        let to = self.cell_of_fact(scope, cell)?;
        if let Some(to) = to {
            self.note_store(scope, Named::of(self.cx.run.model(), cell), to);
        }
        Ok(to)
    }

    pub(super) fn result_cell(&mut self, scope: ScopeId) -> Cell {
        let (file, owner) = self.scopes.get(scope).owner();
        self.cells.of(CellKey::Result { file, owner })
    }

    /// Puts the facts of a function into the graph.
    pub(super) fn add_facts(&mut self, scope: ScopeId) -> Res<()> {
        let (scopes, model) = (self.scopes, self.cx.run.model());
        for fact in &scopes.get(scope).facts {
            if self.is_dropped(scope, fact) {
                continue;
            }
            match fact {
                ValueFlowFact::Seed(id) => self.add_seed(scope, *id)?,
                ValueFlowFact::Copy(id) => {
                    let copy = id.of(model);
                    let from = self.cell_of_fact(scope, copy.from)?;
                    let to = self.stored(scope, copy.to)?;
                    if let (Some(from), Some(to)) = (from, to) {
                        self.graph.add_edge(from, to, None);
                    }
                }
                ValueFlowFact::Arg(id) => {
                    let argument = id.of(model);
                    let Some(cell) = self.cell_of_fact(scope, argument.from)? else { continue };
                    let site = self.stated_site(scope, argument.line, argument.call.into());
                    let used = ArgUse { index: argument.index.into(), cell, name: argument.name.map(Text::from), elements: argument.elements(model).is_some() };
                    let call = &mut self.calls[site.index()];
                    call.caller = Some(scope);
                    call.arguments.push(used);
                }
                ValueFlowFact::Result(id) => {
                    let result = id.of(model);
                    let Some(to) = self.stored(scope, result.to)? else { continue };
                    let site = self.stated_site(scope, result.line, result.call.into());
                    self.calls[site.index()].results.push(to);
                }
                ValueFlowFact::Return(id) => {
                    if let Some(from) = self.cell_of_fact(scope, id.of(model).from)? {
                        let to = self.result_cell(scope);
                        self.graph.add_edge(from, to, None);
                    }
                }
                ValueFlowFact::Invoke(id) => {
                    let invoke = id.of(model);
                    if invoke.unresolved.is_none() {
                        self.add_invoke(scope, Named::of(model, invoke.cell), (invoke.line, invoke.call.into()), invoke.nearer.is_some())?;
                    }
                }
            }
        }
        for field in &scopes.get(scope).fields {
            self.add_invoke(scope, Named::plain(field.receiver, Some(field.member)), (field.line, field.call), false)?;
        }
        Ok(())
    }

    fn add_seed(&mut self, scope: ScopeId, id: Id<ValueFlowFactSeed>) -> Res<()> {
        let seed = id.of(self.cx.run.model());
        let Some(to) = self.stored(scope, seed.to)? else { return Ok(()) };
        let target = match self.lambdas.targets.get(&id) {
            Some(known) => *known,
            None => self.seed_of(scope, seed.r#fn.into(), seed.line)?,
        };
        let Some(target) = target else {
            self.unresolved.insert(id);
            return Ok(());
        };
        // The overloads that the calls of the lambda reach themselves, where they are known.
        let called = if seed.calls.is_some() { self.host.held_call_targets(id, target)? } else { None };
        let held: Vec<HeldTarget> = called.map_or_else(|| vec![target], |called| called.iter().map(|target| self.placed(*target)).collect());
        for one in held {
            let target = self.target(one);
            self.graph.seed(to, target);
        }
        Ok(())
    }

    /// The call that a fact speaks of.
    fn stated_site(&mut self, scope: ScopeId, line: u32, call: Text) -> SiteId {
        let site = self.site_of(scope, line, call);
        if !std::mem::replace(&mut self.calls[site.index()].is_stated, true) {
            self.stated.push(site);
        }
        site
    }

    /// Notes a call that runs what the place holds, once for each place.
    ///
    /// It is `addInvoke` of `solve`.
    fn add_invoke(&mut self, scope: ScopeId, named: Named, (line, call): (u32, Text), nearer: bool) -> Res<()> {
        let Some(cell) = self.cell_of(scope, named)? else { return Ok(()) };
        let site = self.site_of(scope, line, call);
        if self.invoke_keys.insert((cell, site)) {
            let column = self.column_of(scope, line, call);
            self.invokes.get_or_set(cell, Vec::new).push(InvokeSite { scope, call, line, site, column, nearer });
        }
        Ok(())
    }

    /// Adds the calls that name a local or a parameter: each runs what that holds.
    pub(super) fn add_bare_calls(&mut self, scope: ScopeId) -> Res<()> {
        let (texts, model) = (&self.cx.run.texts, self.cx.run.model());
        let Some(function) = self.scopes.function(model, scope) else { return Ok(()) };
        for call in function.calls.of(model) {
            // The parameter of a callback written in place is a name of that callback alone.
            if call.bound_locally(model).is_none() || call.callback_param(model).is_some() || call.passed(model).is_some() || call.read.is_some() {
                continue;
            }
            let written = Text::from(call.name);
            let named = match texts.get(written).split_once('.') {
                None => Named::plain(written, None),
                Some((_, member)) if member.contains('.') => continue,
                Some((name, member)) => Named::plain(texts.keep(name), Some(texts.keep(member))),
            };
            self.add_invoke(scope, named, (call.line, written), false)?;
        }
        Ok(())
    }

    /// Whether the callee shares its name with another function of its file, so that a later call may choose another one.
    ///
    /// It is `overloaded` of `solve`.
    fn is_overloaded(&mut self, callee: CalleeId) -> bool {
        let (cx, run) = (self.cx, self.cx.run);
        let (file, symbol) = self.callee(callee).symbol;
        let base = |name: Text| run.texts.keep(without_parameters(run.texts.get(name)));
        let several = self.overloaded_names.entry(file).or_insert_with(|| written_twice(cx.symbols_of(file).map(|(symbol, ..)| base(symbol))));
        several.contains(base(symbol))
    }

    /// Binds the calls that facts speak of to what the links say that they reach.
    ///
    /// A later call of a name has no link of its own. It is bound to what the function's call of the name reaches where that is
    /// one function, and only in the solve that is asked to; its result is not read. With several the arguments would choose, and
    /// nobody asks them here.
    pub(super) fn bind_stated_calls(&mut self) -> Res<()> {
        for site in self.stated.clone() {
            let linked = self.calls[site.index()].linked.clone();
            if !linked.is_empty() {
                for callee in linked {
                    self.add_callee(site, callee, None)?;
                }
                continue;
            }
            let call = &self.calls[site.index()];
            if call.arguments.is_empty() {
                continue;
            }
            let (FlowSite { file, caller, call: name, .. }, scope) = (call.key, call.caller);
            let Some(NamedCall { site: named, callees }) = self.by_name.get(&(file, caller, name)) else { continue };
            let (named, only) = (*named, <[CalleeId; 1]>::try_from(callees.as_slice()).ok());
            let bindable = only.map(|[callee]| callee).filter(|callee| !self.is_overloaded(*callee));
            if bindable.is_none() || !self.kind.with_repeated {
                self.calls[named.index()].is_unread = true;
            }
            let Some(callee) = bindable else { continue };
            self.repeated.extend_from_slice(&self.calls[site.index()].arguments);
            if !self.kind.with_repeated {
                continue;
            }
            let first = &mut self.calls[named.index()].caller;
            *first = first.or(scope);
            self.add_callee(site, callee, Some(named))?;
        }
        Ok(())
    }
}
