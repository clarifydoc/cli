//! What a row of a contract (OpenAPI, GraphQL, WSDL, an interface file) means in the code of the project, and what the paths
//! of two routes have in common.

mod by_name;
mod contract;
mod frontend;
mod paths;
#[cfg(test)]
mod tests;
mod twins;
mod versions;

use by_name::{HandlerRoutes, MethodLeaves, ServedOperations};
use link_api::{NumberMap, PerFile};
use model::Str;
use std::cell::OnceCell;
use twins::CodeTwins;

/// What the rows of contracts have asked about the whole project. Each is made for the first row that asks.
#[derive(Default)]
pub(crate) struct Cache {
    /// The files that never implement a contract.
    excluded: PerFile<bool>,
    /// The sub-projects that are a frontend.
    frontends: OnceCell<NumberMap<Str, ()>>,
    twins: OnceCell<CodeTwins>,
    handlers: OnceCell<HandlerRoutes>,
    operations: OnceCell<ServedOperations>,
    methods: OnceCell<MethodLeaves>,
}
