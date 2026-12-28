//! The types of what a call passes: of its variables, its chains and what its functions give.

use super::super::{CallSite, Picking};
use crate::calls::Written;
use crate::{Link, Res};
use model::CallInfoHanded;

impl<'m> Picking<'_, '_, 'm> {
    /// The types that the call which runs a function hands it, an element that is not known as None.
    pub(super) fn handed_types(&self, handed: &CallInfoHanded, site: &CallSite<'m>, link: &Link) -> Res<Option<Vec<Option<Written>>>> {
        unwritten!("handedTypes", 5455; handed, site, link)
    }
}
