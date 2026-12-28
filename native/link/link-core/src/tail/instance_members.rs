//! The calls of an interface's method that has one body, which is a member of an anonymous instance.

use super::Tail;
use crate::Res;

/// Aims those calls at that body, and then marks every link of [`Tail::overloaded`] as one whose line tells the overload.
pub(super) fn instance_members_linked(tail: &mut Tail) -> Res<()> {
    link_instance_members(tail)?;
    for link in tail.overloaded.iter() {
        tail.links.change(link).mark_overload();
    }
    Ok(())
}

/// Reads [`Tail::instances`]. The links it aims anew and the references it adds for them join [`Tail::overloaded`].
fn link_instance_members(tail: &mut Tail) -> Res<()> {
    unwritten!("linkInstanceMembers", 26307; tail)
}
