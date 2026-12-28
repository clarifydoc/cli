//! The calls that a lambda makes, where a value holds the lambda.

use super::host::{FlowHost, HeldTarget};
use crate::tail::LinkId;
use crate::Res;
use link_api::NumberMap;
use model::{CallInfo, Id, ValueFlowFactSeed};
use std::rc::Rc;

/// What the calls of the lambdas in the facts became (`heldCallLinks`). The host makes it before the overloads are chosen, and
/// adds the copies behind those that it chooses for.
#[derive(Default)]
pub(super) struct HeldCalls {
    /// The rows of the calls that a seed stands for.
    pub(super) rows: NumberMap<Id<ValueFlowFactSeed>, Vec<Id<CallInfo>>>,
    /// The copies of the links that each row has.
    pub(super) links: NumberMap<Id<CallInfo>, Vec<LinkId>>,
}

impl FlowHost<'_, '_, '_> {
    /// The overloads that the calls of a lambda reach under the name of the target. `None` where no call is known, and the target
    /// stands; empty where no overload takes them.
    pub(in crate::tail) fn held_call_targets(&self, seed: Id<ValueFlowFactSeed>, target: HeldTarget) -> Res<Option<Rc<[HeldTarget]>>> {
        unwritten!("heldCallLinks.targetsOf", 11583; self.held_calls, seed, target)
    }
}
