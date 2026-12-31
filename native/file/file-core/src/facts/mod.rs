//! The functions, calls and imports of a file, and how each stands in its analysis, whichever way the file is read. The texts
//! are parts of the file's own; only what is put together is a new one.

mod call;
mod flow;
mod function;
mod import;
pub mod keys;

pub use call::{ArgumentOrigin, ArgumentSource, Call, CallFacts, CallList, Handed, Origin, Reaches, ReceiverSource};
pub use flow::{Cell, Flow};
pub use function::{FieldUse, Function, Generic, Local, Param, RequestAccess, Response, Test, SETUP};
pub use import::Import;
