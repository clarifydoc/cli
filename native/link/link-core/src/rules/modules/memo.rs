//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use super::declared_modules::Reexports;
use crate::groups::Groups;
use crate::imports::Defined;
use crate::name_set::NameSet;
use crate::tables::{InFile, TypeRef};
use link_api::{Cached, NumberMap, PerFile, Text};
use model::{CallInfo, FileId, Id, Language, NamespaceAliasInfo};
use std::cell::OnceCell;
use std::rc::Rc;

/// The calls of one caller that write a name.
pub(super) type Calls = Rc<[Id<CallInfo>]>;

/// The key of `moduleMembers`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct MembersOf {
    pub file: FileId,
    pub from: FileId,
    pub module: Text,
    pub name: Text,
}

/// What a module leads to for the files that ask it, whatever name they look for there. Each part is found when a name first gets
/// so far: a later part may not be ported where an earlier one answers.
#[derive(Default)]
pub(super) struct ModulePlaces {
    /// The last part of its path.
    pub type_name: OnceCell<Text>,
    /// The file that it names.
    pub named: OnceCell<Option<FileId>>,
    /// The class that it is, in the one file that declares it.
    pub typed: OnceCell<Option<TypeRef>>,
    /// The one file of the class around it that declares it there.
    pub outer: OnceCell<Option<FileId>>,
    /// The files of the directory that it names.
    pub directory: OnceCell<Box<[FileId]>>,
}

/// The key of `declaredMayHold`: `owner` is the class of the member, not the member.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct MayHold {
    pub file: FileId,
    pub declared: Text,
    pub owner: Text,
}

/// The names of a file's functions (`functionNameIndex`).
pub(crate) struct FunctionNames {
    pub count: u32,
    pub names: NameSet,
    /// What stands before the first point of a name that has one.
    pub prefixes: NameSet,
}

/// The functions that a namespace lookup finds, by their full name as `namespaceKey` folds it.
#[derive(Default)]
pub(super) struct NamespacedFunctions {
    pub shared: NumberMap<(Language, Text), Vec<Defined>>,
    /// Those that a file keeps to itself (`fileLocalFunctions`).
    pub of_file: NumberMap<(FileId, Text), Vec<Defined>>,
}

/// What the imports that a file sees say of namespaces (`namespaceImports`).
#[derive(Default)]
pub(crate) struct NamespaceImports {
    /// Those that a directive opens, as it writes them.
    pub opened: Vec<Text>,
    /// The path that a declaration brings a name by, and the namespace that the declaration stands in.
    pub declared: NumberMap<Text, (Text, Option<Text>)>,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `crateProjectsOf`.
    pub(super) crate_projects: PerFile<NameSet>,
    /// `getterNames`.
    pub(super) getter_names: OnceCell<NameSet>,
    /// `callableNames`.
    pub(super) callable_names: OnceCell<NameSet>,
    /// `importedStemsOf`.
    pub(super) imported_stems: PerFile<NameSet>,
    /// `projectStemsOf`, by the sub-project.
    pub(super) project_stems: Cached<Text, Rc<NameSet>>,
    /// `declaredMayHold`.
    pub(super) declared_may_hold: Cached<MayHold, bool>,
    /// `aliasedQualifier`: the aliases of the files that a file includes, by their name.
    pub(super) included_aliases: PerFile<Groups<InFile<NamespaceAliasInfo>>>,
    /// `declaredModuleOf`: the module that a build file declares in a directory; empty where two disagree.
    pub(super) module_dirs: OnceCell<NumberMap<Text, Text>>,
    /// `moduleReexports`.
    pub(super) reexported_modules: OnceCell<Reexports>,
    /// `moduleMembersUncached`: by the file that asks, the one whose import it is, and the module.
    pub(super) module_places: Cached<(FileId, FileId, Text), Rc<ModulePlaces>>,
    /// `moduleMembers`.
    pub(super) module_members: Cached<MembersOf, Option<Rc<[Defined]>>>,
    /// `namesModuleFile`, by the sub-project and the language.
    pub(super) module_stems: Cached<(Text, Language), Rc<NameSet>>,
    /// `aliasedQualifier`: whether any file declares an alias of a namespace.
    pub(super) namespace_aliases_seen: OnceCell<bool>,
    /// `aliasTarget`.
    pub(super) alias_targets: Cached<Id<NamespaceAliasInfo>, Text>,
    /// `knownNamespaces`.
    pub(super) known_namespaces: Cached<Language, Rc<NameSet>>,
    /// `projectNamespaceNames`.
    pub(super) project_namespace_names: Cached<Language, Rc<NameSet>>,
    /// `functionNameIndex`.
    pub(super) function_names: PerFile<FunctionNames>,
    /// `namespacedFunction`.
    pub(super) namespaced_functions: OnceCell<NamespacedFunctions>,
    /// `namespaceImports`.
    pub(super) namespace_imports: PerFile<NamespaceImports>,
    /// `globalFunctionNames`.
    pub(super) global_function_names: Cached<Language, Rc<NameSet>>,
    /// `packageSubmodule`, by the path as it is written.
    pub(super) package_submodules: Cached<(FileId, Text), Option<FileId>>,
    /// `callsWritten`, by the first call of the list and the name.
    pub(super) calls_written: Cached<(Id<CallInfo>, Text), Calls>,
}
