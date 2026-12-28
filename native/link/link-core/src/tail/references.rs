//! Who names a symbol without calling it.

use super::Tail;
use crate::Res;

/// Adds the links from the files that import a name to what it means, and from a name to the class it is typed by.
pub(super) fn reverse_reference_links(tail: &mut Tail) -> Res<()> {
    unwritten!("buildReverseReferenceLinks", 27970; tail)
}
