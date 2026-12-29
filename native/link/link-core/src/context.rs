use crate::tables::{ClassAt, ClassFiles, OwnerFunctions, OwnerIndex, Tables, TypeRef};
use crate::{basics, calls, catalogs, classes, contracts, flow, imports, lookup, members, packages, routes, rules, scopes, shape, tail, type_files, visible};
use link_api::{Asked, CallHooks, NotAnswered, PerFile, Run};
use link_shared::FilePathMap;
use model::{ClassInfo, FileId, Id};

/// Why a question has no answer. It is never "no link": who asked leaves the call to the TypeScript.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// Code that is not ported starts here: the file of the TypeScript and the line.
    Outside(Line),
    /// A function of a language is not ported.
    NotAnswered(NotAnswered),
}

/// A line of `src/core/`: `("symbol-linker", 14475)`.
pub type Line = (&'static str, u32);

impl From<NotAnswered> for Stop {
    fn from(question: NotAnswered) -> Self {
        Stop::NotAnswered(question)
    }
}

pub type Res<T> = Result<T, Stop>;

/// Ends the question: what stands at this line of `symbol-linker.ts` (or of the file that is named) is not ported.
#[macro_export]
macro_rules! outside {
    ($line:literal) => {
        outside!("symbol-linker", $line)
    };
    ($file:literal, $line:literal) => {
        return Err($crate::Stop::Outside(($file, $line)))
    };
}

/// The same where a test is true that was never true so far.
#[macro_export]
macro_rules! never {
    ($test:expr, $line:literal) => {
        if $test {
            outside!($line)
        }
    };
    ($test:expr, $file:literal, $line:literal) => {
        if $test {
            outside!($file, $line)
        }
    };
}

/// `T | null | undefined`, where who asks tells the two apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Told<T> {
    Is(T),
    /// `null`: it is known that there is none.
    Nothing,
    /// `undefined`: the rule has no word on it, another one decides.
    Unsaid,
}

impl<T> Told<T> {
    /// The answer of a rule that knows of all there are.
    pub(crate) fn or_nothing(found: Option<T>) -> Self {
        found.map_or(Told::Nothing, Told::Is)
    }

    /// The answer of a rule that leaves what it does not find to another one.
    pub(crate) fn or_unsaid(found: Option<T>) -> Self {
        found.map_or(Told::Unsaid, Told::Is)
    }

    /// The answer, for a rule that goes on in one way where there is none. Not where `Nothing` ends a rule and `Unsaid` does not.
    pub(crate) fn known(self) -> Option<T> {
        match self {
            Told::Is(found) => Some(found),
            Told::Nothing | Told::Unsaid => None,
        }
    }

    /// The same word on something that is made of the answer.
    pub(crate) fn map<U>(self, of: impl FnOnce(T) -> U) -> Told<U> {
        match self {
            Told::Is(found) => Told::Is(of(found)),
            Told::Nothing => Told::Nothing,
            Told::Unsaid => Told::Unsaid,
        }
    }

    /// The same, or what another rule says where this one has no word on it.
    pub(crate) fn or(self, other: impl FnOnce() -> Self) -> Self {
        if let Told::Unsaid = self {
            other()
        } else {
            self
        }
    }
}

/// The classes that a rule looks a name up in. `buildMemberTypes` runs before the tables of them are made and brings an
/// index of its own: fewer files for a name, and the last class of a name in a file.
#[derive(Clone, Copy)]
pub struct ClassIndex<'r> {
    pub files: &'r ClassFiles,
    pub at: &'r ClassAt,
}

impl<'r> ClassIndex<'r> {
    /// The tables of the run.
    pub fn of(cx: Cx<'r, '_>) -> Self {
        ClassIndex { files: &cx.tables.class_files, at: &cx.tables.class_at }
    }
}

/// Whether a rule reads the imports that a build file gives every file of its sub-project. One place of `linkFiles` asks
/// without them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectWide {
    Read,
    Ignored,
}

/// What every function of the linker is given (`ctx`). None of it changes but for the caches, and each of those holds a
/// function of the facts and the tables: it may be empty at any time.
#[derive(Clone, Copy)]
pub struct Cx<'r, 'm> {
    pub run: &'r Run<'m>,
    pub paths: &'r FilePathMap<'r, 'm>,
    pub tables: &'r Tables,
    pub caches: &'r Caches,
}

impl<'m> Cx<'_, 'm> {
    /// A hook of the calls of the file's language, or nothing where that has no such rule.
    pub(crate) fn call_hook<H>(self, file: FileId, hook: impl FnOnce(Asked<CallHooks>) -> Result<Option<H>, NotAnswered>) -> Res<Option<H>> {
        Ok(self.run.call_hook(self.run.language_of(file), hook)?)
    }

    /// The class that the file means by the name.
    pub(crate) fn class_of(self, class: TypeRef) -> Option<Id<ClassInfo>> {
        self.tables.class_at.get(class.file, class.name).copied()
    }

    /// Its record.
    pub(crate) fn class_info(self, class: TypeRef) -> Option<&'m ClassInfo> {
        self.class_of(class).map(|class| class.of(self.run.model()))
    }
}

/// What the questions of a run have found out so far, by the part that asks. No borrow of a cell may be held over a call
/// of another ported function.
///
/// One value serves the making of the tables and the main loop after it. That is sound because an answer never rests on a
/// table that changes behind it:
///
/// - Every table is made once, by one step of [`Building`](crate::Building), and a step runs only where the tables that it
///   reads are made. So nothing asks a table that is still empty for want of its builder.
/// - Three things change after that: the class catalog, which is empty while it is made and `addsToDeclared` asks; the
///   points, which `typeMembersInScope` and `typeOwnNestedMembers` change; and the sites of invoked values with the ids of
///   line twins, which are made last. Nothing that the builders ask reads them but those two steps, from the list that they
///   are given. An answer that rests on one of the three is kept only by a question that the main loop alone asks.
///
/// Each part has its own field, and what it holds is that part's affair.
#[derive(Default)]
pub struct Caches {
    /// What is known while the calls are linked.
    pub calls: calls::Calls,
    /// The owner paths of a file. The symbol index asks, the twins of another number of type parameters, and the members.
    pub(crate) owner_indexes: PerFile<OwnerIndex>,
    /// The final ids of the functions of a file, which the steps behind the loop ask.
    pub(crate) owner_functions: PerFile<OwnerFunctions>,
    pub(crate) rules: rules::Caches,
    pub(crate) basics: basics::Cache,
    pub(crate) shape: shape::Cache,
    pub(crate) scopes: scopes::Cache,
    pub(crate) classes: classes::Cache,
    pub(crate) imports: imports::Cache,
    pub packages: packages::Cache,
    pub catalogs: catalogs::Cache,
    pub contracts: contracts::Cache,
    pub lookup: lookup::Cache,
    pub members: members::Cache,
    pub type_files: type_files::Cache,
    pub visible: visible::Cache,
    pub flow: flow::Cache,
    pub(crate) routes: routes::Cache,
    /// What the steps behind the loop ask more than once.
    pub(crate) tail: tail::Cache,
}
