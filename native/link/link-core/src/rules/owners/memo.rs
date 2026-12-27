//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::classes::Hit;
use crate::imports::Defined;
use crate::name_set::NameSet;
use crate::tables::{InFile, TypeRef};
use link_api::{Cached, NumberMap, PerFile, Run, Text};
use model::{ClassInfo, FileId, Id, Language, MacroInfo, ProjectGlobal};
use std::cell::OnceCell;
use std::rc::Rc;

/// The macros of a name with the files that define them.
pub(super) type Macros = NumberMap<Text, Vec<InFile<MacroInfo>>>;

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
    pub open: NumberMap<Text, ()>,
    /// The members that a statement gives a class from outside.
    pub given: NumberMap<Text, NameSet>,
    /// The other names that a module binds the class to.
    pub rebound: NumberMap<Text, NameSet>,
}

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
    pub(super) includers_members: Cached<(Text, Text), Option<Hit>>,
    /// `supertypeNames`.
    pub(super) supertype_names: OnceCell<SupertypeNames>,
    /// `embeddedTypeRef`, by the file and the type as the field states it.
    pub(super) embedded_types: Cached<(FileId, Text), Option<TypeRef>>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache {
            injecting_classes: OnceCell::default(),
            macro_names: OnceCell::default(),
            macro_reach: PerFile::new(files),
            project_globals: OnceCell::default(),
            root_namespaces: Cached::default(),
            same_package: OnceCell::default(),
            classes_in_sight: PerFile::new(files),
            directory_functions: Cached::default(),
            includers_members: Cached::default(),
            supertype_names: OnceCell::default(),
            embedded_types: Cached::default(),
        }
    }
}
