//! The class or the definition that a name means in a whole sub-project or in the whole project.

use crate::tables::{ByFamily, LeafEntry, ProjectClass};
use crate::{Cx, Res};
use link_api::{NumberTable, Text};

/// `buildClassCatalogByProject`, by the id of the sub-project and the name.
pub(crate) fn by_project(_cx: Cx) -> Res<NumberTable<(Text, Text), ProjectClass>> {
    outside!(6466)
}

/// `buildLeafCatalog`. The TypeScript makes a second `buildClassAt` for it (`linkFiles`, line 382). Nobody changes the first
/// one, so here it is `tables.class_at`.
pub(crate) fn leaves(_cx: Cx) -> Res<NumberTable<Text, ByFamily<LeafEntry>>> {
    outside!(6516)
}
