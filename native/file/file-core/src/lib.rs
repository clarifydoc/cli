//! What is read of one file, whatever its language: the text and its lines, and what stands in them.
//!
//! A language gives what only it knows in its own crate (`file-<folder>`) as a [`Spec`]; this one names none.

mod analysis;
mod blocks;
mod calls;
mod code;
pub mod docs;
mod document;
mod facts;
mod flags;
mod frameworks;
mod functions;
mod lines;
mod marks;
mod measures;
mod params;
#[cfg(any(test, feature = "testing"))]
pub mod pieces;
pub mod queries;
mod records;
mod routes;
mod security;
mod source;
mod spec;
mod type_names;

pub use analysis::{read, Answer, File, OtherFile};
pub use blocks::{brace_end, indent_end};
pub use calls::Calls;
pub use document::{Document, Node, TooDeep};
pub use facts::{Function, Param};
pub use flags::head;
pub use frameworks::FrameworkHints;
pub use lines::{has, Line, Texts};
pub use marks::{Mark, Word};
pub use params::split_list;
pub use records::{call_head, Class, DataSource, Facts, Field, Record, Relation, SaidBy};
pub use routes::{Guard, RouteHead, RouteMeta, RouteParam};
pub use security::{Reads, Rule, Search};
pub use source::Source;
pub use spec::{CallPattern, Claim, ImportPattern, Pattern, Reading, Spec};
