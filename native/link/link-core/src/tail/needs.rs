//! Who has to hand a function over, as the solver of the value flow writes it down (`HandedNeed`).

use super::MethodRef;
use link_api::Text;
use model::FileId;

/// A function that a caller must hand to `owner` before what `owner` calls through its parameter is that function: one row of
/// the table that [`Link::handed`](crate::Link::handed) numbers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandedNeed {
    /// Its place in the table.
    pub id: u32,
    /// Its number among the needs of its own solve.
    pub in_solve: u32,
    /// The function whose parameter it arrives in.
    pub owner: MethodRef,
    /// What the calls of `owner` hand it, in the order in which they were read. Each place is there once; one that is not says
    /// nothing.
    pub sites: Vec<(CallSiteKey, NeedSite)>,
    /// No call of `owner` is known to hand it, and one of them hands something that nobody can say.
    pub unknown: bool,
}

/// The place of a call as a need names it (`handedSite`): the name is the one that is written, whoever the caller is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct CallSiteKey {
    pub file: FileId,
    pub line: u32,
    pub call: Text,
}

/// What one call hands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NeedSite {
    /// The function itself.
    Hands,
    Other,
    /// A parameter of its own caller, which has the need of this number.
    Need(u32),
}
