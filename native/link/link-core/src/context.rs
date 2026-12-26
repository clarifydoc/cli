use crate::{classes, imports, scopes, shape, Tables};
use link_api::{NotAnswered, Run, Text};
use link_shared::FilePathMap;
use model::{CallInfo, FileId, Num};

/// Why a question has no answer. It is never "no link": who asked leaves the call to the TypeScript.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// Code that is not ported starts here: the file of the TypeScript and the line.
    Outside(Place),
    /// A function of a language is not ported.
    NotAnswered(NotAnswered),
}

/// A line of `src/core/`: `("symbol-linker", 14475)`.
pub type Place = (&'static str, u32);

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

/// What every function of the linker is given (`ctx`). None of it changes but for the caches, and each of those holds a
/// function of the facts and the tables: it may be empty at any time.
#[derive(Clone, Copy)]
pub struct Cx<'r, 'm> {
    pub run: &'r Run<'m>,
    pub paths: &'r FilePathMap<'r, 'm>,
    pub tables: &'r Tables,
    pub caches: &'r Caches,
}

/// What the questions of a run have found out so far, by the part that asks. No borrow of a cell may be held over a call
/// of another ported function.
pub struct Caches {
    pub(crate) shape: shape::Cache,
    pub(crate) scopes: scopes::Cache,
    pub(crate) classes: classes::Cache,
    pub(crate) imports: imports::Cache,
}

impl Caches {
    pub fn new(run: &Run) -> Self {
        Caches { shape: shape::Cache::new(run), scopes: scopes::Cache::new(run), classes: classes::Cache::new(run), imports: imports::Cache::new(run) }
    }
}

/// One question: what does this call in this function mean? A question inside a question is a changed copy. The TypeScript
/// keeps the line and the column in `ctx.callAt` and puts them back.
#[derive(Clone, Copy)]
pub struct Site<'m> {
    pub file: FileId,
    /// The caller, as the facts or the link spell it (`Garage.park`).
    pub symbol: Text,
    pub call: &'m CallInfo,
    /// The name to look for. The call's own, until a rule asks again under another one.
    pub name: Text,
    /// The name is read, not called.
    pub reference: bool,
}

impl<'m> Site<'m> {
    pub fn new(file: FileId, symbol: Text, call: &'m CallInfo, reference: bool) -> Self {
        Site { file, symbol, call, name: call.name.into(), reference }
    }

    /// The line of the call, for who asks about the caller itself (`ctx.callAt?.symbol === symbol`).
    pub fn line_in(&self, symbol: Text) -> Option<u32> {
        (self.symbol == symbol).then_some(self.call.line)
    }

    pub fn column(&self) -> Option<u32> {
        self.call.column.map(Num::get)
    }
}
