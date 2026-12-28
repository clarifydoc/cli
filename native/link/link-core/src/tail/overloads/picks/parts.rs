//! The other parts of a class, which hold overloads of the name too.

use super::super::{LinkId, OverloadId, Picking};
use crate::{Fit, Res};

impl Picking<'_, '_, '_> {
    /// Whether another part of the class holds the overload that is meant: the link is then moved there and visited.
    pub(super) fn chosen_elsewhere(&self, link: LinkId, own: &[OverloadId], class_link: bool) -> Res<bool> {
        unwritten!("chosenElsewhere", 4371; link, own, class_link)
    }

    /// Moves the link to the one part whose overloads take the labels of the calls. Says whether it did.
    pub(super) fn part_elsewhere(&self, link: LinkId, labels: &[Fit]) -> Res<bool> {
        unwritten!("partElsewhere", 4395; link, labels)
    }

    /// Whether the calls build the class by the initializer that the language writes itself: the link then rests on the class.
    pub(super) fn implicit_initializer(&self, link: LinkId, labels: &[Fit]) -> Res<bool> {
        unwritten!("implicitInitializer", 4434; link, labels)
    }

    /// The same for the empty one that a supertype hands down.
    pub(super) fn inherited_empty_init(&self, link: LinkId, list: &[OverloadId]) -> Res<bool> {
        unwritten!("inheritedEmptyInit", 4414; link, list)
    }
}
