//! Which classes of a file others see.

use crate::context::{ClassIndex, ProjectWide};
use crate::groups::Groups;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileId, Id, ImportInfo};

impl<'r, 'm> Cx<'r, 'm> {
    /// The class declarations of a file by name: a class and its extensions (`classPartsNamed`). Made once for a file.
    pub(crate) fn class_parts_named(self, _file: FileId) -> Res<&'r Groups<Id<ClassInfo>>> {
        outside!(16162)
    }

    /// Whether every class that the file declares by the name is private to it (`privateClassIn`).
    pub(crate) fn private_class_in(self, _file: FileId, _name: Text) -> Res<bool> {
        outside!(17617)
    }

    /// `starYields` over the tables (`starYieldsIn`).
    // port: src/core/symbol-linker.ts#starYieldsIn@667319010862
    pub(crate) fn star_yields_in(self, file: FileId, import: &ImportInfo, name: Text) -> Res<bool> {
        self.star_yields(file, import, name, ClassIndex::of(self), ProjectWide::Read)
    }

    /// The import that binds the name for a question without a line: that of the file itself, else that of its functions where
    /// they take it from one module (`importBinding`). `accepts` narrows the imports.
    pub(crate) fn import_binding(self, _file: FileId, _name: Text, _accepts: impl Fn(&ImportInfo) -> bool) -> Res<Option<&'m ImportInfo>> {
        outside!("import-scope", 54)
    }
}
