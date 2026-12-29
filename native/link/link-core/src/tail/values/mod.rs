//! Functions that are handed on as values, and the calls that run them: what the solver of the flow is given ([`FlowHost`]),
//! and the step that puts its links into the list.

mod held_calls;
pub(super) mod host;
pub(super) mod requirements;
mod seeds;
mod type_identity;

pub use host::FlowHost;

use super::solve::{solve_value_flow, SolveOptions};
use super::Tail;
use crate::{Res, TypeRef};
use link_api::{Cached, NumberSet, Text};
use model::FileId;
use std::rc::Rc;
use type_identity::TypeIdentity;

/// What the host of the solver asks more than once.
#[derive(Default)]
pub(crate) struct Cache {
    /// The class that a type written in a file names. Asked for every cell and every call of a value that holds a type.
    classes_of_types: Cached<(FileId, Text), Option<TypeRef>>,
    classes_of_values: Cached<TypeRef, Rc<NumberSet<TypeRef>>>,
    type_identities: Cached<(FileId, Text), Option<TypeIdentity>>,
    types_apart: Cached<(TypeRef, TypeRef), bool>,
}

/// Adds the links from the calls of a value to the functions that it can hold, and fills [`Tail::needs`]. Nothing where no file
/// states how values flow. The overloads that the solver reads are chosen on copies: this step changes no link of the list.
pub(super) fn value_flow_links(tail: &mut Tail) -> Res<()> {
    if tail.cx.tables.invoke_sites.is_none() {
        return Ok(());
    }
    let host = FlowHost::new(tail.cx, &mut tail.links, [&tail.fanout, &tail.overrides], &tail.groups, SolveOptions::default())?;
    let found = solve_value_flow(&host, &mut tail.needs)?;
    for link in found {
        tail.links.add(link);
    }
    Ok(())
}
