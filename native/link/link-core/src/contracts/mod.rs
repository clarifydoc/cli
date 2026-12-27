//! What a class inherits from as it is written, and what implements an interface.

pub(crate) mod arity_twins;
pub(crate) mod interfaces;
mod signatures;
pub(crate) mod supertypes;

pub use arity_twins::ArityTwins;
pub use supertypes::WrittenSupertypes;

use crate::tables::OwnerIndex;
use link_api::{PerFile, Run};

/// What the questions of this part have found out.
pub struct Cache {
    /// The owner paths of a file that declares a class beside one of another number of type parameters, or names one.
    owners: PerFile<OwnerIndex>,
    supertypes: supertypes::Known,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache { owners: PerFile::new(files), supertypes: supertypes::Known::new(files) }
    }
}
