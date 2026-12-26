//! The call of a member that a record of call results holds: `garages[].park()`.

use super::{record_call_parts, says, NameShape, RECORD_CALL};
use crate::{name_set::NameSet, Cx, Res, Site};
use js_regex::js_regex;
use link_api::Text;
use model::{FunctionInfo, FunctionInfoLocalTypes, Id};

/// `null` or `undefined` of `recordCall`: for the first there is no link, for the second the search goes on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Recorded {
    NoRecord,
    NoLink,
}

/// Those that hold what a call or a name gave and state no type.
fn from_a_name(local: &FunctionInfoLocalTypes) -> bool {
    !says(Some(local.r#type)) && says(local.from)
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The locals of the file that hold a member of a record.
    // port: src/core/symbol-linker.ts#recordHeldNames@1ff41bfffefe
    fn record_held_names(self, site: Site<'m>) -> &'r NameSet {
        self.caches.shape.record_held[site.file.index()].get_or_init(|| {
            let (model, file) = (self.run.model(), self.run.analysis(site.file));
            let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model));
            let locals = file.functions.of(model).iter().chain(methods).filter_map(|callable| callable.local_types);
            let held = |local: &&FunctionInfoLocalTypes| from_a_name(local) && local.from.is_some_and(|from| record_call_parts(self.run.text(from)).is_some());
            locals.flat_map(|locals| locals.of(model)).filter(held).map(|local| Text::from(local.name)).collect()
        })
    }

    /// The locals of that name of the innermost scope that has any: the caller, then the code of the file itself.
    /// The functions around the caller are not asked.
    fn record_locals(self, site: Site<'m>, caller: Option<Id<FunctionInfo>>, name: Text) -> Res<Vec<&'m FunctionInfoLocalTypes>> {
        let model = self.run.model();
        let named = |local: &&FunctionInfoLocalTypes| Text::from(local.name) == name;
        // A caller that shows only the locals its line sees is a copy, which the scopes then hold beside the function itself.
        let mut is_whole = true;
        if let Some(caller) = caller {
            let own: Vec<_> = self.caller_locals(site, caller).filter(named).collect();
            if !own.is_empty() {
                return Ok(own);
            }
            is_whole = site.line_in(site.symbol).is_none() || !self.has_block_locals(caller);
        }
        let mut setup = None;
        for function in self.run.analysis(site.file).functions.ids() {
            let of = function.of(model);
            if self.run.text(of.name) == "<setup>" {
                setup = setup.or(Some(function));
            } else if let Some(caller) = caller.filter(|caller| *caller != function || !is_whole) {
                never!(of.line <= caller.of(model).line && of.end_line >= caller.of(model).end_line, 12531);
            }
        }
        let Some(setup) = setup.filter(|setup| Some(*setup) != caller || !is_whole) else { return Ok(Vec::new()) };
        // A parameter of that name ends the search with nothing as well: there is no scope after this one.
        let locals = setup.of(model).local_types.into_iter().flat_map(|locals| locals.of(model));
        Ok(locals.filter(named).collect())
    }

    /// `RECORD_ENTRY_CALLS` is not kept: it holds the calls that this makes up, and it makes none.
    // port: src/core/symbol-linker.ts#recordCall@0ae9e8f77b39
    pub(crate) fn record_call(self, site: Site<'m>, shape: NameShape) -> Res<Recorded> {
        let (model, call) = (self.run.model(), site.call);
        let head = if shape.parts > 1 { shape.head } else { Some(Text::EMPTY) };
        let in_name = shape.is & RECORD_CALL != 0;
        if !in_name && !head.is_some_and(|head| self.record_held_names(site).contains(head)) {
            return Ok(Recorded::NoRecord);
        }
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        let is_param = |name: &str| caller.is_some_and(|caller| caller.of(model).params.of(model).iter().any(|param| self.run.text(param.name) == name));
        let mut name = self.run.texts.get(site.name).to_owned();
        let mut indexed = call.index_origin(model).is_some();
        if !in_name {
            never!(shape.parts == 1, 12540);
            let Some(head) = head else { outside!(12545) };
            let written = self.run.texts.get(head);
            never!(is_param(written), 12543);
            let held = self.record_locals(site, caller, head)?;
            let [local] = held[..] else { outside!(12545) };
            let from = local.from.map_or("", |from| self.run.text(from));
            never!(!from_a_name(local) || record_call_parts(from).is_none(), 12545);
            name = [from, &name[written.len()..]].concat();
            indexed |= local.index_origin(model).is_some();
        }
        // A line end in what the call says of the member is the only way that it is no record any more.
        let Some((holder, rest)) = record_call_parts(&name) else { outside!(12549) };
        if rest.is_none() || is_param(holder) {
            return Ok(Recorded::NoRecord);
        }
        // No local has a name that the run has no text of; the scopes are gone through all the same.
        let element = self.run.texts.keep(&[holder, "[]"].concat());
        let entries: Vec<_> = self.record_locals(site, caller, element)?.into_iter().filter(|local| from_a_name(local)).collect();
        if entries.is_empty() {
            return Ok(Recorded::NoRecord);
        }
        never!(indexed, 12555);
        for entry in entries {
            let from = entry.from.map_or("", |from| self.run.text(from));
            // `/^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(/`
            let factory = js_regex!(r"^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(").exec(from, 0);
            let Some(factory) = factory.as_ref().and_then(|found| found.get(1)) else { outside!(12570) };
            let Some(head) = self.run.texts.find(factory.split('.').next().unwrap_or(factory)) else { continue };
            let mut brings = false;
            for import in self.imports_at_line(site.file, Some(call.line))? {
                let named = || import.specifiers.of(model).iter().any(|specifier| Text::from(*specifier) == head);
                if !import.is_type && import.executes(model).is_none() && (named() || self.own_value(import.aliases(model), head).is_some()) {
                    brings = true;
                    break;
                }
            }
            never!(brings, 12572);
        }
        Ok(Recorded::NoLink)
    }
}
