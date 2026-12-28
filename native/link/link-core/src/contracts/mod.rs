//! What a class inherits from as it is written, and what implements an interface.

pub(crate) mod arity_twins;
pub(crate) mod interfaces;
mod signatures;
pub(crate) mod supertypes;
mod type_arguments;

pub use arity_twins::ArityTwins;
pub(crate) use signatures::class_type_parameters;

/// What the questions of this part have found out.
#[derive(Default)]
pub struct Cache {
    supertypes: supertypes::Known,
}
