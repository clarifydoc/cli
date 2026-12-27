//! What a container fills a place with.

use crate::tables::{IndexedBinding, InjectionMap};
use crate::{Cx, Res};
use link_api::{NumberTable, Text};

/// `buildInjectionMap`: the points of the member types that a container fills, under the file and the name.
pub(crate) fn injection_map(_cx: Cx) -> Res<InjectionMap> {
    outside!(11033)
}

/// `buildBindingIndex`
pub(crate) fn bindings(_cx: Cx) -> Res<NumberTable<Text, Vec<IndexedBinding>>> {
    outside!(11060)
}
