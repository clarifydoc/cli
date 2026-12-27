//! What a class inherits from as it is written, and what implements an interface.

pub(crate) mod arity_twins;
pub(crate) mod interfaces;
mod signatures;
pub(crate) mod supertypes;

pub use arity_twins::ArityTwins;
pub(crate) use signatures::class_type_parameters;

use link_api::Run;

/// What the questions of this part have found out.
pub struct Cache {
    supertypes: supertypes::Known,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache { supertypes: supertypes::Known::new(run.files().len()) }
    }
}
