//! What asks for something when it is made: a stream, a page of API documentation, a table of DynamoDB, a queue of AWS.

use file_tree::Node;

use super::calls::is_held_in_page;
use super::{literal_string, object_prop_value, resolve_url_arg};
use crate::data_sources::stores::{ds, queue_target};
use crate::dynamodb::dynamo_access;
use crate::index::Index;
use crate::records::{DataSource, Text};
use crate::syntax::{fields, kinds, Steps};

/// The address that a stream or a page of documentation loads, and the verb.
///
// port: src/extractors/plugins/javascript/data-sources.ts#loaderRequest@9a56ca9ef036
fn loader_request<'t>(index: &Index<'t>, node: Node<'t>) -> Option<(Node<'t>, Text<'t>)> {
    let (k, f) = (kinds(), fields());
    let is_new = node.is(k.new_expression);
    if !is_new && !node.is(k.call_expression) {
        return None;
    }
    let name = if is_new {
        node.text_of(f.constructor).filter(|name| matches!(*name, "EventSource" | "WebSocket" | "SSE"))?
    } else {
        let callee = node.child(f.function)?;
        let is_init = callee.is(k.member_expression) && callee.child_of(f.object, k.identifier).is_some_and(|page| page.text() == "Redoc");
        let is_page = callee.is(k.identifier) && matches!(callee.text(), "SwaggerUIBundle" | "SwaggerUI");
        if is_init && model::without_space(callee.text()) == "Redoc.init" {
            "Redoc"
        } else {
            is_page.then_some(callee)?.text()
        }
    };
    let mut given = node.child(f.arguments)?.named_children().filter(|given| !given.is(k.comment));
    let first = given.next()?;
    if name.starts_with("Swagger") {
        let address = object_prop_value(Some(first).filter(|options| options.is(k.object))?, "url")?;
        return Some((address, "get".into()));
    }
    let options = given.next().filter(|options| name == "SSE" && options.is(k.object));
    let method = options.and_then(|options| literal_string(index, object_prop_value(options, "method"))).filter(|method| !method.is_empty());
    let verb = match method {
        Some(method) => method.to_lowercase().into(),
        None if options.is_some_and(|options| object_prop_value(options, "payload").is_some()) => "post".into(),
        None => "get".into(),
    };
    Some((first, verb))
}

// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn loader_request_row<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some((address, name)) = loader_request(index, node) else { return false };
    let Some(address) = resolve_url_arg(index, address).filter(|address| !is_held_in_page(&address.url)) else { return false };
    sources.push(ds(DataSource {
        kind: "api-call",
        name,
        target: Some(address.url),
        target_choice: address.choice && !address.alternatives.is_empty(),
        target_alternatives: address.alternatives,
        line: index.line(node),
        column: Some(index.column(node)),
        ..DataSource::default()
    }));
    true
}

/// Whether a call is made on what comes from another file of the project: that file can be the one that loads the SDK.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.viaProjectWrapper@a1c1cf1fe9fb
fn is_on_wrapper<'t>(index: &Index<'t>, node: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let callee = Some(node).filter(|node| node.is(k.call_expression)).and_then(|call| call.child_of(f.function, k.member_expression));
    let head = callee.and_then(|callee| callee.child_of(f.object, k.identifier));
    head.is_some_and(|head| index.imported_databases().project_names.contains(head.text()))
}

// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn dynamo_row<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    if !node.is_one_of(&[kinds().call_expression, kinds().new_expression]) || !(index.request_facts().said(index).dynamo || is_on_wrapper(index, node)) {
        return false;
    }
    let Some(found) = dynamo_access(index, node) else { return false };
    let entity = found.table.clone().filter(|table| !table.is_empty());
    let order = vec![("entity", "target"), ("envRef", if entity.is_some() { "entity" } else { "target" })];
    sources.push(ds(DataSource {
        kind: "database",
        name: found.name,
        target: found.table,
        entity,
        env_ref: found.env,
        line: index.line(node),
        access: Some(found.access),
        order,
        ..DataSource::default()
    }));
    true
}

/// `new SendMessageCommand({ QueueUrl })`: a message of AWS, for the queue or the topic that the object names.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#AWS_SEND_COMMANDS@b0f6b5382981
pub fn sdk_command<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let (k, f) = (kinds(), fields());
    if !node.is(k.new_expression) {
        return false;
    }
    let (kind, key, name) = match node.text_of(f.constructor) {
        Some("SendMessageCommand" | "SendMessageBatchCommand") => ("queue-publish", "QueueUrl", "SQS: send"),
        Some("ReceiveMessageCommand") => ("queue-consume", "QueueUrl", "SQS: receive"),
        Some("PublishCommand" | "PublishBatchCommand") => ("queue-publish", "TopicArn", "SNS: publish"),
        _ => return false,
    };
    let Some(stated) = node.child(f.arguments).and_then(|given| given.named_child(0)).filter(|stated| stated.is(k.object)) else { return false };
    if let Some(target) = queue_target(index, object_prop_value(stated, key)).filter(|target| !target.is_empty()) {
        sources.push(ds(DataSource { kind, name: name.into(), target: Some(target), line: index.line(node), ..DataSource::default() }));
    }
    true
}
