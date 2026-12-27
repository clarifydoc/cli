//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use super::through_namespace::Reexports;
use crate::classes::Hit;
use crate::groups::Groups;
use crate::name_set::NameSet;
use crate::tables::InFile;
use crate::FileSet;
use link_api::{Cached, NumberMap, PerFile, Run, Text};
use model::{ClassInfo, FileId, FunctionInfo, Language};
use std::cell::OnceCell;
use std::rc::Rc;

/// The top-level names of a declared package, each with the files that declare it (`PackageMembers`).
pub(super) struct PackageMembers {
    pub functions: Groups<InFile<FunctionInfo>>,
    pub classes: Groups<InFile<ClassInfo>>,
    /// The values that its files share with the whole package.
    pub values: NameSet,
}

/// What every declared package holds (`PackageIndex`).
pub(super) struct PackageIndex {
    /// By the family of the language and the name of the package.
    pub packages: NumberMap<(Text, Text), PackageMembers>,
    /// The family and the name of each class, and of each member of one that is a value.
    pub member_names: NumberMap<(Text, Text), ()>,
}

pub(crate) struct Cache {
    /// `facadeMember`: the files of the class that a facade stands for.
    pub(super) facade_files: OnceCell<NumberMap<Text, Vec<FileId>>>,
    /// `loadsThroughTests`, in the order they are met.
    pub(super) loads_through_tests: PerFile<FileSet>,
    /// `productionNamespaces`.
    pub(super) production_namespaces: Cached<Language, Rc<NameSet>>,
    /// `writtenIncludes`.
    pub(super) written_includes: Cached<FileId, Rc<NameSet>>,
    /// `packageSegments`: the names of every declared package behind its first.
    pub(super) package_segments: OnceCell<NameSet>,
    /// `nestedTypeLeaves`.
    pub(super) nested_type_leaves: OnceCell<NameSet>,
    /// `packageIndex`.
    pub(super) package_index: OnceCell<PackageIndex>,
    /// `namespaceHeadMember`, by the file of the caller and the path as it writes it.
    pub(super) namespace_head: Cached<(FileId, Text), Option<Hit>>,
    /// `packageClassFiles`: by the name of a class every file that declares it and is of a package.
    pub(super) packaged_classes: OnceCell<Groups<FileId>>,
    /// `reexportedNames`.
    pub(super) reexports: OnceCell<Reexports>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache {
            facade_files: OnceCell::default(),
            loads_through_tests: PerFile::new(files),
            production_namespaces: Cached::default(),
            written_includes: Cached::default(),
            package_segments: OnceCell::default(),
            nested_type_leaves: OnceCell::default(),
            package_index: OnceCell::default(),
            namespace_head: Cached::default(),
            packaged_classes: OnceCell::default(),
            reexports: OnceCell::default(),
        }
    }
}
