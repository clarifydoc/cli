//! The method a class has by its own body. The way up to its bases is not ported.

use super::{Hit, MemberSide};
use crate::tables::bare_class_name;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, ClassInfoMixinsKind, FileId, Language};

impl<'r, 'm> Cx<'r, 'm> {
    fn class_named(self, file: FileId, name: Text) -> Option<&'m ClassInfo> {
        self.tables.class_at.get(file, name).map(|class| class.of(self.run.model()))
    }

    /// Whether a type is named through its owner (`Right.Builder`) in a language where that is a path of types.
    // port: src/core/symbol-linker.ts#writtenThroughOwner@029f44557a0d
    fn written_through_owner(self, language: Language, written: &str) -> bool {
        written.contains('.')
            && written.starts_with(|first: char| first.is_ascii_uppercase())
            && self.run.facts_for(language).is_some_and(|stated| stated.owner_path_types == Some(true))
    }

    /// The name the file declares the class under that the path `written` leads to. It is the written one, or a stop.
    // port: src/core/symbol-linker.ts#declaredTypeName@c443aa8eb5b6
    fn declared_type_name(self, file: FileId, written: Text) -> Res<Text> {
        let text = self.run.texts.get(written);
        never!(self.written_through_owner(self.run.analysis(file).language, text), 23254);
        never!(text.contains("::") && !self.tables.class_at.has(file, written), 23257);
        Ok(written)
    }

    /// The method that a call on an instance of the class, or on the class itself, runs. `_near` is the file of the call: where a
    /// class is written in parts, its own part is meant, which is not ported. `class_level`: only the members of the class object count.
    // port: src/core/symbol-linker.ts#findMethodInClass@3da5c4565623
    pub(crate) fn find_method_in_class(self, class: Text, file: FileId, method: Text, _near: FileId, side: MemberSide, class_level: bool) -> Res<Option<Hit>> {
        let bases = self.class_named(file, class).is_some_and(|class| !class.implements.is_empty());
        let several = |language| self.run.facts_for(language).is_some_and(|stated| stated.multiple_inheritance == Some(true));
        never!(bases && several(self.run.analysis(file).language), 26765);
        let hit = self.method_along_ancestors(class, file, method, side, class_level)?;
        never!(self.no_call_reaches(hit)?, 26776);
        Ok(Some(hit))
    }

    /// Whether no call means the member, since it is a property that holds no function. That a caller in another language reads
    /// it by a call is not ported.
    // port: src/core/symbol-linker.ts#noCallReaches@825f7ca7cdda
    fn no_call_reaches(self, member: Hit) -> Res<bool> {
        never!(self.symbol_in(member.file, member.symbol)?.is_some_and(|def| def.uncallable()), 26785);
        Ok(false)
    }

    /// The method in the body of the class. One that a class puts before it (`prepend`), one of the class object alone and one
    /// that only a base has are stops.
    // port: src/core/symbol-linker.ts#methodAlongAncestors@50d592ed35ad
    fn method_along_ancestors(self, class: Text, file: FileId, method: Text, side: MemberSide, class_level: bool) -> Res<Hit> {
        let model = self.run.model();
        let name = self.declared_type_name(file, class)?;
        if side == MemberSide::Instance {
            let mixins = self.class_named(file, name).and_then(|class| class.mixins(model)).map_or(&[][..], |mixins| mixins.of(model));
            never!(mixins.iter().any(|mixin| mixin.kind == ClassInfoMixinsKind::Prepend), 26863);
        }
        let own = match self.member_name(name, method) {
            Some(name) => self.symbol_in(file, name)?,
            None => None,
        };
        let Some(own) = own else { outside!(26889) };
        never!(class_level, 26883);
        Ok(Hit { file, symbol: own.name, line: own.line })
    }

    /// Whether the class, a base of it or a module mixed into one is of a name that the project does not declare. So far no
    /// class that is asked about has a base.
    // port: src/core/symbol-linker.ts#unseenAncestor@8c1204f54f5a
    pub(crate) fn unseen_ancestor(self, class: Text, file: FileId) -> Res<bool> {
        let model = self.run.model();
        let Some(class) = self.class_named(file, class) else { outside!(15752) };
        let mixins = class.mixins(model).map_or(&[][..], |mixins| mixins.of(model));
        let mixed = mixins.iter().filter(|mixin| mixin.kind != ClassInfoMixinsKind::Extend && mixin.injected_only.is_none());
        let mut supertypes = class.extends.into_iter().chain(mixed.map(|mixin| mixin.name));
        never!(supertypes.any(|written| !bare_class_name(self.run.text(written)).is_empty()), 15757);
        Ok(false)
    }
}
