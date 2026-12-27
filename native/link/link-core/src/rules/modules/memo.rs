//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use super::declared_modules::Reexports;
use crate::groups::Groups;
use crate::imports::Defined;
use crate::name_set::NameSet;
use crate::tables::InFile;
use link_api::{Cached, NumberMap, PerFile, Run, Text};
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

/// The functions that stand in a namespace, by their full name as `namespaceKey` folds it.
pub(super) struct NamespacedFunctions {
    pub shared: NumberMap<(Language, Text), Vec<Defined>>,
    /// Those that a file keeps to itself (`fileLocalFunctions`).
    pub of_file: NumberMap<(FileId, Text), Vec<Defined>>,
}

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
    /// `moduleMembers`.
    pub(super) module_members: Cached<MembersOf, Rc<[Defined]>>,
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
    /// `namespacedFunction` makes it before it answers anything. `outOfLineNamespaceMember` and `importedNamespacedFunction` ask
    /// that first and then read what is there. It is not ported, so both stop at it.
    pub(super) namespaced_functions: OnceCell<NamespacedFunctions>,
    /// `callsWritten`, by the first call of the list and the name.
    pub(super) calls_written: Cached<(Id<CallInfo>, Text), Calls>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache {
            crate_projects: PerFile::new(files),
            getter_names: OnceCell::default(),
            callable_names: OnceCell::default(),
            imported_stems: PerFile::new(files),
            project_stems: Cached::default(),
            declared_may_hold: Cached::default(),
            included_aliases: PerFile::new(files),
            module_dirs: OnceCell::default(),
            reexported_modules: OnceCell::default(),
            module_members: Cached::default(),
            module_stems: Cached::default(),
            namespace_aliases_seen: OnceCell::default(),
            alias_targets: Cached::default(),
            known_namespaces: Cached::default(),
            project_namespace_names: Cached::default(),
            function_names: PerFile::new(files),
            namespaced_functions: OnceCell::default(),
            calls_written: Cached::default(),
        }
    }
}
