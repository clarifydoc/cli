//! What the catalogs of the project say about a name, for the file that writes it.

use crate::calls::Entry;
use crate::languages::declared_in_headers;
use crate::name_set::NameSet;
use crate::{ByFamily, ClassEntry, Cx, LeafEntry, Res};
use link_api::Text;
use model::{FileId, Language};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether a file can count on the one declaration of a class whose parts are in other folders. Where includes put
    /// declarations in scope, a file whose includes neither lead to the header nor write its path names another class.
    // port: src/core/symbol-linker.ts#countsOnceFor@ebcea91ce70d
    pub(super) fn counts_once_for(self, entry: ClassEntry, file: FileId) -> Res<bool> {
        if !entry.parts_apart || !declared_in_headers(self.run, self.run.language_of(file)) || self.include_closure(file)?.contains(entry.file) {
            return Ok(true);
        }
        let written = self.written_includes(file)?;
        let path = self.run.path(entry.file);
        let below = path.match_indices('/').map(|(slash, _)| &path[slash + 1..]);
        Ok(std::iter::once(path).chain(below).any(|end| self.run.texts.find(end).is_some_and(|end| written.contains(end))))
    }

    /// The paths that the includes of a file and of every file that they lead to write. One that led nowhere still names its
    /// header.
    // port: src/core/symbol-linker.ts#writtenIncludes@7bb022debf11
    fn written_includes(self, file: FileId) -> Res<Rc<NameSet>> {
        self.caches.rules.classes.written_includes.get_or_try(file, || {
            let files = self.include_closure(file)?.rows();
            Ok(Rc::new(
                files.iter().flat_map(|(file, ())| self.run.imports_of(*file)).map(|import| self.run.texts.keep(self.run.text(import.source))).collect(),
            ))
        })
    }

    /// Whether a bare name in the file can mean the class of its entry: the project declares one, no private one of another
    /// file, and the imports of the file leave the name to it.
    // port: src/core/symbol-linker.ts#meansOnlyClass@5f20b299218d
    pub(crate) fn means_only_class(self, file: FileId, entry: ClassEntry, name: Text) -> Res<bool> {
        let project = self.run.analysis(file).project_id;
        Ok(!self.private_class_elsewhere(entry.file, file, name)
            && self.is_safe_heuristic_target(Entry { file: Some(entry.file), project: entry.project, count: entry.count }, file, project.into(), true)?
            && self.counts_once_for(entry, file)?
            && !self.unbound_across_modules(file, name, entry.file)?)
    }

    /// The one definition of a name in the family of the caller's language, or none.
    // port: src/core/symbol-linker.ts#leafEntryFor@4c761e560438
    pub(crate) fn leaf_entry_for(self, entry: Option<&ByFamily<LeafEntry>>, file: FileId, language: Option<Language>) -> Res<Option<LeafEntry>> {
        self.entry_of_family(entry, file, language)
    }
}
