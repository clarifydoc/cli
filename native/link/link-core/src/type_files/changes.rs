//! What is changed in the points once the class catalog is made.
//!
//! `points` is the list of [`Tables`](crate::Tables), taken out of it for the time of the step: `cx.tables.points` is empty
//! here. So nothing that these two ask may read a point from the tables, and what they ask must not keep an answer that
//! rests on one.

use crate::tables::Points;
use crate::{Cx, Res};

/// `typeMembersInScope`: where a path in a type is read by the scopes around it, a member's type is looked up by them.
pub(crate) fn type_members_in_scope(_cx: Cx, _points: &mut Points) -> Res<()> {
    outside!(23429)
}

/// `typeOwnNestedMembers`: the members of `tables.own_nested` get the class of their own object or of a base of it.
pub(crate) fn type_own_nested_members(_cx: Cx, _points: &mut Points) -> Res<()> {
    outside!(10402)
}
