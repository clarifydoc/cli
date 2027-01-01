//! The records of a file: its functions, calls and imports, its types and its data, and how each stands in its analysis, whichever way the file is read. The texts
//! are parts of the file's own; only what is put together is a new one.

mod call;
mod class;
mod flow;
mod function;
mod import;
pub mod keys;
mod relation;
mod source;

pub use call::{ArgumentOrigin, ArgumentSource, Call, CallFacts, CallList, CallsOf, Handed, Origin, Reaches, ReceiverSource};
pub use class::{Class, ClassKind, Field};
pub use flow::{Cell, Flow};
pub use function::{FieldUse, Function, Generic, Local, Param, RequestAccess, Response, Test, SETUP};
pub use import::{write_warnings, Import};
pub use relation::{by_entity, Relation, Said};
pub use source::{BaseRef, DataSource, WhereField, WhereObject};
