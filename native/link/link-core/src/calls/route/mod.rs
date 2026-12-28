//! The links of a route: to its handler, to what its own class overrides of it, and to its middleware. What the body of the
//! route calls is linked like the calls of a function.

mod endings;
mod handler;
mod middleware;
mod overrides;
mod search;
#[cfg(test)]
mod tests;

use super::frame::Resolve;
use crate::classes::Hit;
use crate::{Cx, Link, Site};
use link_api::Text;
use model::{Confidence, FileId, RouteInfo, SymbolLinkStrategy};

/// A route while its links are made.
#[derive(Clone, Copy)]
pub(super) struct RouteLinks<'f, 'r, 'm> {
    pub cx: Cx<'r, 'm>,
    pub resolve: Resolve<'f, 'm>,
    pub file: FileId,
    pub route: &'m RouteInfo,
    /// The caller that the links have.
    pub symbol: Text,
}

impl<'m> RouteLinks<'_, '_, 'm> {
    /// The question for a name that the route writes. It refers to it and calls nothing.
    fn site(&self, file: FileId, name: Text) -> Site<'m> {
        Site { reference: true, ..Site::unwritten(file, self.symbol, name, self.route.line) }
    }

    /// A link that the route makes itself, for this name.
    fn link(&self, name: Text, target: impl Into<Hit>, confidence: Confidence, strategy: SymbolLinkStrategy) -> Link {
        self.cx.call_link(self.site(self.file, name), target, confidence, strategy)
    }
}

/// Whether the link was found by the last name alone, whatever stands before it.
fn by_name_alone(link: &Link) -> bool {
    matches!(link.strategy, SymbolLinkStrategy::UniqueGlobal | SymbolLinkStrategy::UniqueGlobalBlind)
}
