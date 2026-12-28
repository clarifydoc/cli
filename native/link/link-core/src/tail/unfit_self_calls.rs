//! A call that lands on the very function that makes it, with a number of arguments that the function does not take.

use super::Tail;
use crate::Res;

/// Moves those links to the one other body of the member that takes the call, and drops them where there is none.
pub(super) fn drop_unfit_self_calls(tail: &mut Tail) -> Res<()> {
    unwritten!("dropUnfitSelfCalls", 2448; tail)
}
