//! What reaches a function through a value that is typed, watched, published or called by a contract.

pub mod contract_call;
pub mod event_bus;
pub mod job_event;
pub mod param_type;
pub mod prop_flow;
pub mod provide_inject_typed;
pub mod store_watch;
pub mod subject;
pub mod template_ref;
mod typed_values;

use link_api::Text;
use link_shared::dispatch::{DispatchLink, Spot};
use link_shared::is_identifier;
use model::{Confidence, SymbolLinkRelation};

/// The names of a call that is written as exactly so many of them, with a dot between two (`props.api.load`).
fn names<const N: usize>(call: &str) -> Option<[&str; N]> {
    let mut parts = call.split('.');
    let names = [(); N].map(|()| parts.next().unwrap_or(""));
    (parts.next().is_none() && names.iter().all(|name| is_identifier(name))).then_some(names)
}

/// A link that follows from the facts of both sides and that no text states.
fn inferred(source: Spot, call_name: Text, target: Spot) -> DispatchLink {
    DispatchLink { relation: Some(SymbolLinkRelation::Dispatch), ..DispatchLink::between(source, call_name, target, Confidence::Inferred) }
}
