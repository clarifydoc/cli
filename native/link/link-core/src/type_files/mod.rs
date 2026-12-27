//! The file of a type as another file writes it: `typeFileFor` and the rules it asks.

pub(crate) mod bases;
pub(crate) mod changes;
mod find;
mod imported;
pub(crate) mod inherits;
mod lexical_names;
mod namesakes;
pub(crate) mod namespaced;
mod nested;
mod owned;
mod parts;
mod paths;
#[cfg(test)]
mod tests;
mod visible_names;

use crate::context::{ClassIndex, Told};
use crate::groups::Groups;
use crate::name_set::NameSet;
use crate::tables::TypeRef;
use crate::{Cx, Res};
use link_api::{Cached, PerFile, Run, Text};
use model::{ClassInfo, FileId, Id, Language};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// Classes of a file, in its order.
pub(crate) type Classes = Rc<[Id<ClassInfo>]>;

/// A path that a file writes, in the header of the class that is named.
type PathKey = (FileId, Option<Text>, Text);

/// Where a path of owners stands, the sub-project where one is said, and the path.
type OwnerKey = (FileId, Option<Text>, Text);

/// What the questions of this part have found out. An answer that a circle cut short is kept only by the question that the
/// circle came back to.
pub struct Cache {
    /// `memos.companionClasses`
    companions: Cached<TypeRef, Classes>,
    /// `memos.typePartsOf`
    type_parts: Cached<Id<ClassInfo>, Classes>,
    /// `memos.nestedClassMember`
    nested_members: Cached<(TypeRef, Text, bool), Option<TypeRef>>,
    /// `memos.classByPath`
    by_path: Cached<PathKey, Told<TypeRef>>,
    by_path_open: Open<PathKey>,
    /// `memos.fileLevelTypes`
    file_level_types: PerFile<NameSet>,
    /// `memos.hiddenNamesakes`
    hidden_namesakes: Cached<(FileId, Text), bool>,
    /// `memos.allNamesakes`
    all_namesakes: Cached<Text, Rc<[FileId]>>,
    /// `memos.importersByName`: the file and the place of the import among its imports.
    importers_by_name: OnceCell<Groups<(FileId, u32)>>,
    /// `memos.inheritedNames`
    inherited: Cached<Id<ClassInfo>, Rc<[Text]>>,
    inherited_open: Open<Id<ClassInfo>>,
    /// `memos.typeFile`
    type_file: Cached<(Text, FileId, Text, Text), Option<FileId>>,
    /// `memos.ownerPathType`: the path stands behind what qualifies it.
    owner_paths: Cached<OwnerKey, Option<TypeRef>>,
    owner_paths_open: Open<OwnerKey>,
    /// `memos.bareNameVisible`
    bare_name_visible: Cached<(FileId, FileId, Text, Text), bool>,
    /// `ctx.autoImportProjects`
    auto_import_projects: OnceCell<NameSet>,
    /// `memos.namespacedByLeaf`
    namespaced_by_leaf: OnceCell<Groups<Text>>,
    /// `ctx.typePathsByLeaf`
    paths_by_leaf: OnceCell<Groups<Text>>,
    /// `memos.lexicalBases`: the class whose base it is, and the base as it writes it.
    lexical_bases: Cached<(FileId, Text, Text), Option<TypeRef>>,
    /// `memos.openedPaths`, the inherited ones.
    inherited_paths: PerFile<NameSet>,
    /// `memos.inlineNamespaces`
    inline_namespaces: Cached<Language, Rc<NameSet>>,
    /// `memos.pathReaches`
    path_reaches: Cached<(FileId, Text), Rc<[FileId]>>,
    /// `memos.passedOn`
    passed_on: Cached<(FileId, Text, Text), Rc<[FileId]>>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache {
            companions: Cached::default(),
            type_parts: Cached::default(),
            nested_members: Cached::default(),
            by_path: Cached::default(),
            by_path_open: Open::default(),
            file_level_types: PerFile::new(run.files().len()),
            hidden_namesakes: Cached::default(),
            all_namesakes: Cached::default(),
            importers_by_name: OnceCell::new(),
            inherited: Cached::default(),
            inherited_open: Open::default(),
            type_file: Cached::default(),
            owner_paths: Cached::default(),
            owner_paths_open: Open::default(),
            bare_name_visible: Cached::default(),
            auto_import_projects: OnceCell::new(),
            namespaced_by_leaf: OnceCell::new(),
            paths_by_leaf: OnceCell::new(),
            lexical_bases: Cached::default(),
            inherited_paths: PerFile::new(run.files().len()),
            inline_namespaces: Cached::default(),
            path_reaches: Cached::default(),
            passed_on: Cached::default(),
        }
    }
}

/// The questions that are being answered. The guard against a circle is never an answer that is kept.
struct Open<K>(RefCell<Vec<K>>);

impl<K> Default for Open<K> {
    fn default() -> Self {
        Open(RefCell::default())
    }
}

impl<K: PartialEq> Open<K> {
    /// Whether the question is being answered.
    fn asks(&self, key: &K) -> bool {
        self.0.borrow().contains(key)
    }

    /// The answer, or `None` where the same question is asked inside its own answer.
    fn ask<T>(&self, key: K, answer: impl FnOnce() -> T) -> Option<T> {
        if self.0.borrow().contains(&key) {
            return None;
        }
        self.0.borrow_mut().push(key);
        let answer = answer();
        self.0.borrow_mut().pop();
        Some(answer)
    }
}

impl Cx<'_, '_> {
    pub(crate) fn class_of(self, class: TypeRef) -> Option<Id<ClassInfo>> {
        self.tables.class_at.get(class.file, class.name).copied()
    }

    /// Whether the file takes the name from a package or the standard library: whatever the project declares, it is that one's.
    // port: src/core/symbol-linker.ts#importedExternally@1fa314bcecc4
    pub(crate) fn imported_externally(self, file: FileId, name: Text) -> Res<bool> {
        let binding = self.import_binding(file, name, |import| self.run.specifiers(import).has(name))?;
        binding.map_or(Ok(false), |import| self.external_import(file, self.run.text(import.source)))
    }

    /// Whether the type that the file names is a library's (`importedLibraryClassIn`). `written` is the name the file writes for
    /// it, where that is another one.
    // port: src/core/symbol-linker.ts#importedLibraryClassIn@2e49418421db
    pub(crate) fn imported_library_class(self, file: FileId, name: Text, written: Option<Text>) -> Res<bool> {
        self.is_library_class(file, name, written.unwrap_or(name), ClassIndex::of(self))
    }

    /// The file of the one class of the name in the sub-project or in the language family, the closest of several.
    // port: src/core/symbol-linker.ts#locateClass@383579edd347
    pub(crate) fn locate_class(self, name: Text, near: FileId, project: Text) -> Res<Option<FileId>> {
        if self.imported_externally(near, name)? {
            return Ok(None);
        }
        self.type_file_for(name, near, project, name)
    }
}
