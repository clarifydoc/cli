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

#[cfg(test)]
mod tests {
    use super::super::requirements::Requirements;
    use super::*;
    use crate::tail::{LinkSet, SolveOptions, Ties};
    use crate::tests::{call, fields, function, functions, list, with_run, Given};
    use crate::{CallRef, Link};
    use model::recording::Caller;

    #[test]
    fn a_held_call_has_one_name_in_all_languages() {
        let read =
            ["save", "club.save", "Club::save", "club->save", "club?.save", "club!!.save", "this.save", "self.club.save", "this.self.save", "selfish.save"];
        let wanted = ["save", "club.save", "Club.save", "club.save", "club.save", "club.save", "save", "club.save", "self.save", "selfish.save"];
        assert_eq!(read.map(held_call_name), wanted);
        assert_eq!(held_call_name("this->save"), "save");
    }

    /// The calls of `play` with their lines and columns, and a lambda that makes the calls at these places under the name `fn`.
    fn held<T>(fun: &str, rows: &[String], sites: &[&str], ask: impl FnOnce(Cx, Id<ValueFlowFactSeed>, &[Id<CallInfo>]) -> T) -> T {
        let seed = format!(r#"{{"kind":"seed","to":{{"name":"done"}},"fn":"{fun}","line":1,{}}}"#, list("calls", sites));
        let quiet = r#"{"kind":"seed","to":{"name":"done"},"fn":"rest","line":1}"#.to_owned();
        let play = function("play", [1, 9], &fields(&[&list("calls", rows), &list("valueFlow", &[seed, quiet])]));
        with_run(Given { files: &[("club.go", &functions(&[play])), ("cup.go", "")], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let play = cx.functions_named(cx.file_of("club.go"), cx.name("play")).next().unwrap().of(model);
            let ValueFlowFact::Seed(seed) = play.value_flow.unwrap().of(model)[0] else { panic!("a seed") };
            ask(cx, seed, &play.calls.ids().collect::<Vec<_>>())
        })
    }

    fn at(name: &str, line: u32, column: u32, more: &str) -> String {
        call(name, line, &fields(&[&format!(r#""column":{column}"#), more]))
    }

    #[test]
    fn the_row_of_a_held_call_stands_at_its_place_or_where_it_is_folded_into() {
        let rows = [
            at("cup.load", 2, 5, ""),
            at("cup::save", 2, 5, r#""passed":"argument""#),
            at("cup::save", 2, 5, ""),
            at("cup.save", 2, 5, ""),
            at("cup.save", 3, 7, ""),
            at("cup.save", 4, 7, r#""read":true"#),
            call("cup.save", 5, ""),
        ];
        let of = |site: &str| {
            held("cup->save", &rows, &[site], |cx, seed, rows| {
                let held = HeldCalls::of(cx, &mut Links::default());
                assert!(held.copies.is_empty());
                held.rows.get(&seed).unwrap().iter().map(|row| rows.iter().position(|of| of == row).unwrap()).collect::<Vec<_>>()
            })
        };
        assert_eq!(of(r#"{"line":2,"column":5}"#), [2], "no name that is handed on, and the first of the name");
        assert_eq!(of(r#"{"line":2,"column":6,"as":{"line":3,"column":7}}"#), [4]);
        assert_eq!(of(r#"{"line":3,"column":7,"as":{"line":2,"column":5}}"#), [4], "its own place comes first");
        assert_eq!(of(r#"{"line":4,"column":7}"#), [0; 0], "a read is no call");
        assert_eq!(of(r#"{"line":5,"column":0}"#), [0; 0]);
    }

    /// A target of a held call: its file, its line, and the three marks it carries.
    type Reached = (String, u32, bool, bool, bool);

    /// What `target` (its file and its line) becomes where the call has these links: each its file, its symbol, its line, whether
    /// the choice kept it, and whether it says that several fit.
    fn reached(target: (&str, u32), of: &[(&str, &str, u32, bool, bool)]) -> Option<Vec<Reached>> {
        held("save", &[at("save", 2, 5, "")], &[r#"{"line":2,"column":5}"#], |cx, seed, _| {
            let file = cx.file_of("club.go");
            let mut links = Links::default();
            for (to, symbol, line, _, fit) in of {
                let blank = Link { source_line: 2, source_symbol: cx.name("play"), call_name: cx.name("save"), chosen: true, ..Link::blank(file) };
                let link = Link {
                    target_file: cx.file_of(to),
                    target_symbol: cx.name(symbol),
                    target_line: *line,
                    overloads_fit: fit.then(|| Num::new(2)).flatten(),
                    ..blank
                };
                links.add_made(crate::Made { link, call: Some(CallRef { file, caller: Caller::Function(0), number: 0 }) });
            }
            let held_calls = HeldCalls::of(cx, &mut links);
            assert_eq!((links.order().len(), held_calls.copies.len()), (of.len(), of.len()));
            let mut kept = LinkSet::default();
            held_calls.copies.iter().zip(of).filter(|(_, of)| of.3).for_each(|(copy, _)| kept.insert(*copy));
            let mut overloaded = LinkSet::default();
            overloaded.insert(held_calls.copies[0]);
            let options = SolveOptions::default();
            let (ties, requirements, read) = (Ties::default(), Requirements::default(), links.order().to_vec());
            let host = FlowHost { cx, options, links: &links, read, held_calls, kept, overloaded, ties, requirements };
            let target = HeldTarget::at(cx.file_of(target.0), cx.name("save"), target.1, None);
            let told = |one: &HeldTarget| (cx.run.path(one.file).to_owned(), one.line, one.overload, one.chosen, one.tied);
            host.held_call_targets(seed, target).unwrap().map(|found| found.iter().map(told).collect())
        })
    }

    #[test]
    fn a_held_call_reaches_the_overload_that_the_choice_kept() {
        let (club, cup) = ("club.go", "cup.go");
        let is = |line, overload, chosen, tied| Some(vec![(cup.to_owned(), line, overload, chosen, tied)]);
        assert_eq!(reached((cup, 3), &[(cup, "save(int)", 5, true, false)]), is(5, true, true, false));
        assert_eq!(reached((cup, 3), &[(cup, "save", 5, false, false), (cup, "save", 7, true, false)]), is(7, false, true, false));
        assert_eq!(reached((cup, 3), &[(cup, "save", 5, false, false)]), Some(vec![]), "no overload takes them");
        assert_eq!(reached((cup, 3), &[(cup, "load", 5, true, false)]), None, "nobody knows the call");
        // Several are left: the call rests on one of them.
        let two = [(cup, "save", 5, true, false), (cup, "save", 7, true, false)];
        assert_eq!(reached((cup, 7), &two), is(7, false, false, true));
        assert_eq!(reached((cup, 9), &two), is(5, true, false, true));
        assert_eq!(reached((cup, 5), &[(cup, "save", 5, true, true)]), is(5, true, false, true));
        // Those of the file of the target hide those of another one, also where the choice refused them.
        assert_eq!(reached((cup, 5), &[(club, "save", 5, true, false), (cup, "save", 5, false, false)]), Some(vec![]));
        assert_eq!(reached((cup, 5), &[(club, "save", 5, true, false)]), Some(vec![(club.to_owned(), 5, true, true, false)]));
    }
}
