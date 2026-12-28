//! Which functions reach the calls of a value (`solve` of `src/core/value-flow.ts`).

mod arrivals;
mod bindings;
mod graph;
mod handed;
mod keys;
mod questions;
mod scopes;

pub use questions::FlowQuestions;

use super::{FlowHost, HandedNeed};
use crate::{Link, Res};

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
pub fn solve_value_flow(host: &FlowHost, needs: &mut Vec<HandedNeed>) -> Res<Vec<FlowLink>> {
    unwritten!("solveValueFlow", 395; host, needs)
}
