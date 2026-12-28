//! The namespaces around a call, which leave it some of the overloads.

use super::super::{LinkId, OverloadId, Picking};
use crate::Res;

/// The overloads that the scope of a call leaves (`nearestNamespace`).
pub(super) struct InScope {
    /// Those that may be meant.
    pub kept: Vec<OverloadId>,
    /// Those of them on which the link may rest.
    pub rests: Vec<OverloadId>,
}

impl Picking<'_, '_, '_> {
    /// The overloads of the namespace that the call writes. None where it writes none.
    pub(super) fn through_written_namespace(&self, link: LinkId, list: &[OverloadId]) -> Res<Option<Vec<OverloadId>>> {
        unwritten!("throughWrittenNamespace", 4574; link, list)
    }

    /// The overloads of the nearest namespace around the bare call, and those that are brought into it.
    pub(super) fn nearest_namespace(&self, link: LinkId, list: &[OverloadId]) -> Res<Option<InScope>> {
        unwritten!("nearestNamespace", 4691; link, list)
    }
}
