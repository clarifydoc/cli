//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use super::includers::{MixedInto, ModuleKey, Taker};
use crate::classes::Hit;
use crate::imports::Defined;
use crate::name_set::NameSet;
use crate::tables::{InFile, TypeRef};
use link_api::{Cached, NumberMap, NumberSet, PerFile, Text};
use model::{ClassInfo, FileId, FunctionInfo, Id, Language, MacroInfo, ProjectGlobal};
use std::cell::OnceCell;
use std::rc::Rc;

/// The macros of a name with the files that define them.
pub(super) type Macros = NumberMap<Text, Vec<InFile<MacroInfo>>>;

/// The programs of a family that others may start, by the name as the language folds it.
pub(super) type Programs = NumberMap<Text, Vec<InFile<FunctionInfo>>>;

/// The key of a procedure that is in scope everywhere: its sub-project, its language, and the name as the language folds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct GlobalKey {
    pub project: Text,
    pub language: Language,
    pub name: Text,
}

/// The classes that are written as each other's supertypes, by their names over the whole project (`supertypeNames`).
#[derive(Default)]
pub(crate) struct SupertypeNames {
    pub up: NumberMap<Text, NameSet>,
    pub down: NumberMap<Text, NameSet>,
    /// Those whose members are open to anyone.
    pub open: NumberSet<Text>,
    /// The members that a statement gives a class from outside.
    pub given: NumberMap<Text, NameSet>,
    /// The other names that a module binds the class to.
    pub rebound: NumberMap<Text, NameSet>,
}

/// The bases that the classes of one file write and that bear the name of another class of the file (`NamesakeBases`).
pub(super) struct NamesakeBases {
    pub up: NumberMap<Text, NameSet>,
    pub down: NumberMap<Text, NameSet>,
    /// Those that are not the file's own class of the name.
    pub foreign: NumberMap<Text, NameSet>,
}

/// The classes of a file that declare one member name, with what is asked of all of them (`MemberHolders`). The two answers
/// belong to who asks whether a call names no member of the others (`namesNoMemberOf`).
#[derive(Default)]
pub(crate) struct MemberHolders {
    /// Each class once, in the order of the file.
    pub classes: Vec<Id<ClassInfo>>,
    /// Whether a bare name reaches one of them from outside of its class.
    pub by_bare_name: OnceCell<bool>,
    /// By the number of arguments, whether one of them may take as many.
    pub fits: Cached<u32, bool>,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `injectedMember`: the classes of a file that others inject.
    pub(super) injecting_classes: OnceCell<NumberMap<FileId, Vec<Id<ClassInfo>>>>,
    /// `macroDefinition`: the names of all macros. It is asked before [`macro_reach`](Self::macro_reach) is made.
    pub(super) macro_names: OnceCell<NameSet>,
    /// `macroDefinition`: the macros that a file sees, those of its own first and then by how far away the include is.
    pub(super) macro_reach: PerFile<Vec<Macros>>,
    /// `projectGlobalMember`.
    pub(super) project_globals: OnceCell<NumberMap<GlobalKey, Vec<InFile<ProjectGlobal>>>>,
    /// `rootNamespaces`, by the sub-project.
    pub(super) root_namespaces: Cached<Text, Rc<[Text]>>,
    /// `samePackageFiles`, by the sub-project, the language and the package.
    pub(super) same_package: OnceCell<NumberMap<(Text, Language, Text), Vec<FileId>>>,
    /// `classInSight`.
    pub(super) classes_in_sight: PerFile<NameSet>,
    /// `directoryFunction`.
    pub(super) directory_functions: Cached<(FileId, Text), Option<Defined>>,
    /// `includersMember`, by the module and the method.
    pub(super) includers_members: Cached<(ModuleKey, Text), Option<Hit>>,
    /// `mixedIntoOf`, and `ranOn` by the module.
    pub(super) mixed_into: OnceCell<MixedInto>,
    pub(super) runs_on: Cached<ModuleKey, Rc<[Taker]>>,
    /// `supertypeNames`.
    pub(super) supertype_names: OnceCell<SupertypeNames>,
    /// `classFamily` and `ancestorNames`, by the last name of the class.
    pub(super) class_families: Cached<Text, Rc<NameSet>>,
    pub(super) ancestor_names: Cached<Text, Rc<NameSet>>,
    /// `namesakeBases`.
    pub(super) namesake_bases: PerFile<Option<NamesakeBases>>,
    /// `holdersOf`, by the name of the member. A name that no class of the file has shares the empty one.
    pub(super) member_holders: PerFile<NumberMap<Text, MemberHolders>>,
    pub(super) no_member_holders: MemberHolders,
    /// `seenTogether`: whether the one file is seen together with the other.
    pub(super) seen_together: Cached<(FileId, FileId), bool>,
    /// `importersAbove`: the files that import a file, in the order of the files.
    pub(super) direct_importers: OnceCell<NumberMap<FileId, Vec<FileId>>>,
    /// `includedDefinition`, by the file and the name.
    pub(super) included_definition: Cached<(FileId, Text), Option<Defined>>,
    /// `includedByLinks`: what the name means in the files that copy a file.
    pub(super) included_by: Cached<(FileId, Text), Rc<[Hit]>>,
    /// `includersOf`: the files that copy a file, in the order of the files.
    pub(super) includers: OnceCell<NumberMap<FileId, Vec<FileId>>>,
    /// `definitionsBeside`: the files by their name without its ending.
    pub(super) files_by_stem: OnceCell<NumberMap<Text, Vec<FileId>>>,
    /// `entryPrograms`, by the family.
    pub(super) entry_programs: Cached<Text, Rc<Programs>>,
    /// `prependeeTarget`: the classes that put a module before themselves, by its name as they write it.
    pub(super) prepended_by: OnceCell<NumberMap<Text, Vec<InFile<ClassInfo>>>>,
    /// `embeddedTypeRef`, by the file and the type as the field states it.
    pub(super) embedded_types: Cached<(FileId, Text), Option<TypeRef>>,
}
