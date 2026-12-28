//! What several rules hand each other: the steps of a receiver, what a local is made from, what a call states.

use link_api::Text;
use model::{FileId, Language};
use std::rc::Rc;

/// A step of a receiver (`ChainSegment`): `garage`, `garage()`, `garage[0]`. A chain is a slice of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Segment {
    pub name: Text,
    pub call: bool,
    pub ctor: bool,
    pub index: bool,
    /// What stands between the parentheses of a call or the brackets of an index.
    pub args: Option<Text>,
}

impl Segment {
    /// A step that is only named.
    pub fn named(name: Text) -> Self {
        Segment { name, call: false, ctor: false, index: false, args: None }
    }
}

/// The types of the literals that one step of a chain is called with (`ChainLiterals`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Literals {
    /// The place of that step in the chain. The TypeScript holds the step itself and asks whether it is the same object.
    /// `None` where the chain that is asked about does not have it.
    pub step: Option<usize>,
    pub types: Rc<[Option<Text>]>,
    pub file: FileId,
    pub language: Language,
}

impl Literals {
    /// The same for the part of the chain that begins at `from`: the TypeScript hands `chain.slice(from)` on with them.
    pub fn behind(&self, from: usize) -> Self {
        Literals { step: self.step.and_then(|step| step.checked_sub(from)), ..self.clone() }
    }
}

/// What a local is made from: the `local` of `initializerPoint`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Initializer {
    pub from: Option<Text>,
    pub awaited: bool,
    /// Counted from the end where it is negative.
    pub from_index: Option<i32>,
    pub from_inner: Option<Box<[u32]>>,
    pub element: bool,
    pub iterator: Option<Text>,
    pub destructured: bool,
    pub member: bool,
    pub type_args: Option<Box<[Text]>>,
    pub arg_types: Option<Box<[Option<Text>]>>,
}

/// What a call states of its arguments (`FitCall`), for the choice between overloads.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fit {
    pub count: Option<u32>,
    pub labels: Option<Box<[Text]>>,
    pub trailing: bool,
    pub trailing_labels: Option<Box<[Text]>>,
    pub positional: Option<u32>,
    pub bound: bool,
    pub exported: bool,
}

/// What a catalog of the project says of a name, as `isSafeHeuristicTarget` is given it: the file that has it, and how many
/// declare it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry {
    pub file: Option<FileId>,
    pub project: Text,
    pub count: u32,
}
