//! Which classes around a nested one the classes of a file come from: such a class is named bare there.

use crate::context::ClassIndex;
use crate::{Cx, Res};
use link_api::{Run, Text};
use model::{ClassInfo, FileId};

/// Whether the lines of a class hold those of another one, which may be the same lines.
// port: src/core/symbol-linker.ts#holdsClass@3430caff5509
pub(crate) fn holds_class(outer: &ClassInfo, inner: &ClassInfo) -> bool {
    !std::ptr::eq(outer, inner) && outer.line <= inner.line && inner.end_line <= outer.end_line
}

/// The simple names of the types that the classes extend or implement, each once.
// port: src/core/symbol-linker.ts#superNames@29b927952f37
pub(crate) fn super_names<'c>(run: &Run, classes: impl Iterator<Item = &'c ClassInfo>) -> Vec<Text> {
    let mut names = Vec::new();
    add_super_names(run, classes, &mut names);
    names
}

fn add_super_names<'c>(run: &Run, classes: impl Iterator<Item = &'c ClassInfo>, names: &mut Vec<Text>) {
    for class in classes {
        for base in class.extends.iter().filter(|base| **base != Text::EMPTY).chain(class.implements.of(run.model())) {
            let bare = run.text(*base).split('<').next().unwrap_or("");
            let name = run.texts.keep(bare.rsplit('.').next().unwrap_or(bare));
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
}

impl<'m> Cx<'_, 'm> {
    /// The first class of the name that the file declares.
    pub(crate) fn first_class(self, file: FileId, name: Text) -> Option<&'m ClassInfo> {
        self.run.analysis(file).classes.of(self.run.model()).iter().find(|class| self.run.class_name(class) == name)
    }

    /// The names of the classes that hold the first class of the name.
    fn classes_around(self, holder: FileId, name: Text) -> Vec<Text> {
        let Some(nested) = self.first_class(holder, name) else { return Vec::new() };
        let classes = self.run.analysis(holder).classes.of(self.run.model());
        classes.iter().filter(|class| holds_class(class, nested)).map(|class| self.run.class_name(class)).collect()
    }

    /// Whether a class of the file inherits, over any number of steps, from a class of `holder` around its declaration of the
    /// name.
    // port: src/core/symbol-linker.ts#inheritsFromOwner@a29ad53b1f39
    pub(crate) fn inherits_from_owner(self, file: FileId, holder: FileId, name: Text, classes: ClassIndex) -> bool {
        let owners = self.classes_around(holder, name);
        if owners.is_empty() {
            return false;
        }
        let (run, model) = (self.run, self.run.model());
        // Supertypes are followed by name: a namesake among them can only keep the class of the wildcard.
        let mut seen = super_names(run, run.analysis(file).classes.of(model).iter());
        let mut next = 0;
        while let Some(base) = seen.get(next).copied() {
            next += 1;
            if owners.contains(&base) {
                return true;
            }
            for file in classes.files.of(base) {
                add_super_names(run, run.analysis(*file).classes.of(model).iter().filter(|class| run.class_name(class) == base), &mut seen);
            }
        }
        false
    }

    /// Whether a class of the file extends or implements a class of `holder` around its declaration of the name: a nested
    /// class is in scope in the subclasses of the one around it.
    // port: src/core/symbol-linker.ts#extendsEnclosingOf@06ae9360707d
    pub(super) fn extends_enclosing_of(self, file: FileId, holder: FileId, name: Text) -> bool {
        let owners = self.classes_around(holder, name);
        !owners.is_empty() && super_names(self.run, self.run.analysis(file).classes.of(self.run.model()).iter()).iter().any(|base| owners.contains(base))
    }

    /// Whether something puts the class of another file, found by the look-up of its name, in scope: it is a top-level class,
    /// whose package that look-up judges, an import reaches the nested one, or a class of the file inherits from its owner.
    // port: src/core/symbol-linker.ts#namedBareFrom@f657edd10f2c
    pub(crate) fn named_bare_from(self, file: FileId, holder: FileId, name: Text) -> Res<bool> {
        Ok(self.top_level_class(holder, name)?
            || self.import_names_nested(file, holder, name)?
            || self.inherits_from_owner(file, holder, name, ClassIndex::of(self)))
    }
}
