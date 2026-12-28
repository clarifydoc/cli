//! The methods that answer a requirement: of an interface, of an abstract class, of an anonymous instance. Beside the steps
//! that make the links, what other steps ask of a requirement and a body.

mod abstracts;
mod instances;
mod interfaces;
mod overloads;
mod overrides;
pub(super) mod requirement;
mod targets;
pub(super) mod type_arguments;
mod written;

pub(super) use abstracts::{abstract_dispatch_links, abstract_fanout};
pub(super) use instances::anonymous_instances;
pub use instances::{Instances, LoneBody};
pub(super) use interfaces::interface_fanout;

/// What the fan-outs ask more than once.
#[derive(Default)]
pub(crate) struct Cache {
    type_arguments: type_arguments::Cache,
}

#[cfg(test)]
mod tests;
