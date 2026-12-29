//! What is known while the calls of a run are linked, beside the tables and the answers that are kept: the row that a
//! question is asked for, the questions that are open, and the links that one call makes beside its own.
//!
//! Every value here is changed through a guard of [`guards`], which puts the old one back. What the run collects (`extra`,
//! `attribute_writes`, `settled_twins`) only grows.

mod changed;
mod copies;
mod frame;
mod given;
pub(crate) mod guards;
mod made;
mod place;
mod route;
mod shell;
mod site;
mod values;

pub use frame::{link_files, Looped};
pub(crate) use frame::{link_files_by, FileStart};
pub(crate) use given::{
    BareClass, Chain, DeclaredType, FactoryBinding, FitDef, InScopeBinding, NamespaceCall, NestedType, PathOwner, Receiver, ResolvedType, TypePart, Via,
    Written,
};
pub use guards::InFlight;
pub use place::Place;
pub use site::{Dropped, Site};
pub use values::{Entry, Fit, Initializer, Literals, Segment};

use crate::Link;
use link_api::{NumberMap, Run, Text};
use model::recording::Caller;
use model::{CallInfo, Confidence, FileAnalysis, FileId, Id, List, Num};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

/// What a question leaves for those inside it, and the loop for the steps after it. No borrow of a cell may be held over a
/// call of another ported function.
#[derive(Default)]
pub struct Calls {
    /// The row that is asked for (`ctx.callAt`). Not always that of the [`Site`]: whoever types what a function gives sets
    /// the row of the function, and who asks far below has no site.
    pub call_at: Cell<Option<CallAt>>,
    /// The head of a call that is a member of the caller itself (`ctx.tailHead`).
    pub tail_head: Cell<Option<Text>>,
    /// The line whose receiver is typed (`ctx.chainSite`).
    pub chain_site: Cell<Option<ChainSite>>,
    /// The file that the receiver's type is written in, where the call takes it from another function (`ctx.receiverWrittenIn`).
    pub receiver_written_in: Cell<Option<FileId>>,
    /// The links that calls make beside their own (`ctx.extraLinks`). They stay where the call then has no link.
    pub extra: RefCell<Vec<Made>>,
    /// The members that `x.name = …` writes; none where nobody wants them (`ctx.attributeWrites`).
    pub attribute_writes: RefCell<Option<Vec<AttributeWrite>>>,
    /// The calls that said themselves which of two classes of one name they mean (`ctx.settledTwins`).
    pub settled_twins: RefCell<NumberMap<TwinKey, ()>>,
    /// The definitions that are changed for one call.
    pub(crate) changed: changed::Changed,
    /// What [`Link::via_usage`] counts.
    usages: Kept<Rc<[Usage]>>,
    /// What [`Link::type_args`] counts.
    type_arguments: Kept<Rc<[Option<Text>]>>,
    /// What [`Link::call_columns`] counts.
    columns: RefCell<Vec<Rc<[u32]>>>,
    /// What [`Link::also_at`] counts.
    also_at: RefCell<Vec<Vec<AlsoCall>>>,

    /// The calls of a map of functions that are being resolved: one that leads back to itself names no function.
    pub map_calls_in_flight: InFlight<MapCall>,
    /// The calls that are resolved to type a value: `db = db.engine()` would type `db` by itself.
    pub resolving_package_calls: InFlight<PackageCall>,
    /// The functions whose value is being typed. How many there are is the depth, which is capped.
    pub typing_results: InFlight<ResultOf>,
    /// The bindings whose initializer is being typed: `x = y.make()` beside `y = x.make()`.
    pub resolving_bindings: InFlight<BindingOf>,
}

impl Calls {
    /// The line of the row that is asked for, where that stands in the file: a line says nothing of another file's scopes. Not
    /// for the places where the TypeScript reads the line without a look at the file, nor for those that hold more against it.
    pub(crate) fn line_in(&self, file: FileId) -> Option<u32> {
        self.call_at.get().filter(|at| at.file == file).map(|at| at.line)
    }

    /// Opens the call that is resolved to type a value. `None` where it is asked inside its own answer.
    pub(crate) fn open_call(&self, call: PackageCall) -> Option<guards::Open<'_, PackageCall>> {
        guards::open(&self.resolving_package_calls, call)
    }
}

/// The row of a call (`LinkContext.callAt`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CallAt {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
    pub column: Option<u32>,
}

/// The line whose receiver is typed (`LinkContext.chainSite`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChainSite {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
}

/// `settledTwinKey`: the call and the class it means, each by its file and line.
// port: src/core/symbol-linker.ts#settledTwinKey@4bc0b2d1ed7f
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TwinKey {
    pub call: (FileId, u32),
    pub class: (FileId, u32),
}

/// A call of a map of functions: its caller and its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MapCall {
    pub file: FileId,
    pub symbol: Text,
    pub name: Text,
}

/// A call that is resolved to type a value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PackageCall {
    pub file: FileId,
    pub symbol: Text,
    pub name: Text,
    /// The TypeScript writes `name()` for a call by its name and `head.name` for the step of a chain. The two are not the
    /// same question, so a chain that begins with a call can ask for that very call.
    pub in_chain: bool,
}

/// A function whose value is being typed, by its definition.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResultOf {
    pub file: FileId,
    pub name: Text,
    pub line: u32,
}

