//! What a parameter or a member binds of a value: whether it may change it, and whether it takes one that is only there for the
//! call.

use super::super::{CallSite, LinkId, OverloadId, Picking};
use crate::Res;

impl<'m> Picking<'_, '_, 'm> {
    /// The overloads that the values of the call can be bound to, and of those alike but for that the ones that bind them best.
    /// The list is not empty and all of it are the overloads of one file.
    pub(in crate::tail::overloads) fn bound_best(&self, fits: Vec<OverloadId>, site: &CallSite<'m>, link: LinkId) -> Res<Vec<OverloadId>> {
        unwritten!("boundBest", 3670; fits, site, link)
    }

    /// Whether the call may copy or move a value of the class, for which the language declares no constructor. `maybe`: also
    /// where the class of the value is not known.
    pub(in crate::tail::overloads) fn copies_implicitly(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, maybe: bool) -> Res<bool> {
        unwritten!("copiesImplicitly", 3733; list, site, link, maybe)
    }
}
