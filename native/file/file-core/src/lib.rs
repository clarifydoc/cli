//! What is read of one file, whatever its language: the text and its lines, and what stands in them.
//!
//! A language gives what only it knows in its own crate (`file-<folder>`) as a [`Spec`]; this one names none.

mod analysis;
mod blocks;
mod calls;
mod code;
mod facts;
mod flags;
mod frameworks;
mod functions;
mod indented;
mod lines;
mod marks;
mod measures;
mod params;
#[cfg(any(test, feature = "testing"))]
pub mod pieces;
mod security;
mod source;
mod spec;

pub use analysis::{read, File, Written};
pub use blocks::{brace_end, indent_end};
pub use calls::Calls;
pub use facts::{Function, Param};
pub use frameworks::FrameworkHints;
pub use lines::{has, Line};
pub use spec::{CallPattern, ImportPattern, Pattern, Spec};
