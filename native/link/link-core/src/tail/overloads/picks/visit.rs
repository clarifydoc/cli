//! The visit itself, and the end of the pass.

use super::super::{LinkId, LinkSet, Picking, Sites, Ties};
use super::Refusal;
use crate::Res;

impl<'m> Picking<'_, '_, 'm> {
    /// Visits every link of the list and closes the pass: the links that no argument confirms, the redirects, the bodies of
    /// declarations, the ties, and the list without the links that reach none.
    pub(in crate::tail::overloads) fn pick(&self, ties: Option<&mut Ties>) -> Res<LinkSet> {
        let order = self.links.borrow().order().to_vec();
        for link in order {
            self.visit(link)?;
        }
        unwritten!("pickOverloads", 5072; ties)
    }

    /// Chooses for one link. It asks itself again for a link that it moved to another group, so the way in is deep.
    pub(in crate::tail::overloads) fn visit(&self, link: LinkId) -> Res<()> {
        unwritten!("visit", 4736; link)
    }

    /// No overload takes the calls: moves the link to a supertype or another part that takes them, else it is unfit.
    pub(super) fn refuse(&self, link: LinkId, sites: &Sites<'m>, how: Refusal) -> Res<()> {
        unwritten!("refuse", 4458; link, sites, how)
    }

    /// Rests each redirect that is left on a tie on the overload that the call's own link to the interface rests on.
    pub(super) fn rest_redirects_with_their_call(&self) -> Res<()> {
        unwritten!("restRedirectsWithTheirCall", 4139)
    }
}
