//! The declared types of what a call writes by a name.

use super::super::{CallSite, Picking};
use crate::{Link, Res};
use link_api::Text;
use model::FileId;

/// The declared type of a variable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail::overloads) struct BoundType {
    pub name: Text,
    /// None where it is known to be no class of the project.
    pub file: Option<FileId>,
}

impl<'m> Picking<'_, '_, 'm> {
    /// The declared type of the parameter or the local of the name. `link` is a copy, whose source a route's body changes
    /// ([`CallSite::typing`]). None where nothing of the name is bound or its type is not decided.
    pub(in crate::tail::overloads) fn bound_type(&self, link: &Link, site: &CallSite<'m>, name: Text) -> Res<Option<BoundType>> {
        unwritten!("boundType", 5629; link, site, name)
    }
}
