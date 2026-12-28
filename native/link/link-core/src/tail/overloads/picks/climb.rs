//! From a class to the supertype that takes the call.

use super::super::{Fits, LinkId, OverloadId, Picking};
use super::LibraryKey;
use crate::classes::Hit;
use crate::{Fit, Res};
use link_api::Text;
use model::FileId;

/// What a method of a supertype has to take (`counts`, `fitsKinds`, `labels`, `pastOwn`).
#[derive(Clone, Copy, Default)]
pub(super) struct Taken<'f> {
    pub counts: &'f [u32],
    pub fits_kinds: Option<Fits<'f>>,
    pub labels: Option<&'f [Fit]>,
    /// No method of the class's own group is in reach of the call: the walk starts at its supertypes.
    pub past_own: bool,
}

impl Picking<'_, '_, '_> {
    /// The method of the nearest supertype that takes all of it, where the link may climb.
    pub(super) fn supertype_taking(&self, link: LinkId, taken: Taken) -> Res<Option<Hit>> {
        unwritten!("supertypeTaking", 4184; link, taken.counts, taken.labels, taken.past_own)
    }

    /// Moves the link there. Says whether it did.
    pub(super) fn climb_to_supertype(&self, link: LinkId, taken: Taken) -> Res<bool> {
        unwritten!("climbToSupertype", 4241; link, taken.counts, taken.labels, taken.past_own)
    }

    /// The one overload of the list that is written with the parameters of the method of a supertype.
    pub(super) fn implementation_of(&self, list: &[OverloadId], declared: Option<(FileId, Text)>, counts: &[u32]) -> Res<Option<OverloadId>> {
        unwritten!("implementationOf", 4229; list, declared, counts)
    }

    /// The names under which a type of a library may declare what the link reached. None where a count is not known.
    pub(super) fn library_keys(&self, link: LinkId) -> Res<Option<Vec<LibraryKey>>> {
        unwritten!("libraryKeys", 4167; link)
    }

    /// Moves the link to an overload of a supertype that takes the call without boxing where none of its own does.
    pub(super) fn climb_to_better_overload(&self, link: LinkId, own: &[OverloadId]) -> Res<bool> {
        unwritten!("climbToBetterOverload", 4303; link, own)
    }
}
