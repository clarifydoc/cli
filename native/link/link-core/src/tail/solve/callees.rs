//! What a call reaches, and the edges that it makes: from its arguments to the parameters, and from what the callee gives back to
//! where the call is written.

use super::bindings::BLOCK_ARG;
use super::graph::StepCall;
use super::keys::{Cell, CellKey, SiteId};
use super::scopes::{Owner, Scope, ScopeId};
use super::solver::{ArgUse, Solver};
use crate::basics::overloads::label_of;
use crate::calls::FitDef;
use crate::classes::Hit;
use crate::tables::TypeRef;
use crate::tail::values::requirements::ReceiverId;
use crate::{Fit, Res};
use link_api::{NumberMap, Text};
use model::{says, ClassInfo, ClassInfoKind, Id, Num};
use std::rc::Rc;

/// How many methods may answer a requirement for what is handed to it to reach them.
const MAX_IMPLEMENTERS: usize = 8;

/// The names of a constructor beside that of its class.
const CONSTRUCTOR_NAMES: [&str; 5] = ["constructor", "__init__", "__construct", "init", "new"];

/// The overloads of a symbol as the choice between them reads them, each group made once.
pub(super) type Fits<'m> = NumberMap<Owner, Rc<[FitDef<'m>]>>;

/// The functions of a symbol that a call may reach. Two that say the same are one, so a call reaches each once.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct Callee {
    pub(super) symbol: Owner,
    pub(super) which: Which,
    /// What the call of a requirement says of the value that it runs on.
    pub(super) receiver: Option<ReceiverId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum Which {
    /// Every one, or the one that there is.
    All,
    /// The overloads that begin on these lines: the one that the linker left, or those of a tie.
    Lines(Rc<[u32]>),
    /// This function, where twins share a line.
    One(ScopeId),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct CalleeId(u32);

/// A call whose arguments the parameters of a requirement take.
#[derive(Clone, Copy, Debug)]
pub(super) struct RequirementCall {
    /// The call that the edges are made for.
    site: SiteId,
    /// The one whose arguments they are, which is a later call of the name for a repeated one.
    arguments: SiteId,
    /// The function that writes that call.
    caller: ScopeId,
    requirement: ScopeId,
    /// The requirement by its own line, as the fan-outs name it.
    method: Hit,
    offset: usize,
    receiver: Option<ReceiverId>,
}

impl<'m> Solver<'_, '_, '_, 'm> {
    pub(super) fn callee(&self, callee: CalleeId) -> &Callee {
        &self.callees[callee.0 as usize]
    }

    /// It is `calleeOf` of `solve`, and `onReceiver`.
    pub(super) fn callee_of(&mut self, symbol: Owner, which: Which, receiver: Option<ReceiverId>) -> CalleeId {
        let callee = Callee { symbol, which, receiver };
        if let Some(known) = self.callee_ids.get(&callee) {
            return *known;
        }
        let id = CalleeId(self.callees.len() as u32);
        self.callees.push(callee.clone());
        self.callee_ids.insert(callee, id);
        id
    }

    /// Which overloads of the symbol begin on one of the lines: those that the linker left for a call, or the definition that a
    /// value is. Where none does it is every one, which binds as each of them.
    ///
    /// Without lines a target `at` a member of one of two classes of the name is the members of that class only.
    ///
    /// It is `calleeAt` of `solve`.
    pub(super) fn callee_at(&self, symbol: Owner, lines: Option<&[u32]>, at: u32) -> Which {
        let (cx, scopes) = (self.cx, self.scopes);
        let Some(group) = scopes.overloads(symbol) else { return Which::All };
        let line = |scope: ScopeId| scopes.function(cx.run.model(), scope).map(|function| function.line);
        let own: Vec<u32> = match lines {
            Some(lines) => group.iter().filter_map(|scope| line(*scope)).filter(|line| lines.contains(line)).collect(),
            None => {
                let is_class_twin = |scope: ScopeId| {
                    let class = scopes.get(scope).class.map(|class| cx.run.class_name(class.of(cx.run.model())));
                    class.is_some() && scopes.class_name(cx, scope) != class
                };
                let Some(twin) = group.iter().find(|scope| line(**scope) == Some(at) && is_class_twin(**scope)) else { return Which::All };
                let class = scopes.get(*twin).class;
                group.iter().filter(|scope| scopes.get(**scope).class == class).filter_map(|scope| line(*scope)).collect()
            }
        };
        if own.is_empty() {
            Which::All
        } else {
            Which::Lines(own.into())
        }
    }

    /// The one of the twins that begins at the place, never one of several overloads.
    ///
    /// It is `twinAt` of `solve`.
    pub(super) fn twin_at(&self, symbol: Owner, line: u32, column: Option<u32>) -> Option<ScopeId> {
        let (scopes, model) = (self.scopes, self.cx.run.model());
        let column = column?;
        let begins = |scope: &&ScopeId| {
            let function = scopes.function(model, **scope);
            function.is_some_and(|function| function.line == line && function.column(model).map(Num::get) == Some(column))
        };
        let scope = scopes.overloads(symbol)?.iter().find(begins)?;
        scopes.twins.is_twin(scopes.get(*scope).function).then_some(*scope)
    }

    /// The functions that a symbol means, a class for its constructor, each with how many of its parameters stand before those
    /// that a call fills.
    ///
    /// It is `calleeScope` of `solve`.
    pub(super) fn callee_scopes(&self, symbol: Owner, which: &Which) -> Vec<(ScopeId, usize)> {
        let (run, model, scopes) = (self.cx.run, self.cx.run.model(), self.scopes);
        let with_offset = |scope: ScopeId| (scope, usize::from(self.takes_receiver(scope)));
        if let Which::One(one) = which {
            return vec![with_offset(*one)];
        }
        if let Some(group) = scopes.overloads(symbol) {
            let begins = |scope: &ScopeId| match which {
                Which::Lines(lines) => scopes.function(model, *scope).is_some_and(|function| lines.contains(&function.line)),
                Which::All | Which::One(_) => true,
            };
            let chosen: Vec<_> = group.iter().copied().filter(begins).map(with_offset).collect();
            return if chosen.is_empty() { group.iter().copied().map(with_offset).collect() } else { chosen };
        }
        let of_class = || {
            let class = self.class_named(symbol)?.of(model);
            let name = run.class_name(class);
            let is_constructor = |method: Text| CONSTRUCTOR_NAMES.contains(&run.texts.get(method)) || method == name;
            let constructor = class.methods.of(model).iter().find(|method| is_constructor(method.name.into()))?;
            scopes.by_symbol((symbol.0, run.texts.member(name, constructor.name)))
        };
        let scope = scopes.by_symbol(symbol).or_else(of_class);
        scope.filter(|scope| scopes.get(*scope).function.is_some()).map(with_offset).into_iter().collect()
    }

    /// Whether the first parameter of a method is the object that it runs on.
    fn takes_receiver(&self, scope: ScopeId) -> bool {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let first = self.scopes.function(model, scope).and_then(|function| function.params.of(model).first());
        let is_receiver = |name: &str| matches!(name, "this" | "self" | "cls");
        self.scopes.get(scope).class.is_some() && first.is_some_and(|first| is_receiver(run.text(first.name)) || first.is_receiver(model) == Some(true))
    }

    fn class_named(&self, (file, name): Owner) -> Option<Id<ClassInfo>> {
        self.cx.class_parts_named(file).of(name).next()
    }

    /// The place among the parameters of the function that the argument fills, `None` where none has its name.
    ///
    /// It is `placeOf` of `solve`.
    fn place_of_argument(&self, scope: ScopeId, offset: usize, argument: &ArgUse) -> Option<i64> {
        let model = self.cx.run.model();
        let Some(name) = argument.name else { return Some(argument.index + offset as i64) };
        let params = self.scopes.function(model, scope)?.params.of(model);
        params.iter().position(|param| label_of(param) == name).map(|place| place as i64)
    }

    /// Hands an argument to the parameter at the place.
    ///
    /// It is `bindFormal` of `solve`.
    fn bind_parameter(&mut self, argument: ArgUse, scope: ScopeId, place: Option<i64>, call: StepCall) -> Res<()> {
        let (cx, model) = (self.cx, self.cx.run.model());
        let texts = &cx.run.texts;
        let (file, owner) = call.callee;
        let params = self.scopes.function(model, scope).map_or(&[][..], |function| function.params.of(model));
        let Some(param) = place.and_then(|place| usize::try_from(place).ok()).and_then(|place| params.get(place)) else {
            // The block of a callee that names none is what its `yield` runs.
            if let Some(block) = argument.name.filter(|name| texts.get(*name) == BLOCK_ARG) {
                let to = self.cells.of(CellKey::Local { file, owner, name: block });
                self.graph.add_edge(argument.cell, to, Some(call));
            }
            return Ok(());
        };
        if param.variadic(model) == Some(true) {
            return Ok(());
        }
        let formal = CellKey::Local { file, owner, name: param.name.into() };
        let to = self.cells.of(formal);
        self.graph.add_edge(argument.cell, to, Some(call));
        let handed = self.cells.key(argument.cell);
        // The elements of a list that the caller has are those of the parameter.
        if argument.elements && matches!(handed, CellKey::Local { .. }) {
            let elements = texts.keep("[]");
            let from = self.cells.of(handed.member(cx, elements));
            let to = self.cells.of(formal.member(cx, elements));
            self.graph.add_edge(from, to, Some(call));
        }
        // The members of an object that goes to a parameter of a type are those of the type, for everybody who reads it.
        if !self.members.contains_key(&handed) {
            return Ok(());
        }
        let Some(written) = param.r#type.filter(|written| says(*written)) else { return Ok(()) };
        let Some(class) = self.host.class_of_type(self.scopes.get(scope).file, written.into())? else { return Ok(()) };
        let mut at = 0;
        while let Some((member, cell)) = self.members.get(&handed).and_then(|members| members.get(at)).copied() {
            at += 1;
            let to = self.member_cell(class, member)?;
            self.graph.add_edge(cell, to, None);
        }
        Ok(())
    }

    /// Whether two functions are members of one class, which may be written in several places.
    ///
    /// It is `ofOneClass` of `solve`.
    fn are_of_one_class(&self, a: &Scope, b: &Scope) -> Res<bool> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let (Some(class), Some(other)) = (a.class, b.class) else { return Ok(false) };
        let name = |class: Id<ClassInfo>| run.class_name(class.of(model));
        Ok(a.file == b.file && name(class) == name(other) || self.host.class_parts(a.file, class)?.contains(&other))
    }

    /// Hands what a call gives to the parameters of a requirement to those of each method that answers it. An argument goes by its
    /// place in the requirement; one with a name by the method's own parameter of the name, where the language binds it when it runs.
    ///
    /// A method of the class that the call is written in gets nothing: a value of the interface that it holds is another one
    /// (`inner.wash(car, () => { note(); done(); })` in a class that wraps it), and the function would run itself.
    ///
    /// It is `handToImplementers` of `solve`.
    pub(super) fn hand_to_implementers(&mut self, made: &RequirementCall) -> Res<()> {
        let RequirementCall { site, arguments, caller, requirement, method, offset, receiver } = *made;
        let scopes = self.scopes;
        let bodies = self.host.implementers_of(method, receiver)?;
        if bodies.len() > MAX_IMPLEMENTERS {
            return Ok(());
        }
        let caller = scopes.get(caller);
        let by_place = self.host.named_by_declared_type(caller.file);
        for body in bodies.iter() {
            for (scope, skipped) in self.callee_scopes((body.file, body.symbol), &Which::Lines([body.line].into())) {
                if self.are_of_one_class(caller, scopes.get(scope))? {
                    continue;
                }
                let call = StepCall { callee: scopes.get(scope).owner(), site, result: false };
                for at in 0..self.calls[arguments.index()].arguments.len() {
                    let argument = self.calls[arguments.index()].arguments[at];
                    let in_requirement = if argument.name.is_none() || by_place {
                        self.place_of_argument(requirement, offset, &argument).filter(|place| *place >= 0)
                    } else {
                        None
                    };
                    let place = match in_requirement {
                        Some(place) => Some(place - offset as i64 + skipped as i64),
                        None => self.place_of_argument(scope, skipped, &argument),
                    };
                    self.bind_parameter(argument, scope, place, call)?;
                }
            }
        }
        Ok(())
    }

    /// The function by its own line, as the fan-outs name it.
    fn method_of(&self, scope: ScopeId) -> Option<Hit> {
        let of = self.scopes.get(scope);
        Some(Hit { file: of.file, symbol: of.symbol, line: self.scopes.function(self.cx.run.model(), scope)?.line })
    }

    /// Binds a call to what it reaches, once for each callee. `result_site`: the call is a later one of the name, whose arguments
    /// alone are bound; its result is read at that earlier call.
    ///
    /// It is `addCallee` of `solve`.
    pub(super) fn add_callee(&mut self, site: SiteId, callee: CalleeId, result_site: Option<SiteId>) -> Res<()> {
        let call = &mut self.calls[site.index()];
        if call.callees.contains(&callee) {
            return Ok(());
        }
        call.callees.push(callee);
        let has_results = result_site.is_none() && !call.results.is_empty();
        if call.arguments.is_empty() && !has_results {
            return Ok(());
        }
        let Callee { symbol, which, receiver } = self.callee(callee).clone();
        let which = match which {
            Which::Lines(chosen) => {
                let group = self.scopes.overloads(symbol).expect("lines are chosen of a symbol with overloads only");
                let fitting = self.fitting(site, symbol, group, &chosen)?;
                if fitting.len() == group.len() {
                    // The call reaches the group as a whole: the callee that a call without a chosen overload has.
                    let whole = self.callee_of(symbol, Which::All, receiver);
                    return self.add_callee(site, whole, result_site);
                }
                if fitting.is_empty() {
                    Which::All
                } else {
                    Which::Lines(fitting.into())
                }
            }
            which => which,
        };
        let targets = self.callee_scopes(symbol, &which);
        if targets.is_empty() {
            return self.fill_properties(site, symbol);
        }
        for (scope, offset) in targets {
            let call = StepCall { callee: self.scopes.get(scope).owner(), site: result_site.unwrap_or(site), result: false };
            let arguments = self.calls[site.index()].arguments.len();
            for at in 0..arguments {
                let argument = self.calls[site.index()].arguments[at];
                let place = self.place_of_argument(scope, offset, &argument);
                self.bind_parameter(argument, scope, place, call)?;
            }
            // Every fact of an argument states the caller.
            let handed = self.method_of(scope).zip(self.calls[site.index()].caller).filter(|_| arguments > 0);
            if let Some((method, caller)) = handed {
                if !self.host.implementers_of(method, None)?.is_empty() {
                    let made = RequirementCall { site: call.site, arguments: site, caller, requirement: scope, method, offset, receiver };
                    match &mut self.requirement_calls {
                        Some(met) => met.push(made),
                        None => self.hand_to_implementers(&made)?,
                    }
                }
            }
            if has_results {
                let (file, owner) = call.callee;
                for at in 0..self.calls[site.index()].results.len() {
                    let from = self.cells.of(CellKey::Result { file, owner });
                    let to = self.calls[site.index()].results[at];
                    self.graph.add_edge(from, to, Some(StepCall { result: true, ..call }));
                }
            }
        }
        Ok(())
    }

    /// The lines of the overloads that the call may reach: those of the chosen ones that take the names of its arguments, and what
    /// cannot be told from them. Never a member of another class of the name: `new Match<Cup>(…)` binds no constructor of `Match`.
    fn fitting(&mut self, site: SiteId, symbol: Owner, group: &[ScopeId], chosen: &[u32]) -> Res<Vec<u32>> {
        let (cx, scopes, model) = (self.cx, self.scopes, self.cx.run.model());
        let of_group = || group.iter().filter_map(|scope| scopes.function(model, *scope)).map(|function| cx.fit_def(function)).collect();
        let defs = self.fits.entry(symbol).or_insert_with(of_group).clone();
        let picks: Vec<usize> = (0..group.len()).filter(|place| chosen.contains(&defs[*place].line)).collect();
        let class_name = |place: usize| scopes.class_name(cx, group[place]);
        let is_block = |name: Text| cx.run.texts.get(name) == BLOCK_ARG;
        let labels = self.calls[site.index()].arguments.iter().filter_map(|argument| argument.name).filter(|name| !is_block(*name)).collect();
        let fit = Fit { labels: Some(labels), ..Fit::default() };
        let taking = cx.overloads_fitting(&defs, &fit, &[]);
        let alike = cx.overloads_fitting(&defs, &fit, &picks);
        let mut lines = Vec::new();
        for place in taking.iter().copied().filter(|place| picks.iter().any(|pick| class_name(*pick) == class_name(*place))) {
            let mut reaches = alike.contains(&place);
            for pick in picks.iter().filter(|pick| taking.contains(pick)) {
                reaches = reaches || self.may_run_default(group[*pick], group[place])?;
            }
            if reaches {
                lines.push(defs[place].line);
            }
        }
        Ok(lines)
    }

    /// Whether a call of a method of an interface may run the other one: a default that is written in another part of its type,
    /// and never another method of the interface.
    ///
    /// It is `fitDef` of `solve`.
    fn may_run_default(&self, requirement: ScopeId, other: ScopeId) -> Res<bool> {
        let (scopes, model) = (self.scopes, self.cx.run.model());
        let of = scopes.get(requirement);
        let is_interface = of.class.is_some_and(|class| class.of(model).kind == Some(ClassInfoKind::Interface));
        let functions = scopes.function(model, requirement).zip(scopes.function(model, other));
        match functions.filter(|_| is_interface && scopes.get(other).class != of.class) {
            Some((asked, body)) => self.host.may_be_default(of.file, asked, body),
            None => Ok(false),
        }
    }

    /// Fills the properties of a class without an initializer of its own (a struct of Swift) by the names of the arguments.
    fn fill_properties(&mut self, site: SiteId, (file, name): Owner) -> Res<()> {
        let model = self.cx.run.model();
        let Some(class) = self.class_named((file, name)).map(|class| class.of(model)).filter(|class| class.extension.is_none()) else { return Ok(()) };
        for at in 0..self.calls[site.index()].arguments.len() {
            let ArgUse { cell, name: label, .. } = self.calls[site.index()].arguments[at];
            let Some(label) = label else { continue };
            if class.properties.of(model).iter().any(|property| property.name == label && !property.is_static) {
                let to: Cell = self.field_cell(TypeRef { file, name }, label)?;
                self.graph.add_edge(cell, to, None);
            }
        }
        Ok(())
    }
}
