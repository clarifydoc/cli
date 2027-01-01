//! The records of a file and how each stands in its analysis.
//!
//! A record names its keys beside its fields, in the order in which the TypeScript sets them most of the time ([`record!`]). One
//! that the TypeScript makes in more than one way has an `order`, which says what stands elsewhere ([`Order`]). A record is
//! written once, when all of the file is read, so each step may still change it.
//!
//! The texts are parts of the file's own; only what is put together is a new one.

mod call;
mod class;
mod column;
mod data;
mod file;
mod flow;
mod function;
mod markup;
mod origin;
mod route;
mod state;

use std::borrow::Cow;

pub use call::{Call, ExportedName, Kind, ReceiverFrom};
pub use class::{Class, Property};
pub use column::{Column, Json, Keyed};
pub use data::{DataSource, EntityRelation, Further, Mutation, PathValue, Schema, SchemaOp, WhereField};
pub use file::*;
pub use file_core::facts::keys::Order;
pub use file_core::SETUP;
pub use flow::{Cell, Flow, Invoked};
pub use function::{
    DerivedLocal, EntryOf, Export, FieldRead, FieldWrite, Function, Import, InScope, Lines, Local, Param, RequestDescriptor, Returned, Span, TestCase, Throw,
};
pub use markup::*;
pub use origin::{ArgumentOrigin, Origin, Step};
pub use route::{Auth, Contract, Filter, LeadsTo, PropFromRoute, PropsFromRoute, RequestParam, Response, Route, RouteFact};
pub use state::*;

pub type Text<'t> = Cow<'t, str>;

/// The calls of a body, and those of them that are held back.
pub type Calls<'t> = file_core::facts::CallsOf<Call<'t>>;

#[cfg(test)]
mod tests;
