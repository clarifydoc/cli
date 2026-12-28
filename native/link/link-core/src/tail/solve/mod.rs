//! Which functions reach the calls of a value (`solve` of `src/core/value-flow.ts`).

mod arrivals;
mod bindings;
#[cfg(test)]
mod by_hand;
mod callees;
mod cells;
mod facts;
mod graph;
mod handed;
mod keys;
mod links;
mod questions;
mod scopes;
mod solver;
#[cfg(test)]
mod tests;

pub use questions::FlowQuestions;

use super::{FlowHost, HandedNeed};
use crate::flow::has_value_flow_facts;
use crate::{Link, Res};
use link_api::{NumberMap, Text};
use model::{FileId, Num};
use solver::{Ground, Kind, Solved, Solver};

/// A link that the solver makes: from who calls a value to a function that the value can hold. It is `resolved_by_text`, and
/// no call is known for it.
pub type FlowLink = Link;

/// How many steps a solve may take before it gives up what it has not reached: that many, and so many more for each fact.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolveOptions {
    pub base_budget: u64,
    pub budget_per_fact: u64,
}

impl Default for SolveOptions {
    fn default() -> Self {
        SolveOptions { base_budget: 2_000_000, budget_per_fact: 200 }
    }
}

/// One link for each call of a value and each function that reaches it. The rows that they number with [`Link::handed`] come
/// behind those that `needs` has.
///
/// A later call of a name that the function called before has no row of its own. Its arguments are bound in a second solve, and
/// only where the first one met such a call: a place that outgrows its bounds with them loses all that it holds, so what the plain
/// solve found stays.
// port: src/core/value-flow.ts#solveValueFlow@793073a3e106
pub fn solve_value_flow(host: &FlowHost, needs: &mut Vec<HandedNeed>) -> Res<Vec<FlowLink>> {
    if !has_value_flow_facts(host.cx.run) {
        return Ok(Vec::new());
    }
    let ground = Ground::of(host.cx)?;
    let mut run = |kind: Kind| Solver::new(host, &ground, kind).solve(needs, |_| {});
    let Solved { mut links, again } = run(Kind::default())?;
    if !again {
        return Ok(links);
    }
    let mut seen: NumberMap<LinkKey, usize> = NumberMap::default();
    for (at, link) in links.iter().enumerate() {
        seen.insert(key_of(link), at);
    }
    // Who hands a function over is read where every call of a holder is bound: the second solve says it of its links.
    let mut told = vec![false; links.len()];
    let mut more = Vec::new();
    for link in run(Kind { with_repeated: true, say_handed: false })?.links {
        match seen.get(&key_of(&link)) {
            Some(at) => {
                links[*at].handed = link.handed;
                told[*at] = true;
            }
            None => more.push(link),
        }
    }
    // A link that only the plain solve made keeps what that one says, which it left out: the same solve again, asked for it.
    if told.contains(&false) {
        let plain = run(Kind { with_repeated: false, say_handed: true })?;
        for ((link, told), other) in links.iter_mut().zip(told).zip(plain.links) {
            if !told && other.handed.is_some() {
                link.handed = other.handed;
            }
        }
    }
    links.append(&mut more);
    Ok(links)
}

/// What the solves are merged by: the call of a link with its column, and the target with its own.
type LinkKey = ((FileId, Text, u32, Text, Option<Num>), (FileId, Text, u32, Option<Num>));

// port: src/core/value-flow.ts#linkKey@9d7376ce3349
fn key_of(link: &Link) -> LinkKey {
    (
        (link.source_file, link.source_symbol, link.source_line, link.call_name, link.source_column),
        (link.target_file, link.target_symbol, link.target_line, link.target_column),
    )
}
