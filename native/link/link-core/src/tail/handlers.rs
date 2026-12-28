//! What the handlers of a template run, whose text no function holds: the links leave the `<component>` of the file.

use super::Tail;
use crate::Res;

/// Adds the links of handlers that name a method which the class of the component inherits.
pub(super) fn inherited_handler_links(tail: &mut Tail) -> Res<()> {
    unwritten!("inheritedHandlerLinks", 6783; tail)
}

/// Adds the links of handlers that call a member of a field of the component.
pub(super) fn field_handler_links(tail: &mut Tail) -> Res<()> {
    unwritten!("fieldHandlerLinks", 6832; tail)
}