/// A binding whose initializer is being typed: the file it is in, and what it is made from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BindingOf {
    pub file: FileId,
    pub from: Text,
}

/// Where a call lies in the facts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct CallRef {
    pub file: FileId,
    pub caller: Caller,
    /// Its number in the calls of the caller.
    pub number: u32,
}

impl CallRef {
    /// The record it stands for.
    pub fn of(self, run: &Run) -> Option<Id<CallInfo>> {
        calls_of(run, run.analysis(self.file), self.caller)?.id(self.number)
    }
}

/// The calls that a caller of the file makes, if the file has such a caller.
pub(crate) fn calls_of(run: &Run, analysis: &FileAnalysis, caller: Caller) -> Option<List<CallInfo>> {
    let model = run.model();
    Some(match caller {
        Caller::Function(at) => analysis.functions.of(model).get(at as usize)?.calls,
        Caller::Method { class, method } => analysis.classes.of(model).get(class as usize)?.methods.of(model).get(method as usize)?.calls,
        Caller::Route(at) => analysis.routes.of(model).get(at as usize)?.calls,
        Caller::DataSource(at) => analysis.data_sources.of(model).get(at as usize)?.calls,
    })
}

/// A link and the call it was made for (`ctx.callOf`). None for a link of a rule that no row stands behind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Made {
    pub link: Link,
    pub call: Option<CallRef>,
}

/// A line that writes a member of a value whose class is known (`AttributeWriteSite`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AttributeWrite {
    pub function: Text,
    pub file: FileId,
    pub line: u32,
    pub member: Text,
    pub type_name: Text,
    pub type_file: FileId,
}

/// A place that chose the entry of a record (`UsageSite`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Usage {
    pub file: FileId,
    pub line: u32,
    /// The places above `file` that a handler came through, nearest first.
    pub through: Vec<(FileId, u32)>,
}

/// A list of [`Usage`] in [`Calls::usages_of`], so that a link that has one is copied as any other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Usages(Num);

/// The types that the class of a target is used with, in [`Calls::type_arguments_of`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TypeArguments(Num);

/// The columns at which the calls of a link start, in [`Calls`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Columns(Num);

/// Another call that a link stands for, folded into it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AlsoCall {
    pub line: u32,
    pub column: Option<Num>,
    pub confidence: Option<Confidence>,
}

/// The list of [`AlsoCall`] of a link, in [`Calls`]. It is which list and not what is in it: a copy of a link has the same one,
/// and what is added to the list stands in both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AlsoAt(Num);

/// The place that the last of the kept lists has.
fn last<T>(kept: &[T]) -> Num {
    Num::new(kept.len() as u32 - 1).expect("fewer lists than numbers")
}

/// Values that links count by a number, since a link is copied and holds no list.
#[derive(Default)]
struct Kept<T>(RefCell<Vec<T>>);

impl<T: Clone> Kept<T> {
    fn keep(&self, one: T) -> Num {
        let mut kept = self.0.borrow_mut();
        kept.push(one);
        last(&kept)
    }

    fn get(&self, at: Num) -> T {
        self.0.borrow()[at.get() as usize].clone()
    }
}

impl Calls {
    /// No question is open: what they set for those inside them is put back.
    fn nothing_is_open(&self) -> bool {
        let rows = self.call_at.get().is_none() && self.tail_head.get().is_none();
        let places = self.chain_site.get().is_none() && self.receiver_written_in.get().is_none();
        let types = self.typing_results.borrow().is_empty() && self.resolving_bindings.borrow().is_empty();
        rows && places && types && self.map_calls_in_flight.borrow().is_empty() && self.resolving_package_calls.borrow().is_empty()
    }

    /// Keeps the list for a link.
    pub fn keep_usages(&self, places: Rc<[Usage]>) -> Usages {
        Usages(self.usages.keep(places))
    }

    /// Keeps the types for a link.
    pub fn keep_type_arguments(&self, types: Rc<[Option<Text>]>) -> TypeArguments {
        TypeArguments(self.type_arguments.keep(types))
    }

    pub fn type_arguments_of(&self, types: TypeArguments) -> Rc<[Option<Text>]> {
        self.type_arguments.get(types.0)
    }

    pub fn usages_of(&self, usages: Usages) -> Rc<[Usage]> {
        self.usages.get(usages.0)
    }

    /// Keeps the columns for a link.
    pub fn keep_columns(&self, starts: &[u32]) -> Columns {
        let mut kept = self.columns.borrow_mut();
        kept.push(starts.into());
        Columns(last(&kept))
    }

    pub fn columns_of(&self, columns: Columns) -> Rc<[u32]> {
        self.columns.borrow()[columns.0.get() as usize].clone()
    }

    /// A new list for a link.
    pub fn keep_also_at(&self, others: Vec<AlsoCall>) -> AlsoAt {
        let mut kept = self.also_at.borrow_mut();
        kept.push(others);
        AlsoAt(last(&kept))
    }

    pub fn also_at_of(&self, others: AlsoAt) -> Vec<AlsoCall> {
        self.also_at.borrow()[others.0.get() as usize].clone()
    }

    /// Adds to the list, for every link that has it.
    pub fn add_also_at(&self, others: AlsoAt, added: impl IntoIterator<Item = AlsoCall>) {
        self.also_at.borrow_mut()[others.0.get() as usize].extend(added);
    }
}
