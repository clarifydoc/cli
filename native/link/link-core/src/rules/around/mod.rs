//! What stands around the choice of a definition: overloads, twins, and what no other rule finds.

mod landing;
pub(super) mod memo;
mod overloads;
mod settled;
mod targets;
mod type_parts;
mod unfit_import;
mod unscoped;
mod unseen;

pub(crate) use memo::Cache;
pub(crate) use overloads::accepts_count;
