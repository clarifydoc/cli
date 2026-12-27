//! Which classes of a file others see.

use crate::context::{ClassIndex, ProjectWide};
use crate::groups::Groups;
use crate::markers::has_marker;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileId, Id, ImportInfo};

impl<'r, 'm> Cx<'r, 'm> {
    /// The class declarations of a file by name: a class and its extensions. Made once for a file.
    // port: src/core/symbol-linker.ts#classPartsNamed@577a87354fa1
    pub(crate) fn class_parts_named(self, file: FileId) -> Res<&'r Groups<Id<ClassInfo>>> {
        let named = || {
            let classes = self.run.analysis(file).classes;
            let names = classes.of(self.run.model()).iter().map(|class| self.run.class_name(class));
            Groups::new(names.zip(classes.ids()).collect())
        };
        Ok(self.caches.visible.class_parts.of(file, named))
    }

    /// Whether every class that the file declares by the name is private to it.
    // port: src/core/symbol-linker.ts#privateClassIn@61476b3616e7
    pub(crate) fn private_class_in(self, file: FileId, name: Text) -> Res<bool> {
        let private = |class: Id<ClassInfo>| has_marker(self.run, class.of(self.run.model()), "private");
        // The last class of the name settles it at once for almost every one.
        if !self.tables.class_at.get(file, name).is_some_and(|last| private(*last)) {
            return Ok(false);
        }
        let mut parts = self.class_parts_named(file)?.of(name);
        // A key that names one of several classes is the name of none.
        Ok(parts.len() > 0 && parts.all(private))
    }

    /// Whether the name is a private class of a file other than the one that says it: a class is named in its own file only.
    // port: src/core/symbol-linker.ts#privateClassElsewhere@76d06ad0f41e
    pub(crate) fn private_class_elsewhere(self, file: FileId, source: FileId, name: Text) -> Res<bool> {
        Ok(file != source && self.private_class_in(file, name)?)
    }

    /// `starYields` over the tables (`starYieldsIn`).
    // port: src/core/symbol-linker.ts#starYieldsIn@667319010862
    pub(crate) fn star_yields_in(self, file: FileId, import: &ImportInfo, name: Text) -> Res<bool> {
        self.star_yields(file, import, name, ClassIndex::of(self), ProjectWide::Read)
    }

    /// The import that binds the name for a question without a line: that of the file itself, else that of its functions where
    /// they take it from one module. `accepts` narrows the imports.
    // port: src/core/import-scope.ts#importBinding@6c8594019596
    pub(crate) fn import_binding(self, file: FileId, name: Text, accepts: impl Fn(&ImportInfo) -> bool) -> Res<Option<&'m ImportInfo>> {
        let mut first: Option<&ImportInfo> = None;
        let mut agreed = true;
        for import in self.run.imports_of(file).iter().filter(|import| self.binds(import, name) && accepts(import)) {
            if import.scope(self.run.model()).is_none() {
                return Ok(Some(import));
            }
            agreed &= first.is_none_or(|first| first.source == import.source);
            first = first.or(Some(import));
        }
        Ok(first.filter(|_| agreed))
    }
}
