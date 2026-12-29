//! What is read of one file, whatever its language: the text and its lines, and what stands in them.
//!
//! A language gives what only it knows in its own crate (`file-<folder>`); this one names none.

pub mod flags;
mod marks;
pub mod security;
mod source;

pub use flags::Flags;
pub use marks::{Mark, Marks};
pub use source::Source;
