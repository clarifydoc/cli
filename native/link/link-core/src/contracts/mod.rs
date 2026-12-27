//! What a class inherits from as it is written, and what implements an interface.

pub(crate) mod arity_twins;
pub(crate) mod interfaces;
pub(crate) mod supertypes;

pub use arity_twins::ArityTwins;
pub use supertypes::WrittenSupertypes;

use link_api::Run;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}
