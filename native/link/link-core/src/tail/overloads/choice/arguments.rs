//! What a call passes, as far as the project says.

use super::super::{ArgumentKinds, CallSite, Group, Line, LinkId, OverloadId, Picking};
use crate::{Fit, Res};
use std::rc::Rc;

impl<'m> Picking<'_, '_, 'm> {
    /// The kinds of the arguments of the call, each variable by its declared type, as the language of the overload keys them.
    /// Only asked of an overload with a type key.
    pub(in crate::tail::overloads) fn arguments_of(&self, site: &CallSite<'m>, link: LinkId, overload: OverloadId) -> Res<Rc<ArgumentKinds>> {
        unwritten!("argumentsOf", 3267; site, link, overload)
    }

    /// The labels that the call writes, for whether they fit the parameters of the list. A link through a value writes none.
    pub(in crate::tail::overloads) fn labels_of(&self, site: &CallSite<'m>, list: &[OverloadId], link: LinkId) -> Res<Fit> {
        unwritten!("labelsOf", 3623; site, list, link)
    }

    /// The overload among these lines that holds the call and hands a parameter on, converted: it is none of those meant.
    pub(in crate::tail::overloads) fn converting_holder(&self, link: LinkId, lines: &[Line], list: &Group) -> Res<Option<Line>> {
        unwritten!("convertingHolder", 3428; link, lines, list)
    }
}
