//! The other names of types (`src/core/type-aliases.ts`).

use crate::tables::{AliasIndex, AliasTrail};
use crate::{Cx, Res};
use link_api::Text;
use model::FileId;

/// `buildTypeAliasIndex`; `None` where no file states an alias.
pub(crate) fn type_aliases(_cx: Cx) -> Res<Option<AliasIndex>> {
    outside!("type-aliases", 36)
}

/// `buildCollectionTypeIndex`; its `unions` stay empty.
pub(crate) fn collection_types(_cx: Cx) -> Res<Option<AliasIndex>> {
    outside!("type-aliases", 54)
}

#[expect(dead_code, reason = "asked by the builders that are not ported")]
impl Cx<'_, '_> {
    /// The type that `name` stands for in the file, the name itself where it is no alias (`followTypeAlias`). `is_class` says
    /// whether a class of the name is in the type space of the file. `trail` gets what is passed on the way.
    pub(crate) fn follow_type_alias(
        self,
        _index: Option<&AliasIndex>,
        _name: Text,
        _file: FileId,
        _is_class: impl Fn(Text, FileId) -> Res<bool>,
        _trail: Option<&mut AliasTrail>,
    ) -> Res<Text> {
        outside!("type-aliases", 94)
    }
}
