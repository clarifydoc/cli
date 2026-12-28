//! The calls that a link stands for.

use super::super::{CallSite, Choice, LinkId, OverloadId, Picking, Sites};
use crate::Res;
use link_api::Text;
use model::{CallInfo, FileId, Id};
use std::rc::Rc;

impl<'m> Picking<'_, '_, 'm> {
    /// The row of the call that the link was made for (`ownCall`).
    pub(in crate::tail::overloads) fn own_call(&self, link: LinkId) -> Option<Id<CallInfo>> {
        self.links.borrow().call_made_for(self.cx, link)
    }

    /// The calls that the link stands for: its own where that is known, else each one of its name on its line that passes
    /// something else. None where nothing is counted for it: then see [`Picking::uncounted_tie`].
    pub(in crate::tail::overloads) fn sites_of_link(&self, link: LinkId) -> Res<Sites<'m>> {
        unwritten!("sitesOfLink", 2800; link)
    }

    /// Every call of the name on the line that passes something else. It reads the calls of the whole file.
    pub(in crate::tail::overloads) fn sites_at(&self, file: FileId, line: u32, name: Text) -> Res<Sites<'m>> {
        unwritten!("sitesAt", 2819; file, line, name)
    }

    /// Where the calls of the name start on the line, each column once.
    pub(in crate::tail::overloads) fn columns_at(&self, file: FileId, line: u32, name: Text) -> Res<Rc<[u32]>> {
        unwritten!("columnsAt", 2870; file, line, name)
    }

    /// The references of the link to a function that is handed on, where it is known what runs it (`CallInfo.handed`).
    pub(in crate::tail::overloads) fn references_at(&self, link: LinkId) -> Res<Sites<'m>> {
        unwritten!("referencesAt", 2889; link)
    }

    /// The call whose written scope is that of the link: its own, else one that stands for all of its name on its line. None
    /// too where these write different scopes (`rank(x) + ::rank(x)`).
    // The three lines that `throughWrittenNamespace` and `nearestNamespace` share (`writtenScopesOf`).
    pub(in crate::tail::overloads) fn call_with_scope(&self, link: LinkId) -> Res<Option<Id<CallInfo>>> {
        unwritten!("writtenScopesOf", 4578; link)
    }

    /// The tie of the whole list, for a call whose arguments could not be counted, where the language says that it may then mean
    /// any of them.
    pub(in crate::tail::overloads) fn uncounted_tie(&self, list: &[OverloadId], link: LinkId) -> Res<Option<Choice>> {
        unwritten!("uncountedTie", 2907; list, link)
    }

    /// The site as a route's body types it: a changed copy with a number and a reading of its own, else the site as it is.
    pub(in crate::tail::overloads) fn route_site(&self, site: &Rc<CallSite<'m>>, link: LinkId) -> Res<Rc<CallSite<'m>>> {
        unwritten!("routeSite", 2921; site, link)
    }
}
