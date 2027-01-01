//! The walk that finds the sources of data, and the order in which a node is looked at.

use file_tree::Node;

use super::{requests, stores};
use crate::data_mutations;
use crate::generated_clients::generated_client_call;
use crate::index::Index;
use crate::node_utils::leaf_of;
use crate::records::{DataSource, Mutation, Text};
use crate::shared::graphql_operations::extract_gql_operation_calls;

/// A way of reading a node: whether no other one is to look at it.
type Case = for<'t> fn(&Index<'t>, Node<'t>, &mut Vec<DataSource<'t>>) -> bool;

/// Such a way of reading a call.
type CallCase = for<'t> fn(&Index<'t>, &Asked<'t>, &mut Vec<DataSource<'t>>) -> bool;

/// A call, and what each case would ask of it first.
pub struct Asked<'t> {
    pub call: Node<'t>,
    pub callee: Option<Node<'t>>,
    /// The last part of the name of what is called.
    pub name: Option<Text<'t>>,
    /// Whether `fetch` is one that the function is given.
    pub injected_fetch: bool,
    /// Whether the call has a row as a request already.
    pub requested: bool,
}

impl<'t> Asked<'t> {
    /// What is called, where that is a member of something.
    pub fn member(&self) -> Option<Node<'t>> {
        self.callee.filter(|callee| callee.kind() == kinds().member_expression)
    }
}

/// What a node is besides a call.
const CASES: [Case; 8] = [
    stores::mapped_store_rows,
    stores::queue_worker,
    stores::queue_processor,
    stores::event_listener,
    stores::tagged_query,
    requests::loader_request_row,
    requests::dynamo_row,
    requests::sdk_command,
];

/// What a call is before it is asked whether it is a request.
const CLIENTS: [CallCase; 4] = [requests::convex_call, requests::rtk_call, requests::http_resource_call, requests::trpc_call];

/// What a call of a member is that is no request.
const QUEUES: [CallCase; 13] = [
    stores::dapr_call,
    stores::amqp_call,
    stores::bull_call,
    stores::phoenix_call,
    stores::socket_call,
    stores::nest_event,
    stores::emitter_call,
    stores::redis_call,
    stores::mqtt_call,
    stores::mqtt_message,
    stores::aws_call,
    stores::sqs_consumer,
    stores::kafka_call,
];

pub fn extract_data_access<'t>(index: &Index<'t>) -> (Vec<DataSource<'t>>, Vec<Mutation<'t>>) {
    let mut sources = extract_gql_operation_calls(index);
    let mut mutations = Vec::new();
    for node in index.tree.nodes() {
        visit_node(index, node, &mut sources);
        data_mutations::visit_node(index, node, &mut mutations);
    }
    (sources, mutations)
}

// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
fn visit_node<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) {
    let kinds = kinds();
    stores::options_api_rows(index, node, sources);
    if CASES.iter().any(|case| case(index, node, sources)) {
        return;
    }
    let kind = node.kind();
    if kind == kinds.call_expression {
        visit_call(index, node, sources);
    } else if kind == kinds.object {
        requests::request_descriptors(index, node, sources);
    } else if kind == kinds.variable_declarator {
        sources.extend(generated_client_call(index, node));
    } else if kind == kinds.member_expression {
        requests::environment(index, node, sources);
    }
}

/// What a call calls. `await run<Club>(…)` is read as a call of `await run`.
pub fn callee_of<'t>(call: Node<'t>) -> Option<Node<'t>> {
    let callee = call.child(kinds().function)?;
    let awaited = Some(callee).filter(|callee| callee.kind() == kinds().await_expression);
    awaited.and_then(|awaited| awaited.named_children().last()).or(Some(callee))
}

fn visit_call<'t>(index: &Index<'t>, call: Node<'t>, sources: &mut Vec<DataSource<'t>>) {
    let callee = callee_of(call);
    let injected_fetch = callee.is_some_and(|callee| requests::is_injected_fetch(index, callee));
    let name = if injected_fetch { Some("fetch") } else { callee.and_then(leaf_of) };
    let mut asked = Asked { call, callee, name: name.map(Text::from), injected_fetch, requested: false };
    if CLIENTS.iter().any(|case| case(index, &asked, sources)) {
        return;
    }
    match requests::http_request(index, &asked, sources) {
        requests::Requested::No => {}
        requests::Requested::Row => asked.requested = true,
        requests::Requested::Whole => return,
    }
    if !asked.requested && asked.member().is_some() && QUEUES.iter().any(|case| case(index, &asked, sources)) {
        return;
    }
    stores::component_state(index, &asked, sources);
    stores::database_call(index, &asked, sources);
}

file_tree::kinds! {
    crate::family();
    kinds: await_expression, call_expression, member_expression, object, variable_declarator;
    fields: function;
}
