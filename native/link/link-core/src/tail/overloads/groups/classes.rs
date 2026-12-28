//! The class behind a constructor.

use super::super::{Line, LinkId, Picking};
use crate::basics::names::before_last;
use crate::classes::declaration::names_constructor;
use crate::Res;
use link_api::Text;
use model::{ClassInfo, FileId};

impl<'m> Picking<'_, '_, 'm> {
    /// The class whose constructor the symbol names (`Club.Club`, `Club.__init__`). None for any other symbol
    /// (`constructorOwner`, symbol-linker.ts:2941).
    pub(in crate::tail::overloads) fn constructor_owner(&self, symbol: Text) -> Res<Option<Text>> {
        let texts = &self.cx.run.texts;
        let written = texts.get(symbol);
        let class = before_last(written, ".");
        Ok((!class.is_empty() && names_constructor(&written[class.len() + 1..], class)).then(|| texts.keep(class)))
    }

    /// The declaration of the class in the file that is no part of it (`ownDeclaration`, symbol-linker.ts:2946).
    pub(in crate::tail::overloads) fn class_declared_in(&self, file: FileId, class: Text) -> Res<Option<&'m ClassInfo>> {
        let run = self.cx.run;
        let mut classes = run.analysis(file).classes.of(run.model()).iter();
        Ok(classes.find(|declared| run.class_name(declared) == class && declared.extension.is_none()))
    }

    /// Moves a link onto a constructor to the class that it builds, where `file` declares that (`None`: the file of the
    /// target). Says whether it does (`restOnClass`, symbol-linker.ts:2948).
    pub(in crate::tail::overloads) fn rest_on_class(&self, link: LinkId, file: Option<FileId>) -> Res<bool> {
        let of = self.link(link);
        let file = file.unwrap_or(of.target_file);
        let Some(owner) = self.constructor_owner(of.target_symbol)? else { return Ok(false) };
        let Some(class) = self.class_declared_in(file, owner)? else { return Ok(false) };
        self.change(link, |link| (link.target_file, link.target_symbol) = (file, owner));
        self.rest_at(link, Line::of(class.line));
        Ok(true)
    }
}
