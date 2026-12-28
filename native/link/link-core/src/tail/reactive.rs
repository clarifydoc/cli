//! What a cell of a framework runs when somebody writes it.

use super::Tail;
use crate::Res;

/// Adds the links from who writes a reactive cell to what watches it.
pub(super) fn reactive_trigger_links(tail: &mut Tail) -> Res<()> {
    unwritten!("reactiveTriggerLinks", 838; tail)
}
