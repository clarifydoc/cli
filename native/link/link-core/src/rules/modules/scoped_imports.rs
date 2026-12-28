//! The imports that a function of a file makes for itself.

use crate::imports::bindings::hidden_by_another;
use crate::Cx;
use link_api::Text;
use model::{FileId, ImportInfo};

impl<'m> Cx<'_, 'm> {
    /// Every import that binds the name, where a function of the file binds it for itself; none where no function does. A
    /// function's import may list the name that it renames: where another import of the file binds that one, it does not.
    // port: src/core/import-scope.ts#scopedBinders@10666f2f9499
    pub(crate) fn scoped_binders(self, file: FileId, name: Text) -> Vec<&'m ImportInfo> {
        if !self.scoped_imports_of(file) {
            return Vec::new();
        }
        let (run, model) = (self.run, self.run.model());
        let imports = run.imports_of(file);
        let is_scoped = |import: &&ImportInfo| import.scope(model).is_some();
        let binds = |import: &&ImportInfo| self.binds(import, name) && !hidden_by_another(run, imports, import, name);
        let (scoped, whole): (Vec<_>, Vec<_>) = imports.iter().filter(binds).partition(is_scoped);
        if scoped.is_empty() {
            return scoped;
        }
        whole.into_iter().chain(scoped).collect()
    }
}
