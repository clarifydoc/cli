//! What the call of a verb is: a route that is registered, or a request that is sent.

use file_tree::Node;

use super::verb_shapes::{is_client_shaped, is_plugin_server, is_server_route};
use crate::index::Index;
use crate::syntax::{fields, kinds, Steps};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerbCallKind {
    Route,
    Request,
    Unknown,
}

/// What `x.get("/clubs", …)` is. A route where it is kept as one, where it stands on a router or is given a handler, and where it
/// stands on the server that a plugin is given. A request where what it stands on is built or loaded as a client and the last
/// argument is what is sent.
///
// port: src/extractors/plugins/javascript/routes/verb-call.ts#classifyVerbCall@d5c9d369f1e1
pub fn classify_verb_call<'t>(index: &Index<'t>, call: Node<'t>) -> VerbCallKind {
    if index.registrations().contains_key(&call.index()) || is_server_route(index, call) || is_plugin_server(call) {
        return VerbCallKind::Route;
    }
    let member = call.child_of(fields().function, kinds().member_expression);
    if member.is_some_and(|member| is_client_shaped(index, member.child(fields().object), call)) {
        return VerbCallKind::Request;
    }
    VerbCallKind::Unknown
}
