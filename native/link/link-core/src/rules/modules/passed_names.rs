//! A name that is handed on without being called: `register(onSave)`, `onClick={saveClub}`, `return { latest: loadLatest }`.

use crate::calls::Dropped;
use crate::classes::Hit;
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{CallInfo, CallInfoKind, CallInfoPassed, Confidence, FileId, FunctionInfo, Model, SymbolLinkRelation, SymbolLinkStrategy};

/// How many results of a factory are followed that hand on what another one gave.
const MAX_DEPTH: u32 = 3;

impl<'m> Cx<'_, 'm> {
    /// The link of a name that is handed on. It passes the thing on, and only where the name is found without a guess and
    /// something can run by it: a function, a method, a class. An imported list or a module is a value and has no link.
    // port: src/core/symbol-linker.ts#passedNameLink@bf130472f38b
    pub(crate) fn passed_name_link(self, site: Site<'m>, depth: u32) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let as_call = site.without(Dropped::PASSED);
        let mut link = self.resolve_call_to_definition(as_call)?;
        // The result of an imported factory whose argument has methods (`const warmup = makeWarmup({ async run() {…} })`) is
        // still the result of the factory, as it is without them.
        if link.is_none() && site.kind == CallInfoKind::Internal && site.member.and_then(Text::said).is_none() {
            if let Some(bound) = self.local_factory_binding(site.file, site.symbol, site.name)? {
                link = self.via_factory_link(as_call, (bound.factory, bound.source), Cx::resolve_call_to_definition)?;
            }
        }
        let Some(link) = link.filter(|link| !link.is_guess()) else { return Ok(None) };
        let passes = |link| Link { relation: SymbolLinkRelation::Passes, ..link };
        let dotted = run.texts.get(site.name).contains('.');
        if link.strategy == SymbolLinkStrategy::FactoryVia {
            // `const save = useUpdate(); keep(save)`: the whole of what the factory made is handed on.
            let Some(member) = site.member else { return Ok(if dotted { None } else { Some(passes(link)) }) };
            // `const { latest } = useClubActions(); onClick={latest}`: the name stands for what the factory returns under it. Another
            // value that it returns, or a member read of one (`data.page`), is no function.
            if dotted || depth >= MAX_DEPTH {
                return Ok(None);
            }
            let factory = self.enclosing_callable(link.target_file, link.target_symbol)?;
            let returned = factory.and_then(|factory| returned_as(model, factory.of(model), member));
            let Some(returned) = returned else {
                let spread = self.spread_member(link.target_file, link.target_symbol, member, depth + 1)?;
                let link = |hit: Hit| self.call_link(site, (hit.file, hit.symbol, hit.line), Confidence::Inferred, SymbolLinkStrategy::FactoryVia);
                return Ok(spread.map(link).map(passes));
            };
            let inner = self.resolve_passed_name(Site::new(link.target_file, link.target_symbol, returned, false), depth + 1)?;
            return Ok(inner.map(|inner| Link {
                source_file: site.file,
                source_symbol: site.symbol,
                source_line: site.line,
                call_name: site.name,
                confidence: Some(Confidence::Inferred),
                strategy: SymbolLinkStrategy::FactoryVia,
                ..inner
            }));
        }
        let runs = matches!(link.relation, SymbolLinkRelation::Calls | SymbolLinkRelation::Instantiates | SymbolLinkRelation::Dispatch);
        if !runs || !self.is_callable_symbol(link.target_file, link.target_symbol) {
            return Ok(None);
        }
        let no_class = run.states(run.language_of(site.file), |facts| facts.passed_name_is_no_class);
        never!(no_class && self.lands_on_class(&link), 12197);
        Ok(Some(passes(link)))
    }

    /// The link of the call as one of the factory's: none unless it is found as that.
    // port: src/core/symbol-linker.ts#viaFactoryLink@91eb39f1bd2a
    pub(crate) fn via_factory_link(
        self,
        site: Site<'m>,
        (factory, source): (Text, Text),
        resolve: impl FnOnce(Self, Site<'m>) -> Res<Option<Link>>,
    ) -> Res<Option<Link>> {
        let link = resolve(self, Site { kind: CallInfoKind::CrossFile, target: Some(source), given_via: Some(factory), ..site })?;
        Ok(link.filter(|link| link.strategy == SymbolLinkStrategy::FactoryVia))
    }

    /// What the name hands on, and nothing for a name that only refers to a type.
    // port: src/core/symbol-linker.ts#resolvePassedName@c7472544ed32
    pub(crate) fn resolve_passed_name(self, site: Site<'m>, depth: u32) -> Res<Option<Link>> {
        Ok(self.passed_name_link(site, depth)?.filter(|link| link.relation != SymbolLinkRelation::Reference))
    }

    /// The function that a factory returns under the name by spreading what another one gave it (`const crud = useSquadCrud(); return
    /// { ...crud }`): what that one returns under it, a function of the name inside of it, or what it spreads in its turn.
    /// Nothing where two spreads bring the name.
    // port: src/core/symbol-linker.ts#spreadMember@8820817150c7
    pub(crate) fn spread_member(self, factory: FileId, factory_symbol: Text, member: Text, depth: u32) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let Some(function) = self.enclosing_callable(factory, factory_symbol)? else { return Ok(None) };
        let of = function.of(model);
        let spreads = of.returned_spreads(model).unwrap_or_default().of(model);
        if spreads.is_empty() || depth > MAX_DEPTH {
            return Ok(None);
        }
        let mut found: Option<Hit> = None;
        for spread in spreads {
            let mut locals = self.locals_in_sight(factory_symbol, function).filter(|local| local.name == *spread);
            let local = locals.next().filter(|local| locals.next().is_none() && run.text(local.r#type).is_empty());
            let Some(callee) = local.and_then(|local| local.from).and_then(|from| called_by_name(run.text(from))) else { continue };
            let Some(call) = of.calls.of(model).iter().find(|call| run.text(call.name) == callee && call.passed(model).is_none()) else { continue };
            let sub = self.resolve_call_to_definition(Site::new(factory, factory_symbol, call, false))?;
            let Some(sub) = sub.filter(|sub| !sub.is_guess()) else { continue };
            let Some(sub_function) = self.enclosing_callable(sub.target_file, sub.target_symbol)? else { continue };
            let sub_function = sub_function.of(model);
            let handed_on = match returned_as(model, sub_function, member) {
                Some(returned) => self.resolve_passed_name(Site::new(sub.target_file, sub.target_symbol, returned, false), depth + 1)?,
                None => None,
            };
            let hit = match handed_on {
                Some(link) => Some(Hit { file: link.target_file, symbol: link.target_symbol, line: link.target_line }),
                None => {
                    let inside = |nested: &&FunctionInfo| nested.line > sub_function.line && nested.end_line <= sub_function.end_line;
                    let mut nested = self.functions_named(sub.target_file, member).map(|nested| nested.of(model)).filter(inside);
                    match (nested.next(), nested.next()) {
                        (Some(nested), None) => Some(Hit { file: sub.target_file, symbol: member, line: nested.line }),
                        _ => self.spread_member(sub.target_file, sub.target_symbol, member, depth + 1)?,
                    }
                }
            };
            let Some(hit) = hit else { continue };
            if found.is_some_and(|found| (found.file, found.symbol) != (hit.file, hit.symbol)) {
                return Ok(None);
            }
            found = Some(hit);
        }
        Ok(found)
    }
}

/// The name that the function returns under that key.
pub(super) fn returned_as<'m>(model: &'m Model, function: &'m FunctionInfo, key: Text) -> Option<&'m CallInfo> {
    let of_key = |call: &&CallInfo| call.passed(model) == Some(CallInfoPassed::Return) && call.returned_as(model).map(Text::from) == Some(key);
    function.calls.of(model).iter().find(of_key)
}

/// The name in a call by a plain one and without arguments: `useClubs()`.
pub(super) fn called_by_name(written: &str) -> Option<&str> {
    let name = written.strip_suffix("()")?;
    let of_name = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$');
    (name.bytes().all(of_name) && name.bytes().next().is_some_and(|first| !first.is_ascii_digit())).then_some(name)
}
