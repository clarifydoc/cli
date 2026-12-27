//! The member that a call gives a value through, and what a module hands to the class that takes it in.

use crate::classes::{Hit, MemberSide};
use crate::tables::TypeRef;
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use model::{ClassInfo, ClassInfoMixins, FileId};

impl<'m> Cx<'_, 'm> {
    /// The method that a call on a value of the class runs, or on the class itself. None for a property that no call of its name
    /// means, whose type is what no call gives.
    // port: src/core/symbol-linker.ts#calledMember@6dcca4a90845
    pub(crate) fn called_member(self, class: TypeRef, method: Text, class_side: bool) -> Res<Option<Hit>> {
        let side = if class_side { MemberSide::Class } else { MemberSide::Instance };
        let Some(hit) = self.find_method_in_class(class.name, class.file, method, None, side, class_side)? else { return Ok(None) };
        Ok((!self.no_call_reaches(hit.file, hit.symbol, None)?).then_some(hit))
    }

    /// Where the member that was found is the accessor of a property and not what was asked for, the accessor as the class at the
    /// start of the look-up declares or inherits it.
    // port: src/core/symbol-linker.ts#accessorOverride@3e7a37a025eb
    pub(crate) fn accessor_override(self, found: Text, asked: Text, class: TypeRef, near: Option<FileId>) -> Res<Option<Hit>> {
        let texts = &self.run.texts;
        let accessor = texts.get(found);
        let accessor = accessor.rsplit_once('.').map_or(accessor, |(_, last)| last);
        if accessor == texts.get(asked) || accessor.to_lowercase() == texts.get(asked).to_lowercase() {
            return Ok(None);
        }
        self.find_method_in_class(class.name, class.file, texts.keep(accessor), near, MemberSide::Instance, false)
    }

    /// The name that the class has the method of the module under: its own where it renamed it, none where it left it out.
    // port: src/core/symbol-linker.ts#mixinMethodName@e64102d80505
    pub(crate) fn mixin_method_name(self, mixin: &ClassInfoMixins, method: Text) -> Option<Text> {
        let model = self.run.model();
        let own = self.own_value(mixin.aliases, method).and_then(Text::said);
        let left_out = || mixin.excludes.unwrap_or_default().of(model).iter().any(|name| Text::from(*name) == method);
        own.or_else(|| method.said().filter(|_| !left_out()))
    }

    /// The method as the module that the file writes defines it for its users, or one that the module hands on. None where it is
    /// outside the project or has the method for itself alone. The line is that of the definition for users.
    // port: src/core/symbol-linker.ts#injectedIn@70b37e7a209d
    pub(crate) fn injected_in(self, module: Text, from: FileId, method: Text) -> Res<Option<Hit>> {
        let model = self.run.model();
        let mut modules = Vec::new();
        self.injected_modules(module, from, &mut NumberMap::default(), &mut modules)?;
        for (file, class) in modules {
            let given = class.methods.of(model).iter().find(|own| own.injected(model).is_some() && own.is_exported && Text::from(own.name) == method);
            let Some(given) = given else { continue };
            if let Some(def) = self.member_symbol(TypeRef { name: self.run.class_name(class), file }, method)? {
                return Ok(Some(Hit { file, symbol: def.name, line: given.line }));
            }
        }
        Ok(None)
    }

    /// The modules that taking in the module hands to its user: itself, then each that it takes in for its users, one level at a
    /// time. One outside the project ends its branch.
    // port: src/core/symbol-linker.ts#injectedModules@67e4baf17a76
    pub(crate) fn injected_modules(self, module: Text, from: FileId, seen: &mut NumberMap<TypeRef, ()>, into: &mut Vec<(FileId, &'m ClassInfo)>) -> Res<()> {
        let Some(file) = self.locate_class(module, from, project_of(self.run, from))? else { return Ok(()) };
        let Some(class) = self.class_info(TypeRef { name: self.declared_type_name(file, module)?, file }) else { return Ok(()) };
        if seen.insert(TypeRef { name: self.run.class_name(class), file }, ()).is_some() {
            return Ok(());
        }
        into.push((file, class));
        for next in class.injected_uses(self.run.model()).unwrap_or_default().of(self.run.model()) {
            self.injected_modules((*next).into(), file, seen, into)?;
        }
        Ok(())
    }
}
