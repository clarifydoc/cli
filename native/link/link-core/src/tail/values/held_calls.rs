//! The calls that a lambda makes, where a value holds the lambda.

use super::host::{FlowHost, HeldTarget};
use crate::basics::names::without_parameters;
use crate::groups::keep_last;
use crate::tail::{LinkId, Links};
use crate::{Cx, Res};
use js_regex::js_regex;
use link_api::{NumberMap, NumberTable};
use model::{CallInfo, HeldCallSite, Id, Num, ValueFlowFact, ValueFlowFactSeed};
use std::rc::Rc;

/// What the calls of the lambdas in the facts became (`heldCallLinks`). The host makes it before the overloads are chosen, and
/// adds the copies behind those that it chooses for.
#[derive(Default)]
pub(super) struct HeldCalls {
    /// The rows of the calls that a seed stands for.
    pub(super) rows: NumberMap<Id<ValueFlowFactSeed>, Vec<Id<CallInfo>>>,
    /// The copies of the links that each row has.
    pub(super) links: NumberTable<Id<CallInfo>, Vec<LinkId>>,
    /// All of them, in the order of the list. Each knows its call.
    pub(super) copies: Vec<LinkId>,
}

/// The rows of a function by the place at which each begins.
type Placed = NumberMap<(u32, u32), Vec<Id<CallInfo>>>;

impl HeldCalls {
    /// The links of the calls that the lambdas in the facts make, copied so that the overload of each can be chosen.
    // port: src/core/symbol-linker.ts#heldCallLinks@66a39d406c8d
    pub(super) fn of(cx: Cx, links: &mut Links) -> Self {
        let model = cx.run.model();
        let mut held = HeldCalls::default();
        for function in cx.run.files().iter().flat_map(|file| cx.functions_of(file.file_path)) {
            let function = function.of(model);
            let facts = function.value_flow.unwrap_or_default().of(model);
            let seeds: Vec<(Id<ValueFlowFactSeed>, &[HeldCallSite])> = facts
                .iter()
                .filter_map(|fact| match fact {
                    ValueFlowFact::Seed(seed) => Some((*seed, seed.of(model).calls?.of(model))),
                    _ => None,
                })
                .collect();
            if seeds.is_empty() {
                continue;
            }
            let mut placed = Placed::default();
            for row in function.calls.ids() {
                let call = row.of(model);
                if let Some(column) = call.column.filter(|_| call.passed(model).is_none() && call.read.is_none()) {
                    placed.entry((call.line, column.get())).or_default().push(row);
                }
            }
            for (seed, sites) in seeds {
                let name = held_call_name(cx.run.text(seed.of(model).r#fn));
                let rows: Vec<Id<CallInfo>> = sites.iter().filter_map(|site| row_of_held_call(cx, &placed, &name, site)).collect();
                rows.iter().for_each(|row| {
                    held.links.set(*row, Vec::new());
                });
                held.rows.insert(seed, rows);
            }
        }
        if !held.links.is_empty() {
            for link in links.order().to_vec() {
                let Some(own) = links.call_made_for(cx, link).and_then(|row| held.links.get_mut(row)) else { continue };
                let made = links.made(link);
                let copy = links.keep(made.link, made.call);
                own.push(copy);
                held.copies.push(copy);
            }
        }
        held
    }
}

/// The name of a call as the seed of a lambda writes it: without the receiver's own `this` or `self`, and with one separator
/// for those of all languages.
// port: src/core/symbol-linker.ts#heldCallName@1375355ffd1a
fn held_call_name(name: &str) -> String {
    let dotted = js_regex!(r"::|->|\?\.|!!\.", "g").replace(name, ".");
    dotted.strip_prefix("this.").or_else(|| dotted.strip_prefix("self.")).unwrap_or(&dotted).to_owned()
}

/// The row that stands for a lambda's call of the name at the site: its own, else the one that it is folded into.
// port: src/core/symbol-linker.ts#rowOfHeldCall@4ebe767f0771
fn row_of_held_call(cx: Cx, placed: &Placed, name: &str, site: &HeldCallSite) -> Option<Id<CallInfo>> {
    let model = cx.run.model();
    let at = |line, column| placed.get(&(line, column))?.iter().copied().find(|row| held_call_name(cx.run.text(row.of(model).name)) == name);
    at(site.line, site.column).or_else(|| site.r#as.map(|folded| folded.of(model)).and_then(|folded| at(folded.line, folded.column)))
}

impl FlowHost<'_, '_, '_> {
    /// The overloads that the calls of a lambda reach under the name of the target. `None` where no call is known, and the target
    /// stands; empty where no overload takes them.
    ///
    /// It is `targetsOf` of `heldCallLinks`.
    pub(in crate::tail) fn held_call_targets(&self, seed: Id<ValueFlowFactSeed>, target: HeldTarget) -> Res<Option<Rc<[HeldTarget]>>> {
        let texts = &self.cx.run.texts;
        let mut found: Vec<HeldTarget> = Vec::new();
        let mut known = false;
        let place = |target: &HeldTarget| (target.file, target.line, target.column, target.tied);
        for row in self.held_calls.rows.get(&seed).map_or(&[][..], Vec::as_slice) {
            let named = |link: &LinkId| without_parameters(texts.get(self.links.get(*link).target_symbol)) == texts.get(target.symbol);
            let mut own: Vec<LinkId> = self.held_calls.links.get(*row).into_iter().flatten().copied().filter(named).collect();
            let in_file = |link: &LinkId| self.links.get(*link).target_file == target.file;
            if own.iter().any(in_file) {
                own.retain(in_file);
            }
            if own.is_empty() {
                continue;
            }
            known = true;
            // A call that is left with several overloads rests on one of them.
            own.retain(|link| self.kept.contains(*link));
            let at = |link: LinkId| (self.links.get(link).target_file, self.links.get(link).target_line);
            let exact = own.iter().copied().find(|link| at(*link) == (target.file, target.line));
            let Some(reached) = exact.or_else(|| own.first().copied()) else { continue };
            let link = self.links.get(reached);
            let tied = link.overloads_fit.is_some() || own.iter().any(|other| at(*other) != at(reached));
            let one = HeldTarget {
                overload: self.overloaded.contains(reached),
                chosen: link.chosen && !tied,
                tied,
                ..HeldTarget::at(link.target_file, target.symbol, link.target_line, link.target_column.map(Num::get))
            };
            keep_last(&mut found, one, place);
        }
        Ok(known.then(|| found.into()))
    }
}
