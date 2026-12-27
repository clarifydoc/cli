//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::tables::InFile;
use crate::{SymbolDef, TypeRef};
use link_api::{Cached, NumberMap, Text};
use model::{FileId, GlobalMemberDef, Id, PropertyInfo};
use std::cell::OnceCell;
use std::rc::Rc;

/// The key of `linkedHeadDef`: `line` is that of the first call that writes the name on the line of the chain.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct LinkedHead {
    pub file: FileId,
    pub symbol: Text,
    pub name: Text,
    pub line: Option<u32>,
}

/// The key of `pathCallInScope`: `receiver_type` is that of the call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct PathScope {
    pub file: FileId,
    pub receiver_type: Option<Text>,
    pub class: TypeRef,
}

pub(crate) struct Cache {
    /// `chainPoint`: whether any file binds a name of a namespace (`League::TABLE`).
    pub(super) has_qualified_bindings: OnceCell<bool>,
    /// `runHasResultHops`.
    pub(super) has_result_hops: OnceCell<bool>,
    /// `embeddedPropsOf`.
    pub(super) embedded_props: Cached<TypeRef, Rc<[Id<PropertyInfo>]>>,
    /// `globalMember`: the members that files install for everyone, by the name.
    pub(super) global_members: OnceCell<NumberMap<Text, Vec<InFile<GlobalMemberDef>>>>,
    /// `linkedHeadDef`. "None" is kept. What a question gives that is open already is not.
    pub(super) linked_heads: Cached<LinkedHead, Option<SymbolDef>>,
    /// `pathCallInScope`.
    pub(super) path_scopes: Cached<PathScope, bool>,
}

impl Cache {
    pub(crate) fn new() -> Self {
        Cache {
            has_qualified_bindings: OnceCell::default(),
            has_result_hops: OnceCell::default(),
            embedded_props: Cached::default(),
            global_members: OnceCell::default(),
            linked_heads: Cached::default(),
            path_scopes: Cached::default(),
        }
    }
}
