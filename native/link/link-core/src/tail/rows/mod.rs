//! The rows that are told: one for each caller, callee and name, with what two that fell together both said.

mod functions;
mod live;
mod merged;
mod receiver_type;

pub(super) use live::live;
pub(super) use merged::merged;

use super::Tail;
use crate::Res;

/// What the rows and the steps before them ask of the functions of the project more than once.
#[derive(Default)]
pub(crate) struct Cache {
    functions: functions::Cache,
}

/// Leaves one link for each caller, target and name, the one that is held for the surest, and closes the type parameters of the
/// targets that stay. It reads [`Tail::overloaded`]. It is the end of `linkFiles` itself, from `const seen` on.
pub(super) fn rows(tail: &mut Tail) -> Res<()> {
    unwritten!("dedupe", 957; tail)
}
