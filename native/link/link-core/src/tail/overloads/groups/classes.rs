//! The class behind a constructor.

use super::super::{LinkId, Picking};
use crate::Res;
use link_api::Text;
use model::{ClassInfo, FileId};

impl<'m> Picking<'_, '_, 'm> {
    /// The class whose constructor the symbol names. None for any other symbol.
    pub(in crate::tail::overloads) fn constructor_owner(&self, symbol: Text) -> Res<Option<Text>> {
        unwritten!("constructorOwner", 2941; symbol)
    }

    /// The declaration of the class in the file that is no part of it.
    pub(in crate::tail::overloads) fn class_declared_in(&self, file: FileId, class: Text) -> Res<Option<&'m ClassInfo>> {
        unwritten!("ownDeclaration", 2946; file, class)
    }

    /// Moves a link onto a constructor to the class that it builds, where `file` declares that (`None`: the file of the
    /// target). Says whether it does.
    pub(in crate::tail::overloads) fn rest_on_class(&self, link: LinkId, file: Option<FileId>) -> Res<bool> {
        unwritten!("restOnClass", 2948; link, file)
    }
}
