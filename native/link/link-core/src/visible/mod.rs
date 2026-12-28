//! What a file sees of the others: the files it imports and includes, and what is private to one.

pub(crate) mod classes;
pub(crate) mod files;
pub(crate) mod packages;

use crate::groups::Groups;
use crate::tables::FileSet;
use link_api::{Cached, PerFile, Text};
use model::{ClassInfo, FileId, Id};
pub(crate) use packages::project_of;
use packages::PackageFiles;
use std::cell::OnceCell;
use std::rc::Rc;

/// What the questions of this part have found out.
#[derive(Default)]
pub struct Cache {
    /// `memos.classParts`
    class_parts: PerFile<Groups<Id<ClassInfo>>>,
    /// `memos.importedFiles`
    imported_files: PerFile<Box<[FileId]>>,
    /// `ctx.importedFilesCache`
    imported_files_of: PerFile<Rc<FileSet>>,
    /// `ctx.filesByName`
    files_by_name: OnceCell<Groups<FileId>>,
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

#[cfg(test)]
mod tests;
