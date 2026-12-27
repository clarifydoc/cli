//! The class that a name means where only the whole project says it.

use crate::tables::{ByFamily, ClassEntry};
use crate::{Cx, Res};
use link_api::{NumberTable, Run, Text};

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}

/// `buildClassCatalog`. While it is made `tables.class_catalog` is empty, as `ctx.classCatalog` is for `addsToDeclared`.
pub(crate) fn class_catalog(_cx: Cx) -> Res<NumberTable<Text, ByFamily<ClassEntry>>> {
    outside!(6331)
}
