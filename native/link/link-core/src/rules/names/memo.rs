//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::basics::type_hierarchy::ProjectTypes;
use crate::calls::{InScopeBinding, ResolvedType};
use crate::name_set::NameSet;
use crate::{Place, Point};
use link_api::{Cached, PerFile, Text};
use model::{ClassInfo, FileId, Id, Str};
use std::cell::OnceCell;
use std::rc::Rc;

/// The key of `scopedName`. What a name is hangs on the line of the call only where the file says so; elsewhere the line
/// is left out, so that the calls of a function share the answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct ScopedNameKey {
    pub place: Place,
    pub name: Text,
    pub depth: u32,
    /// The question wants the types of the branches too.
    pub branches: bool,
    /// The name is the head of a call on a member of the caller itself.
    pub is_tail_head: bool,
    pub line: Option<u32>,
    /// The line and the column of the overload that the call is in, where the file has several functions of the name.
    pub holder: Option<(u32, Option<u32>)>,
}

/// What `scopedName` answered: the point, and what it put into the list of branches.
#[derive(Clone, Debug, Default)]
pub(super) struct ScopedName {
    pub point: Option<Point>,
    /// None where it put nothing in.
    pub branches: Option<Rc<[Point]>>,
}

/// The key of `typeRefFor`. Kept is only what was found without asking for the namespaces around the reader.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct TypeRefKey {
    pub type_name: Text,
    pub file: FileId,
    pub project: Text,
    /// Empty where nothing else is written than the name.
    pub written: Text,
    /// How many modules are around the line, where the text is a path; else 0.
    pub depth: u32,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `inScopeModuleBindings`, by the file and the name as the language folds it.
    pub(super) in_scope_bindings: Cached<(FileId, Text), Rc<[InScopeBinding]>>,
    /// What the files export as variables outside of every function, as the language of each folds the name.
    pub(super) exported_bindings: OnceCell<NameSet>,
    /// `scopedName`.
    pub(super) scoped_names: Cached<ScopedNameKey, ScopedName>,
    /// `typeRefFor`.
    pub(super) type_refs: Cached<TypeRefKey, Option<ResolvedType>>,
    /// `typeParameterNamesOf`.
    pub(super) type_parameters: PerFile<Rc<NameSet>>,
    /// `namespaceScope`: what the imports that a file sees take the names of.
    pub(super) usings: PerFile<Rc<[Text]>>,
    /// `inheritedFieldType`.
    pub(super) inherited_fields: Cached<(Id<ClassInfo>, FileId, Text), Option<Str>>,
    /// `typeHierarchyOf`.
    pub(crate) type_hierarchy: OnceCell<ProjectTypes>,
}
