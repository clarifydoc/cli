//! What a file sees of the others: the files it imports and includes, and what is private to one.

pub(crate) mod classes;
pub(crate) mod files;
pub(crate) mod packages;

use crate::groups::Groups;
use crate::tables::FileSet;
use link_api::{Cached, PerFile, Run, Text};
use model::{ClassInfo, FileId, Id};
pub(crate) use packages::project_of;
use packages::PackageFiles;
use std::cell::OnceCell;
use std::rc::Rc;

/// What the questions of this part have found out.
pub struct Cache {
    /// `memos.classParts`
    class_parts: PerFile<Groups<Id<ClassInfo>>>,
    /// `memos.importedFiles`
    imported_files: PerFile<Box<[FileId]>>,
    /// `ctx.importedFilesCache`
    imported_files_of: PerFile<Rc<FileSet>>,
    /// `ctx.importedProjectsCache`
    imported_projects: PerFile<Box<[Text]>>,
    /// `memos.includeClosure`
    include_closure: PerFile<FileSet>,
    /// `ctx.packageFiles`
    package_files: OnceCell<PackageFiles>,
    /// `memos.packageDirFiles`
    package_dir_files: Cached<(Option<Text>, Text), Rc<Vec<FileId>>>,
    /// `ctx.packageImportsCache`
    package_imports: Cached<(Text, Option<FileId>), Rc<FileSet>>,
    /// `ctx.packageScopeCache`
    package_scope: PerFile<FileSet>,
    /// `ctx.packageTestMemo`
    package_test: PerFile<bool>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache {
            class_parts: PerFile::new(files),
            imported_files: PerFile::new(files),
            imported_files_of: PerFile::new(files),
            imported_projects: PerFile::new(files),
            include_closure: PerFile::new(files),
            package_files: OnceCell::new(),
            package_dir_files: Cached::default(),
            package_imports: Cached::default(),
            package_scope: PerFile::new(files),
            package_test: PerFile::new(files),
        }
    }
}

#[cfg(test)]
mod tests;
