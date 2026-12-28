//! The call of a member that a record of call results holds: `garages[].park()`.

use super::maps::{of_this_call, same_target, OBJECT_MAP};
use super::{record_call_parts, NameShape, RECORD_CALL, SETUP};
use crate::body::Step;
use crate::{name_set::NameSet, Cx, Link, Res, Site, Usage, Usages};
use js_regex::js_regex;
use link_api::{Picked, Text};
use model::{
    said, says, CallInfoIndexOrigin, CallInfoKind, Confidence, FileId, FunctionInfo, FunctionInfoLocalTypes, FunctionInfoLocalTypesIndexOrigin, Id, ImportInfo,
    Str, SymbolLinkRelation, SymbolLinkStrategy,
};
use std::cmp::Reverse;
use std::ops::ControlFlow;

/// Those that hold what a call or a name gave and state no type.
fn from_a_name(local: &FunctionInfoLocalTypes) -> bool {
    !says(local.r#type) && says(local.from)
}

fn usage(pick: &link_api::Site) -> Usage {
    Usage { file: pick.file, line: pick.line, through: Vec::new() }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The locals of the file that hold a member of a record.
    // port: src/core/symbol-linker.ts#recordHeldNames@1ff41bfffefe
    fn record_held_names(self, site: Site<'m>) -> &'r NameSet {
        self.caches.shape.record_held.of(self.run, site.file, || {
            let (model, file) = (self.run.model(), self.run.analysis(site.file));
            let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model));
            let locals = file.functions.of(model).iter().chain(methods).filter_map(|callable| callable.local_types);
            let held = |local: &&FunctionInfoLocalTypes| from_a_name(local) && local.from.is_some_and(|from| record_call_parts(self.run.text(from)).is_some());
            locals.flat_map(|locals| locals.of(model)).filter(held).map(|local| Text::from(local.name)).collect()
        })
    }

    /// The locals of that name of the innermost scope that has any: the caller, the functions around it from the inside out,
    /// then the code of the file itself. A parameter of that name of one around it ends the search with nothing.
    fn record_locals(self, site: Site<'m>, caller: Option<Id<FunctionInfo>>, name: Text) -> Vec<&'m FunctionInfoLocalTypes> {
        let model = self.run.model();
        // A caller that shows only the locals its line sees is a copy, which the scopes then hold beside the function itself.
        let mut is_whole = true;
        if let Some(caller) = caller {
            let own: Vec<_> = self.caller_locals(site, caller).filter(|local| local.name == name).collect();
            if !own.is_empty() {
                return own;
            }
            is_whole = self.line_within(site, site.symbol).is_none() || !self.has_block_locals(caller);
        }
        let beside_caller = |function: &&Id<FunctionInfo>| Some(**function) != caller || !is_whole;
        let is_setup = |function: &&Id<FunctionInfo>| self.run.text(function.of(model).name) == SETUP;
        let functions: Vec<_> = self.run.analysis(site.file).functions.ids().collect();
        let around = |function: &&Id<FunctionInfo>| {
            let of = function.of(model);
            caller.is_some_and(|caller| of.line <= caller.of(model).line && of.end_line >= caller.of(model).end_line)
        };
        let mut scopes: Vec<_> = functions.iter().filter(|function| !is_setup(function) && around(function)).filter(beside_caller).collect();
        scopes.sort_by_key(|function| Reverse(function.of(model).line));
        scopes.extend(functions.iter().find(is_setup).filter(beside_caller));
        for scope in scopes {
            let scope = scope.of(model);
            let own: Vec<_> = scope.local_types.into_iter().flat_map(|locals| locals.of(model)).filter(|local| local.name == name).collect();
            if !own.is_empty() {
                return own;
            }
            if scope.params.of(model).iter().any(|param| param.name == name) {
                return Vec::new();
            }
        }
        Vec::new()
    }

    /// `garages[kind].open()`: any entry of the record that the code holds can be meant, so each is asked for as the call on a
    /// local that the entry's own call filled. The first link is the answer, the others are links beside it. `Continue` where
    /// the call is not one on a record; `Break(None)` where no entry leads anywhere but by a guess.
    // port: src/core/symbol-linker.ts#recordCall@5151be3367cc
    pub(crate) fn record_call(self, site: Site<'m>, shape: NameShape) -> Res<Step<()>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        if site.of_record {
            return Ok(ControlFlow::Continue(()));
        }
        let head = if shape.parts > 1 { shape.head } else { Some(Text::EMPTY) };
        let in_name = shape.is & RECORD_CALL != 0;
        if !in_name && !head.is_some_and(|head| self.record_held_names(site).contains(head)) {
            return Ok(ControlFlow::Continue(()));
        }
        let caller = self.find_enclosing_callable(site, site.symbol);
        let is_param = |name: &str| caller.is_some_and(|caller| caller.of(model).params.of(model).iter().any(|param| run.text(param.name) == name));
        let mut name = texts.get(site.name).to_owned();
        let mut prop = site.call.index_origin(model).map(|origin| match origin {
            CallInfoIndexOrigin::Prop(prop) => Some(prop.of(model).name),
            _ => None,
        });
        if let (false, Some(head)) = (in_name, head) {
            let written = texts.get(head);
            if shape.parts == 1 || is_param(written) {
                return Ok(ControlFlow::Continue(()));
            }
            let held = self.record_locals(site, caller, head);
            let [local] = held[..] else { return Ok(ControlFlow::Continue(())) };
            let from = local.from.map_or("", |from| run.text(from));
            if !from_a_name(local) || record_call_parts(from).is_none() {
                return Ok(ControlFlow::Continue(()));
            }
            name = [from, &name[written.len()..]].concat();
            prop = prop.or_else(|| {
                local.index_origin(model).map(|origin| match origin {
                    FunctionInfoLocalTypesIndexOrigin::Prop(prop) => Some(prop.of(model).name),
                    _ => None,
                })
            });
        }
        // A line end in what the call says of the member is the only way that it is no record any more.
        let Some((holder, rest)) = record_call_parts(&name) else { return Ok(ControlFlow::Continue(())) };
        let Some(rest) = rest.filter(|_| !is_param(holder)) else { return Ok(ControlFlow::Continue(())) };
        let element = texts.keep(&[holder, "[]"].concat());
        let entries: Vec<_> = self.record_locals(site, caller, element).into_iter().filter(|local| from_a_name(local)).collect();
        if entries.is_empty() {
            return Ok(ControlFlow::Continue(()));
        }
        let picked = self.picked_entries(site.file, prop.flatten(), &entries)?;
        let asked_name = texts.keep(&[holder, "[].", rest].concat());
        let mut found: Vec<Link> = Vec::new();
        for (place, entry) in entries.into_iter().enumerate() {
            let picks = match &picked {
                None => &[],
                Some(picked) => match picked.iter().find(|(picked, _)| *picked == place) {
                    Some((_, picks)) => picks.as_slice(),
                    None => continue,
                },
            };
            let from = entry.from.map_or("", |from| run.text(from));
            // The callee of a chain of calls: `useClubStore()`, `league.useClubs(slug)`.
            let factory = js_regex!(r"^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(").exec(from, 0);
            let Some(factory) = factory.as_ref().and_then(|found| found.get(1)) else { continue };
            let written_head = factory.split('.').next().unwrap_or(factory);
            // No import binds what the run has no text of.
            let Some(head) = texts.find(written_head) else { continue };
            let imports = self.imports_at_line(site.file, Some(site.line));
            let binds = |import: &&ImportInfo| {
                let named = || imports.lists(run, import, head) || self.own_value(import.aliases(model), head).is_some();
                !import.is_type && import.executes(model).is_none() && named()
            };
            let Some(import) = imports.iter().find(binds) else { continue };
            let entry_call = Site {
                kind: CallInfoKind::CrossFile,
                target: Some(import.source.into()),
                confidence: Some(Confidence::Inferred),
                given_via: (factory == written_head).then_some(head),
                of_record: true,
                ..Site::unwritten(site.file, site.symbol, asked_name, site.line)
            };
            let Some(link) = self.resolve_call_to_definition(entry_call)?.filter(|link| !link.is_guess()) else { continue };
            if let Some(same) = found.iter_mut().find(|other| same_target(other, &link)) {
                // Two keys hold what one factory gives: what picks either of them uses it.
                same.via_usage = same.via_usage.map(|usages| self.with_picks(usages, picks));
                continue;
            }
            // A factory that stands in for a member it does not name stays one, as on a local.
            let of_factory = link.strategy == SymbolLinkStrategy::FactoryVia;
            let (strategy, relation) = if of_factory { (link.strategy, link.relation) } else { (OBJECT_MAP, SymbolLinkRelation::Dispatch) };
            let via_usage = if picks.is_empty() { link.via_usage } else { Some(self.caches.calls.keep_usages(picks.iter().map(usage).collect())) };
            found.push(Link { strategy, relation, via_usage, confidence: Some(Confidence::Inferred), ..of_this_call(link, site) });
        }
        Ok(ControlFlow::Break(self.first_of_several(found)))
    }

    /// The entries that the users of the component pick, where a property of it is what indexes the record and each entry has
    /// a key. `None` where any entry can be meant.
    fn picked_entries(self, file: FileId, prop: Option<Str>, entries: &[&'m FunctionInfoLocalTypes]) -> Res<Option<Picked>> {
        let (run, model) = (self.run, self.run.model());
        let Some(prop) = prop else { return Ok(None) };
        let keys: Vec<&str> = entries.iter().filter_map(|entry| said(entry.key(model))).map(|key| run.text(key)).collect();
        if keys.len() < entries.len() {
            return Ok(None);
        }
        let Some(choice) = run.ask(run.language_of(file)).record_choice()? else { return Ok(None) };
        Ok(choice(file, run.text(prop), &keys, &|source, importing| self.paths.resolve_target(source, importing), run)?)
    }

    /// The places, and behind them those of the picks that are none of them yet.
    fn with_picks(self, usages: Usages, picks: &[link_api::Site]) -> Usages {
        let calls = &self.caches.calls;
        let known = calls.usages_of(usages);
        let more: Vec<Usage> = picks.iter().map(usage).filter(|pick| !known.iter().any(|own| own.file == pick.file && own.line == pick.line)).collect();
        if more.is_empty() {
            return usages;
        }
        calls.keep_usages(known.iter().cloned().chain(more).collect())
    }
}
