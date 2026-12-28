//! The files that a file imports and includes.

use super::packages::project_of;
use crate::groups::Groups;
use crate::languages::package_scoped;
use crate::tables::FileSet;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::file_name;
use model::{FileId, ImportInfo};
use std::borrow::Cow;
use std::rc::Rc;

/// How many files that only hand on what they load an import is followed through.
const MOST_BARRELS: usize = 3;

/// No more files are taken into the includes of a file (`MAX_INCLUDE_FILES`).
pub(crate) const MOST_INCLUDES: usize = 4000;

impl<'r, 'm> Cx<'r, 'm> {
    /// Those of the files that lie in the one sub-project that the build of this one references, all of them where it references
    /// none of theirs or several.
    // port: src/core/symbol-linker.ts#declaredReferenceFiles@590a4bd08ebd
    pub(crate) fn declared_reference_files<'a>(self, project: Text, files: &'a [FileId]) -> Cow<'a, [FileId]> {
        let all = Cow::Borrowed(files);
        let Some(references) = self.tables.declared_references.get(project) else { return all };
        let projects = || files.iter().map(|file| project_of(self.run, *file));
        let mut referenced = projects().filter(|project| references.contains(*project));
        let Some(one) = referenced.next() else { return all };
        let alone = referenced.all(|project| project == one);
        // Where all lie in that one there is nothing to choose, and these are all of them.
        if alone {
            files.iter().copied().filter(|file| project_of(self.run, *file) == one).collect()
        } else {
            all
        }
    }

    /// The files that an import leads to: by the rule of the language each name it lists on its own, else by its path. It is
    /// given by its source and the names it lists, for those who ask about one that no file writes.
    // port: src/core/symbol-linker.ts#importFiles@37b4edb09de9
    // port: src/core/symbol-linker.ts#importResolveContext@db35b3775ee0
    pub(crate) fn import_files(self, source: &str, names: &[Text], from: FileId) -> Res<Vec<FileId>> {
        self.files_of_import(self.run.texts.keep(source), names.iter().copied(), from)
    }

    fn files_of_import(self, source: Text, names: impl Iterator<Item = Text>, from: FileId) -> Res<Vec<FileId>> {
        if self.run.ask(self.run.language_of(from)).resolve_import()?.is_none() {
            return Ok(self.import_path(source, from)?.into_iter().collect());
        }
        let mut found = Vec::new();
        let mut names = names.peekable();
        let module = names.peek().is_none().then_some(None);
        for name in module.into_iter().chain(names.map(Some)) {
            let name = name.filter(|name| self.run.texts.get(*name) != "*");
            let file = self.resolve_import(from, source, name)?.filter(|file| self.paths.get(self.run.path(*file)) == Some(*file));
            found.extend(file.filter(|file| !found.contains(file)));
        }
        Ok(found)
    }

    pub(crate) fn files_of(self, import: &ImportInfo, from: FileId) -> Res<Vec<FileId>> {
        self.files_of_import(import.source.into(), self.run.specifiers(import).iter(), from)
    }

    /// The files that the paths of the imports of a file lead to, without itself. Made once for a file.
    // port: src/core/symbol-linker.ts#importedFiles@b12d1a4dd609
    pub(crate) fn imported_files(self, file: FileId) -> Res<&'r [FileId]> {
        let files = self.caches.visible.imported_files.of_or_try(self.run, file, || {
            let mut found = FileSet::default();
            for import in self.run.imports_of(file) {
                if let Some(target) = self.import_path(import.source.into(), file)?.filter(|target| *target != file) {
                    found.set(target, ());
                }
            }
            Res::Ok(found.rows().iter().map(|(file, ())| *file).collect())
        })?;
        Ok(files)
    }

    /// The files that the imports of a file lead to, without itself: each file that an import names, and what those load that
    /// only hand on others. Made once for a file.
    // port: src/core/symbol-linker.ts#importedFilesOf@6c30c6dd646b
    pub(crate) fn imported_files_of(self, file: FileId) -> Res<&'r FileSet> {
        let files = self.caches.visible.imported_files_of.of_or_try(self.run, file, || {
            let language = self.run.language_of(file);
            if package_scoped(self.run, language) {
                return self.package_imports_of(file);
            }
            let mut found = FileSet::default();
            for import in self.run.imports_of(file) {
                self.files_of(import, file)?.into_iter().filter(|target| *target != file).for_each(|target| found.set(target, ()));
            }
            if let Some(loaded_by) = self.run.ask(language).autoloaded_files()? {
                let loaded = loaded_by(file, &|suffix| self.files_ending_with(suffix), self.run);
                loaded.into_iter().filter(|target| *target != file).for_each(|target| found.set(target, ()));
            }
            self.forward_through_barrels(&mut found, file)?;
            Ok(Rc::new(found))
        })?;
        Ok(files)
    }

    /// The analyzed files whose path is the text, or ends with a slash and it.
    // port: src/core/symbol-linker.ts#filesEndingWith@b828d363315b
    fn files_ending_with(self, suffix: &str) -> Vec<FileId> {
        let run = self.run;
        let by_name = self
            .caches
            .visible
            .files_by_name
            .get_or_init(|| Groups::new(run.files().iter().map(|file| (run.texts.keep(file_name(run.path(file.file_path))), file.file_path)).collect()));
        let Some(name) = run.texts.find(file_name(suffix)) else { return Vec::new() };
        let ends_there = |file: &FileId| run.path(*file).strip_suffix(suffix).is_some_and(|before| before.is_empty() || before.ends_with('/'));
        by_name.of(name).filter(ends_there).collect()
    }

    /// Adds to the files what those of them load that declare nothing of their own and only import.
    // port: src/core/symbol-linker.ts#forwardThroughBarrels@9c2f4c4afe5a
    fn forward_through_barrels(self, files: &mut FileSet, importer: FileId) -> Res<()> {
        let model = self.run.model();
        let mut from = 0;
        for _ in 0..MOST_BARRELS {
            let to = files.len();
            for at in from..to {
                let (file, ()) = files.rows()[at];
                let barrel = self.run.analysis(file);
                // The code of a module that stands outside functions is one of a name in angle brackets.
                let declares = |name| !self.run.text(name).starts_with('<');
                if !barrel.classes.is_empty() || barrel.functions.of(model).iter().any(|function| declares(function.name)) {
                    continue;
                }
                for import in barrel.imports.of(model) {
                    self.files_of(import, file)?.into_iter().filter(|target| *target != importer).for_each(|target| files.set(target, ()));
                }
            }
            from = to;
        }
        Ok(())
    }

    /// Whether the file imports the other one by its path, by its package or by the package of its sub-project.
    // port: src/core/symbol-linker.ts#importsFile@b5df1ed013b8
    pub(crate) fn imports_file(self, file: FileId, other: FileId) -> Res<bool> {
        if self.imported_files_of(file)?.contains(other) || self.package_scope_of(file)?.contains(other) {
            return Ok(true);
        }
        Ok(self.imported_projects_of(file)?.contains(&project_of(self.run, other)))
    }

    /// The file and all that it includes, directly or not, in the order they are found. Made once for a file.
    // port: src/core/symbol-linker.ts#includeClosure@4407a88b6501
    pub(crate) fn include_closure(self, file: FileId) -> Res<&'r FileSet> {
        self.caches.visible.include_closure.of_or_try(self.run, file, || {
            let mut seen = FileSet::default();
            seen.set(file, ());
            let mut at = 0;
            while at < seen.len() && seen.len() < MOST_INCLUDES {
                let (next, ()) = seen.rows()[at];
                self.imported_files(next)?.iter().for_each(|included| seen.set(*included, ()));
                at += 1;
            }
            Ok(seen)
        })
    }
}
