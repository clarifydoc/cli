//! What a call reads or writes that is no request: databases, queues, stores, the state of a component.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::{is_word, trim, without_space};

use crate::arg_origins::filter_origins;
use crate::data_sources::requests::{chain_has_orm_evidence, literal_string, object_prop_value, resolve_url_arg, uncast_constructor};
use crate::data_sources::visit::Asked;
use crate::expected_response::expected_response_fields_of;
use crate::index::{Index, Names};
use crate::node_utils::is_name;
use crate::records::{Call, DataSource, Text, WhereField};
use crate::response_reads::{response_reads_of, BodyStyle};
use crate::shared::call_graph::extract_calls;
use crate::shared::node_helpers::{code_text, enclosing_function_node, strip_quotes, unquoted};
use crate::syntax::{fields, kinds, Steps};
use crate::vue_macros::is_vue_macro;

pub mod clients;
mod models;
pub mod sql;
#[cfg(test)]
mod tests;
mod topics;

use clients::ClientKind;

mod types {
    file_tree::kinds! {
        crate::family();
        kinds: object_type, property_signature;
        fields: ;
    }
}

/// What a file loads that tells of a queue or of events.
#[derive(Default)]
pub struct MqEvidence<'t> {
    /// The queues of BullMQ by the name that holds each.
    pub bull_queues: Option<LookupMap<Text<'t>, Text<'t>>>,
    pub socket_io: bool,
    pub phoenix_channels: Option<LookupMap<Text<'t>, Option<Text<'t>>>>,
    pub nest_events: bool,
    pub dapr: bool,
    pub emitters: Names<'t>,
    pub redis: bool,
    pub mqtt: bool,
}
pub struct MqttTopic<'t> {
    pub target: Option<Text<'t>>,
    pub reference: Option<Text<'t>>,
}
/// The base address that a slice of RTK Query has.
#[derive(Default)]
pub struct RtkEvidence<'t> {
    pub slice: bool,
    pub base: Text<'t>,
}
pub struct VectorAccess<'t> {
    pub collection: Option<Text<'t>>,
    /// `read` or `write`.
    pub access: &'static str,
}
pub struct SupabaseTable<'t> {
    pub table: Text<'t>,
    pub verb: Option<Text<'t>>,
    pub access: Option<&'static str>,
}

const PUBLISH: &str = "queue-publish";
const CONSUME: &str = "queue-consume";

fn row<'t>(kind: &'static str, name: impl Into<Text<'t>>, target: Option<Text<'t>>, line: u32) -> DataSource<'t> {
    DataSource { kind, name: name.into(), target, line, ..DataSource::default() }
}

fn push<'t>(sources: &mut Vec<DataSource<'t>>, source: DataSource<'t>) {
    sources.push(ds(source));
}

/// The same row with what it is about as an entity.
fn of_entity<'t>(source: DataSource<'t>, entity: Option<Text<'t>>) -> DataSource<'t> {
    let order = if entity.is_some() { vec![("entity", "target")] } else { Vec::new() };
    DataSource { entity, order, ..source }
}

/// The argument at a place. A comment is one too.
fn argument(call: Node<'_>, at: usize) -> Option<Node<'_>> {
    call.child(fields().arguments)?.named_child(at)
}

/// The string that a node is, unless it is empty.
fn stated<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    literal_string(index, node).filter(|text| !text.is_empty())
}

/// The text of a key without a quote at its beginning and one at its end.
fn bare_key(key: &str) -> &str {
    const QUOTES: [char; 2] = ['\'', '"'];
    let key = key.strip_prefix(QUOTES).unwrap_or(key);
    key.strip_suffix(QUOTES).unwrap_or(key)
}

fn without_this(receiver: &str) -> &str {
    receiver.strip_prefix("this.").unwrap_or(receiver)
}

/// A call of a member as the readers of queues ask for it.
struct Sent<'a, 't> {
    name: &'a str,
    callee: Node<'t>,
    /// All that is written before the member.
    receiver: &'t str,
    arguments: Vec<Node<'t>>,
    line: u32,
}

impl<'a, 't> Sent<'a, 't> {
    /// The call, where its member has one of these names.
    fn of(index: &Index<'t>, asked: &'a Asked<'t>, names: &[&str]) -> Option<Self> {
        let f = fields();
        let name = asked.name.as_deref().filter(|name| names.contains(name))?;
        let callee = asked.callee?;
        let arguments = asked.call.child(f.arguments).map(|all| all.named_children().collect()).unwrap_or_default();
        Some(Sent { name, callee, receiver: callee.text_of(f.object).unwrap_or_default(), arguments, line: index.line(asked.call) })
    }

    fn argument(&self, at: usize) -> Option<Node<'t>> {
        self.arguments.get(at).copied()
    }

    fn object(&self) -> Option<Node<'t>> {
        self.argument(0).filter(|argument| argument.is(kinds().object))
    }

    /// The line of the member itself: each link of a chain has its own.
    fn own_line(&self, index: &Index<'t>) -> u32 {
        self.callee.child(fields().property).map_or(self.line, |member| index.line(member))
    }
}

/// The props and the data of a component that is an object of options.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn options_api_rows<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.object) || !is_options_component(index, node) || !js_regex!(r"\b(?:props|data)\s*[:(]").test(index.text) {
        return;
    }
    for option in node.named_children() {
        let line = index.line(option);
        match option_key(index, option).as_deref() {
            Some("props") => {
                let value = option.is(k.pair).then(|| option.child(f.value)).flatten();
                let props = prop_names_of(index, value).into_iter();
                props.for_each(|name| push(sources, row("prop", name, None, line)));
            }
            Some("data") => {
                let keys = data_keys_of(index, option).into_iter();
                keys.for_each(|key| push(sources, row("state", "data", Some(key), line)));
            }
            _ => {}
        }
    }
}

/// What a component reads of a store through `mapState` and `mapGetters`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn mapped_store_rows<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let callee = node.is(kinds().call_expression).then(|| node.text_of(fields().function)).flatten();
    let Some(helper @ ("mapGetters" | "mapState")) = callee else { return false };
    let keys = mapped_store_keys(index, node).into_iter();
    keys.for_each(|key| push(sources, row("store", helper, Some(key), index.line(node))));
    true
}

/// `new Worker("emails", …)` of BullMQ.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn queue_worker<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    if !node.is(kinds().new_expression) || node.text_of(fields().constructor) != Some("Worker") {
        return false;
    }
    if index.queues().bull_queues.is_some() {
        if let Some(queue) = stated(index, argument(node, 0)) {
            push(sources, row(CONSUME, "BullMQ: Worker", Some(queue), index.line(node)));
        }
    }
    true
}

fn is_decorator(node: Node, name: &str) -> bool {
    let k = kinds();
    node.is(k.call_expression) && node.parent().is_some_and(|parent| parent.is(k.decorator)) && node.text_of(fields().function) == Some(name)
}

/// `@Processor("audio")` before a class. The row stands at its method `process`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn queue_processor<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let (k, f) = (kinds(), fields());
    if !is_decorator(node, "Processor") {
        return false;
    }
    let queue = index.queues().bull_queues.as_ref().and_then(|_| stated(index, argument(node, 0)));
    if let Some(queue) = queue {
        let holder = node.parent().and_then(|decorator| decorator.parent());
        let class = holder.and_then(|holder| if holder.is(k.export_statement) { holder.child(f.declaration) } else { Some(holder) });
        let mut members = class.and_then(|class| class.child(f.body)).into_iter().flat_map(|body| body.named_children());
        let process = members.find(|member| member.is(k.method_definition) && member.text_of(f.name) == Some("process"));
        push(sources, row(CONSUME, "BullMQ: Processor", Some(queue), index.line(process.unwrap_or(node))));
    }
    true
}

/// `@OnEvent("goal.scored")` before a method. The row stands at the method.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn event_listener<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    if !is_decorator(node, "OnEvent") {
        return false;
    }
    let event = if index.queues().nest_events { stated(index, argument(node, 0)) } else { None };
    if let Some(event) = event {
        let mut method = node.parent().and_then(|decorator| decorator.next_named_sibling());
        while let Some(decorator) = method.filter(|next| next.is(kinds().decorator)) {
            method = decorator.next_named_sibling();
        }
        push(sources, row(CONSUME, "NestJS: OnEvent", Some(event), index.line(method.unwrap_or(node))));
    }
    true
}

/// A template with a tag that sends it as a statement: `` sql`SELECT …` ``.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn tagged_query<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some((tag, template)) = sql::tagged(index, node) else { return false };
    let Some(statement) = sql::statement(Some(template)) else { return false };
    sql::rows(index, statement, tag.text(), node, sources);
    true
}

/// `client.pubsub.publish("pubsub", "club-created", …)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/shared/dapr-pubsub.ts#daprRow@6b014dddf80e
// port: src/extractors/plugins/shared/dapr-pubsub.ts#DAPR_TOPIC_RE@320275a57f5c
pub fn dapr_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["publish", "subscribe"]) else { return false };
    if !js_regex!(r"(?:^|\.)pubsub$").test(sent.receiver) || !index.queues().dapr {
        return false;
    }
    let topic = literal_string(index, sent.argument(1)).filter(|topic| js_regex!(r"^[\w$.:/-]+$").test(&**topic));
    let Some(topic) = topic else { return false };
    let kind = if sent.name == "publish" { PUBLISH } else { CONSUME };
    let source = row(kind, format!("Dapr: {}", sent.name), Some(topic.clone()), sent.line);
    push(sources, DataSource { entity: Some(topic), order: vec![("entity", "target"), ("calls", "target")], ..source });
    true
}

/// A channel of amqplib.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#MQ_CHANNEL_RECEIVER_RE@2e08d7bf1982
pub fn amqp_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["sendToQueue", "publish", "consume"]) else { return false };
    if sent.name != "sendToQueue" && !js_regex!(r"^ch$|channel", "i").test(sent.receiver) {
        return false;
    }
    let kind = if sent.name == "consume" { CONSUME } else { PUBLISH };
    let key = if sent.name == "publish" { stated(index, sent.argument(1)) } else { None };
    let queue = literal_string(index, sent.argument(0));
    push(sources, of_entity(row(kind, format!("AMQP: {}", sent.name), queue, sent.line), key));
    true
}

/// A queue of BullMQ or Bull.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn bull_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["add", "addBulk", "process"]) else { return false };
    let queue = index.queues().bull_queues.as_ref().and_then(|queues| queues.get(without_this(sent.receiver)));
    let Some(queue) = queue.filter(|queue| !queue.is_empty()) else { return false };
    let job = if sent.name == "add" { stated(index, sent.argument(0)) } else { None };
    let kind = if sent.name == "process" { CONSUME } else { PUBLISH };
    push(sources, of_entity(row(kind, format!("BullMQ: {}", sent.name), Some(queue.clone()), sent.line), job));
    true
}

/// A channel of Phoenix.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#PHOENIX_CHANNEL_RECEIVER_RE@4376270a2c44
pub fn phoenix_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["push", "on"]) else { return false };
    let Some(channels) = &index.queues().phoenix_channels else { return false };
    let Some(event) = stated(index, sent.argument(0)).filter(|event| !event.starts_with("phx_")) else { return false };
    let channel = without_this(sent.receiver);
    let is_channel = is_name(channel) && (channels.contains_key(channel) || js_regex!(r"channel$|^chan$", "i").test(channel));
    if is_channel {
        let topic = channels.get(channel).cloned().flatten().filter(|topic| !topic.is_empty());
        let kind = if sent.name == "push" { PUBLISH } else { CONSUME };
        let source = row(kind, format!("Phoenix.Channel: {}", sent.name), Some(event), sent.line);
        push(sources, DataSource { topic, ..source });
    }
    is_channel
}

/// A socket of Socket.IO.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#SOCKET_RECEIVER_RE@5a24f84ecea7
pub fn socket_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["emit", "on", "once"]) else { return false };
    if !index.queues().socket_io {
        return false;
    }
    let emits = sent.name == "emit";
    let root = member_root(sent.callee).or_else(|| on_chain_root(sent.callee));
    let root = root.or_else(|| if emits { socket_target(sent.callee) } else { None });
    if !root.is_some_and(|root| js_regex!(r"socket|^io$|^client$|^server$|^nsp$|namespace", "i").test(&*root)) {
        return false;
    }
    if let Some(event) = stated(index, sent.argument(0)) {
        if is_own_event(&event) {
            return false;
        }
        let kind = if emits { PUBLISH } else { CONSUME };
        push(sources, row(kind, format!("Socket.IO: {}", sent.name), Some(event), sent.own_line(index)));
        return true;
    }
    let parameter = sent.argument(0).filter(|argument| emits && argument.is(kinds().identifier)).map(Node::text);
    let parameter = parameter.filter(|name| enclosing_parameters(index, asked.call).contains(*name)).map(Text::from);
    let is_wrapper = parameter.is_some();
    if is_wrapper {
        let source = row(PUBLISH, "Socket.IO: emit", None, sent.line);
        push(sources, DataSource { channel_parameter: parameter, order: vec![("channelParameter", "target")], ..source });
    }
    is_wrapper
}

/// An event that Socket.IO sends by itself.
///
// port: src/extractors/plugins/javascript/data-sources.ts#SOCKET_IO_RESERVED@2c8533e88a89
fn is_own_event(event: &str) -> bool {
    matches!(
        event,
        "connect"
            | "connection"
            | "connect_error"
            | "disconnect"
            | "disconnecting"
            | "error"
            | "reconnect"
            | "reconnect_attempt"
            | "reconnect_error"
            | "reconnect_failed"
            | "reconnecting"
            | "ping"
            | "pong"
            | "newListener"
            | "removeListener"
    )
}

/// `this.eventEmitter.emit("goal.scored", …)` of NestJS.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn nest_event<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["emit"]) else { return false };
    if !index.queues().nest_events || !js_regex!(r"eventEmitter|eventBus", "i").test(sent.receiver) {
        return false;
    }
    let Some(event) = stated(index, sent.argument(0)) else { return false };
    push(sources, row(PUBLISH, "NestJS: emit", Some(event), sent.line));
    true
}

/// An emitter within the process.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#EMITTER_NAME_RE@b67939e90549
// port: src/extractors/plugins/javascript/data-sources.ts#NOT_A_CHANNEL_RE@09d63873d6be
pub fn emitter_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(sent) = Sent::of(index, asked, &["emit", "on", "once", "addListener"]) else { return false };
    let emits = sent.name == "emit";
    let chained = if emits { None } else { on_chain_root(sent.callee) };
    let receiver = chained.filter(|_| sent.callee.child_of(f.object, k.call_expression).is_some()).unwrap_or(sent.receiver.into());
    let own = without_this(&receiver);
    let emitters = &index.queues().emitters;
    let is_emitter = emitters.contains(&*receiver)
        || emitters.contains(own)
        || js_regex!(r"^(?:bus|emitter|events|eventBus|eventEmitter|eventHub|eventManager|hub|pubsub)$|EventBus$|Emitter$|EventManager$").test(own);
    if !is_emitter {
        return false;
    }
    let root = member_root(sent.callee).unwrap_or_else(|| receiver.clone());
    let is_other = js_regex!(
        r"^(?:process|req|request|res|response|stream|readable|writable|window|document|el|element|\$|server|app|child|proc|ws|wss|db|knex|vm|emit)$"
    );
    if is_other.test(&*root) {
        return false;
    }
    let name = format!("EventEmitter: {}", sent.name);
    if let Some(event) = stated(index, sent.argument(0)).filter(|_| emits || sent.arguments.len() >= 2) {
        let (kind, line) = if emits { (PUBLISH, sent.line) } else { (CONSUME, sent.own_line(index)) };
        push(sources, row(kind, name, Some(event), line));
        return true;
    }
    let events = sent.object().filter(|_| !emits && sent.arguments.len() == 1);
    let handlers = events.into_iter().flat_map(|events| events.named_children());
    let handlers: Vec<Node> = handlers.filter(|handler| handler.is_one_of(&[k.pair, k.shorthand_property_identifier, k.method_definition])).collect();
    for handler in &handlers {
        let key = if handler.is(k.shorthand_property_identifier) {
            Some(handler.text())
        } else {
            handler.child(f.key).or_else(|| handler.child(f.name)).map(|key| bare_key(key.text()))
        };
        if let Some(key) = key.filter(|key| js_regex!(r"^[\w:.-]+$").test(*key)) {
            push(sources, row(CONSUME, name.clone(), Some(key.into()), index.line(*handler)));
        }
    }
    !handlers.is_empty()
}

/// A channel of Redis.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn redis_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["publish", "subscribe", "psubscribe", "sSubscribe"]) else { return false };
    let channel = if index.queues().redis { stated(index, sent.argument(0)) } else { None };
    let Some(channel) = channel else { return false };
    let kind = if sent.name == "publish" { PUBLISH } else { CONSUME };
    push(sources, row(kind, format!("Redis: {}", sent.name), Some(channel), sent.line));
    true
}

fn of_topic<'t>(topic: MqttTopic<'t>, kind: &'static str, name: impl Into<Text<'t>>, line: u32) -> DataSource<'t> {
    DataSource { target_ref: topic.reference, topic_syntax: Some("mqtt"), ..ds(row(kind, name, topic.target, line)) }
}

/// Topics of MQTT that are sent or subscribed to. Each of a list has to be known.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn mqtt_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["publish", "subscribe"]) else { return false };
    if !index.queues().mqtt {
        return false;
    }
    let first = sent.argument(0);
    let topics: Option<Vec<MqttTopic>> = match first.filter(|first| first.is(kinds().array)) {
        Some(list) => list.named_children().map(|topic| topics::given(index, Some(topic))).collect(),
        None => topics::given(index, first).map(|topic| vec![topic]),
    };
    let Some(topics) = topics.filter(|topics| !topics.is_empty()) else { return false };
    let kind = if sent.name == "publish" { PUBLISH } else { CONSUME };
    sources.extend(topics.into_iter().map(|topic| of_topic(topic, kind, format!("MQTT: {}", sent.name), sent.line)));
    true
}

/// The one who hears what comes in every topic that a client subscribes to: `client.on("message", …)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn mqtt_message<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["on", "once"]) else { return false };
    if !index.queues().mqtt || sent.receiver.is_empty() {
        return false;
    }
    let Some(handler) = sent.argument(1) else { return false };
    if !matches!(literal_string(index, sent.argument(0)).as_deref(), Some("message" | "messageBuffer")) {
        return false;
    }
    let topics = topics::subscribed(index, sent.receiver);
    let is_subscribed = !topics.is_empty();
    let handler = handler.is(kinds().identifier).then(|| handler.text());
    sources.extend(topics.into_iter().map(|topic| {
        let source = of_topic(topic, CONSUME, "MQTT: message", sent.own_line(index));
        DataSource { handler: handler.map(Text::from), ..source }
    }));
    is_subscribed
}

/// A queue or a topic of AWS, in the way of its second SDK.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#AWS_V2_METHODS@68668eade8ad
pub fn aws_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["sendMessage", "sendMessageBatch", "receiveMessage", "publish"]) else { return false };
    let (kind, key, name) = match sent.name {
        "receiveMessage" => (CONSUME, "QueueUrl", "SQS: receive"),
        "publish" if js_regex!(r"sns", "i").test(sent.receiver) => (PUBLISH, "TopicArn", "SNS: publish"),
        "publish" => return false,
        _ => (PUBLISH, "QueueUrl", "SQS: send"),
    };
    queue_row(index, &sent, (kind, name), key, sources)
}

/// `Consumer.create({ queueUrl })` of sqs-consumer.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn sqs_consumer<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let sent = Sent::of(index, asked, &["create"]).filter(|sent| sent.receiver == "Consumer");
    sent.is_some_and(|sent| queue_row(index, &sent, (CONSUME, "SQS: consumer"), "queueUrl", sources))
}

/// A row for the queue that an option names.
fn queue_row<'t>(index: &Index<'t>, sent: &Sent<'_, 't>, (kind, name): (&'static str, &'static str), key: &str, sources: &mut Vec<DataSource<'t>>) -> bool {
    let queue = sent.object().and_then(|options| queue_target(index, object_prop_value(options, key)));
    let Some(queue) = queue.filter(|queue| !queue.is_empty()) else { return false };
    push(sources, row(kind, name, Some(queue), sent.line));
    true
}

/// Topics of kafkajs.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
// port: src/extractors/plugins/javascript/data-sources.ts#MQ_PRODUCER_RECEIVER_RE@56fd085668de
// port: src/extractors/plugins/javascript/data-sources.ts#MQ_CONSUMER_RECEIVER_RE@62d39f0467cf
pub fn kafka_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(sent) = Sent::of(index, asked, &["send", "subscribe"]) else { return false };
    let Some(options) = sent.object() else { return false };
    let topic = || stated(index, object_prop_value(options, "topic"));
    if sent.name == "send" {
        let topic = if js_regex!(r"producer", "i").test(sent.receiver) { topic() } else { None };
        let Some(topic) = topic else { return false };
        push(sources, row(PUBLISH, "Kafka: send", Some(topic), sent.line));
        return true;
    }
    if !js_regex!(r"consumer", "i").test(sent.receiver) {
        return false;
    }
    let list = object_prop_value(options, "topics").filter(|list| list.is(kinds().array));
    let listed = list.into_iter().flat_map(|list| list.named_children()).filter_map(|topic| stated(index, Some(topic)));
    let topics: Vec<Text> = topic().into_iter().chain(listed).collect();
    let is_subscribed = !topics.is_empty();
    topics.into_iter().for_each(|topic| push(sources, row(CONSUME, "Kafka: subscribe", Some(topic), sent.line)));
    is_subscribed
}

/// The hooks and the functions of React and Vue that hold the state of a component or read a store.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn component_state<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) {
    let Some(name) = asked.name.as_deref().filter(|name| !name.is_empty()) else { return };
    let line = index.line(asked.call);
    // The bracket is a child of the arguments too.
    let first = || Some(asked.call.child(fields().arguments)?.child_at(1)?.text().into());
    let row = |kind, target| row(kind, name.to_owned(), target, line);
    let calling = |target| DataSource { calls: callback_calls(index, asked.call), order: vec![("calls", "target")], ..row("state", target) };
    if is_state_hook(name) || is_reactive(name) {
        push(sources, row("state", None));
    } else if matches!(name, "useEffect" | "useLayoutEffect") || is_lifecycle_hook(name) {
        push(sources, calling(None));
    } else if is_watcher(name) {
        push(sources, calling(first()));
    } else if is_context_hook(name) {
        push(sources, row("context", first()));
    } else if is_store_hook(name) {
        push(sources, row("store", None));
        if matches!(name, "useSWR" | "useSWRImmutable") {
            sources.extend(requested_key(index, asked.call));
        }
    } else if is_vue_macro(name) && name != "emit" {
        let props = if name == "defineProps" { declared_props(index, asked.call) } else { Vec::new() };
        let names = if props.is_empty() { vec![name.to_owned().into()] } else { props };
        names.into_iter().for_each(|name| push(sources, DataSource { name, ..row("prop", None) }));
    }
}

/// The request that the key of SWR is.
fn requested_key<'t>(index: &Index<'t>, call: Node<'t>) -> Option<DataSource<'t>> {
    let key = argument(call, 0)?;
    let key = if key.is(kinds().array) { key.named_child(0)? } else { key };
    let resolved = resolve_url_arg(index, key).filter(|resolved| looks_like_url(&resolved.url))?;
    Some(ds(DataSource {
        column: Some(index.column(call)),
        base_env: resolved.base_env.filter(|base| !base.is_empty()),
        order: vec![("baseEnv", "column")],
        ..row("api-call", "GET", Some(resolved.url), index.line(call))
    }))
}

// port: src/extractors/plugins/javascript/data-sources.ts#STATE_HOOKS@a97d7b27ba54
fn is_state_hook(name: &str) -> bool {
    matches!(name, "useState" | "useReducer" | "useRef" | "useMemo" | "useCallback" | "useDeferredValue" | "useTransition" | "useSyncExternalStore")
}

// port: src/extractors/plugins/javascript/data-sources.ts#CONTEXT_HOOKS@687becfe9109
fn is_context_hook(name: &str) -> bool {
    name == "useContext"
}

// port: src/extractors/plugins/javascript/data-sources.ts#STORE_HOOKS@a0570f82674c
fn is_store_hook(name: &str) -> bool {
    matches!(
        name,
        "useSelector"
            | "useStore"
            | "useDispatch"
            | "useRecoilValue"
            | "useAtom"
            | "useQuery"
            | "useSWR"
            | "useSWRImmutable"
            | "useInfiniteQuery"
            | "useMutation"
            | "defineStore"
            | "storeToRefs"
    )
}

// port: src/extractors/plugins/javascript/data-sources.ts#VUE_COMPOSITION_SOURCES@415ca0e4841d
fn is_reactive(name: &str) -> bool {
    matches!(name, "ref" | "reactive" | "computed" | "shallowRef" | "shallowReactive" | "readonly" | "toRef" | "toRefs" | "customRef")
}

// port: src/extractors/plugins/javascript/data-sources.ts#VUE_WATCHERS@fa8e85b77edc
fn is_watcher(name: &str) -> bool {
    matches!(name, "watch" | "watchEffect" | "watchPostEffect" | "watchSyncEffect")
}

// port: src/extractors/plugins/javascript/data-sources.ts#VUE_LIFECYCLE@73ab40d7faa0
fn is_lifecycle_hook(name: &str) -> bool {
    matches!(
        name,
        "onMounted"
            | "onUpdated"
            | "onUnmounted"
            | "onBeforeMount"
            | "onBeforeUpdate"
            | "onBeforeUnmount"
            | "onErrorCaptured"
            | "onActivated"
            | "onDeactivated"
            | "onServerPrefetch"
    )
}

/// What the first function among the arguments calls.
///
// port: src/extractors/plugins/javascript/data-sources.ts#getCallbackCalls@fb899ce4b9f3
fn callback_calls<'t>(index: &Index<'t>, call: Node<'t>) -> Vec<Call<'t>> {
    let k = kinds();
    let arguments = call.child(fields().arguments);
    let callback = arguments.and_then(|all| all.children().find(|argument| argument.is_one_of(&[k.arrow_function, k.function_expression])));
    callback.map(|callback| extract_calls(index, Some(callback), None).list).unwrap_or_default()
}

/// A call that reads or writes a table.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn database_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) {
    let k = kinds();
    let Some(name) = asked.name.as_deref().filter(|name| !name.is_empty()) else { return };
    let call = asked.call;
    let line = index.line(call);
    let of_table = |name: String, table: Text<'t>, access| DataSource { access, ..of_entity(row("database", name, Some(table.clone()), line), Some(table)) };
    if matches!(name, "getCollection" | "getEntry" | "getEntries")
        && asked.callee.is_some_and(|callee| callee.is(k.identifier))
        && index.text.contains("astro:content")
    {
        let collection = literal_string(index, argument(call, 0)).filter(|collection| js_regex!(r"^[\w-]+$").test(&**collection));
        if let Some(collection) = collection {
            push(sources, of_table(format!("astro.content.{name}"), collection, Some("read")));
            return;
        }
    }
    if asked.requested {
        return;
    }
    let kysely = kysely_table(index, call, name);
    let statement = if sends_statement(name) { sql::statement(argument(call, 0)) } else { None };
    // All that is written before the arguments.
    let chain = match asked.member() {
        Some(callee) if statement.is_some() || kysely.is_some() || may_name_a_table(index, callee, name) => &*code_text(index, callee),
        Some(_) => return,
        None => name,
    };
    match asked.member().and_then(|_| clients::client_kind(index, chain)) {
        Some(ClientKind::Api) => return,
        Some(ClientKind::Vectors) => {
            if let Some(VectorAccess { collection, access }) = vector_store_access(index, Some(name), call) {
                let entity = collection.clone().filter(|collection| !collection.is_empty());
                let source = of_entity(row("database", chain.to_owned(), collection, line), entity);
                push(sources, DataSource { access: Some(access), ..source });
            }
            return;
        }
        None => {}
    }
    if let Some(statement) = statement {
        sql::rows(index, statement, chain, call, sources);
        return;
    }
    if let Some(found) = (name == "from").then(|| supabase_table(call, asked.callee)).flatten() {
        let verb = found.verb.as_deref().unwrap_or("query");
        push(sources, of_table(format!("supabase.from.{verb}"), found.table, found.access));
    } else if let Some(table) = kysely {
        let access = if name == "selectFrom" { "read" } else { "write" };
        push(sources, of_table(chain.to_owned(), table, Some(access)));
    } else if let Some(model) = written_document(index, call, name, chain) {
        push(sources, of_table(chain.to_owned(), model, Some("write")));
    } else if is_orm_call(chain)
        && !models::is_of_value(index, chain, call)
        && !(matches!(name, "find" | "update") && first_arg_is_function(call))
        && !js_regex!(r"\.(?:selectFrom|insertInto|updateTable|deleteFrom|replaceInto|mergeInto)\s*\(").test(chain)
        && models::has_evidence(index, chain)
    {
        let table = drizzle_table(call, Some(name)).filter(|table| !table.is_empty());
        push(
            sources,
            DataSource {
                receiver_is_instance: models::is_of_schema(chain),
                access: models::access_of(name),
                where_fields: orm_where_fields(index, call, Some(name)),
                ..of_entity(row("database", chain.to_owned(), None, line), table)
            },
        );
    }
}

/// Whether what is written before a method can say that a call of it is one on a table, or on a client that the file makes. A
/// chain can be long, and each of its calls is asked.
fn may_name_a_table(index: &Index, callee: Node, method: &str) -> bool {
    let is_of_table = models::is_method(method) || models::writes_document(method) || matches!(method, "find" | "all" | "findBy" | "from");
    // A handle of a database takes any method.
    let head = callee.text().split('.').next().unwrap_or_default();
    let is_handle = || ["prisma", "db", "client", "Repository"].into_iter().any(|word| head.contains(word));
    // The point may be one of a comment, with the name of the handle behind it.
    let holds_comment = || {
        let comments = index.comments();
        let next = comments.partition_point(|(start, _)| *start < callee.start());
        comments.get(next).is_some_and(|(start, _)| *start < callee.start() + head.len())
    };
    is_of_table || !index.client_kinds().is_empty() || is_handle() || holds_comment()
}

/// The document whose own row a method of it writes: `await club.save()`.
fn written_document<'t>(index: &Index<'t>, call: Node<'t>, method: &str, chain: &str) -> Option<Text<'t>> {
    let is_document = models::writes_document(method) && js_regex!(r"^[a-z_$][\w$]*\.\w+$").test(chain);
    is_document.then(|| models::model_of_document(index, call, chain.split('.').next()?)).flatten()
}

/// A method of a driver whose first argument can be a statement.
///
// port: src/extractors/plugins/javascript/data-sources.ts#RAW_SQL_VERBS@630143483240
fn sends_statement(method: &str) -> bool {
    matches!(
        method,
        "query"
            | "execute"
            | "exec"
            | "prepare"
            | "run"
            | "all"
            | "get"
            | "any"
            | "one"
            | "oneOrNone"
            | "many"
            | "manyOrNone"
            | "none"
            | "raw"
            | "unsafe"
            | "$queryRaw"
            | "$queryRawUnsafe"
            | "$executeRaw"
            | "$executeRawUnsafe"
    )
}

/// The table that a clause of Kysely names. One that is read and that the query itself defines is none.
///
// port: src/extractors/plugins/javascript/data-sources.ts#KYSELY_TABLE_VERBS@b1707f93c98d
fn kysely_table<'t>(index: &Index<'t>, call: Node<'t>, method: &str) -> Option<Text<'t>> {
    if !matches!(method, "selectFrom" | "insertInto" | "updateTable" | "deleteFrom" | "replaceInto" | "mergeInto") {
        return None;
    }
    let written = literal_string(index, argument(call, 0))?;
    let table = js_regex!(r"^([A-Za-z_]\w*(?:\.\w+)*)(?:\s+as\s+\w+)?$").first_group(&*written)?;
    let is_defined = method == "selectFrom" && index.kysely_tables().contains(table);
    (!is_defined).then(|| table.rsplit('.').next().unwrap_or_default().to_owned().into())
}

/// The names of the tables that the queries of Kysely in this file define for themselves.
pub fn kysely_tables<'t>(index: &Index<'t>) -> Names<'t> {
    let defined = js_regex!(r#"\.with(?:Recursive)?\s*\(\s*['"`](\w+)"#, "g").match_all(index.text);
    defined.filter_map(|defined| Some(defined.get(1)?.into())).collect()
}

/// A slice of RTK Query, and the base of its addresses.
///
// port: src/extractors/plugins/javascript/data-sources.ts#rtkEvidence@e541eb44d526
pub fn rtk_evidence<'t>(index: &Index<'t>) -> RtkEvidence<'t> {
    if !js_regex!(r"\bcreateApi\s*\(|\.injectEndpoints\s*\(").test(index.text) {
        return RtkEvidence::default();
    }
    let base = js_regex!(r#"fetchBaseQuery\s*\(\s*\{[^}]*?\bbaseUrl\s*:\s*['"`]([^'"`$]*)['"`]"#).first_group(index.text);
    RtkEvidence { slice: true, base: base.unwrap_or_default().into() }
}

/// The string that an object holds under the first key that is asked for, as it is written.
///
// port: src/extractors/plugins/javascript/data-sources.ts#optionString@2443e7c46532
pub fn option_string<'t>(object: Node<'t>, key: &dyn Fn(&str) -> bool) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let pair = object.named_children().find(|pair| pair.is(k.pair) && key(strip_quotes(pair.text_of(f.key).unwrap_or_default())))?;
    let value = pair.child(f.value).filter(|value| value.is_one_of(&[k.string, k.template_string]))?;
    Some(strip_quotes(value.text()).into())
}

/// The name that `refetch` of a query is given.
///
// port: src/extractors/plugins/javascript/data-sources.ts#refetchBinding@8249bb17a51f
pub fn refetch_binding<'t>(pattern: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let is_whole = |part: &Node| part.is(k.shorthand_property_identifier_pattern) && part.text() == "refetch";
    let is_renamed = |part: &Node| part.is(k.pair_pattern) && part.text_of(f.key) == Some("refetch");
    let part = pattern.named_children().find(|part| is_whole(part) || is_renamed(part))?;
    if is_whole(&part) {
        Some(part)
    } else {
        part.child_of(f.value, k.identifier)
    }
}

/// What a function returns, without what the functions in it do.
///
// port: src/extractors/plugins/javascript/data-sources.ts#returnedValues@349f802fabd4
pub fn returned_values<'t>(index: &Index<'t>, function: Node<'t>) -> Vec<Node<'t>> {
    let k = kinds();
    let Some(body) = function.child(fields().body) else { return Vec::new() };
    if !body.is(k.statement_block) {
        return if body.is(k.parenthesized_expression) { body.named_child(0) } else { Some(body) }.into_iter().collect();
    }
    let own = enclosing_function_node(index, body);
    let returns = index.below(body, k.return_statement).filter(|at| enclosing_function_node(index, *at) == own);
    let values = returns.filter_map(|at| at.named_child(0));
    values.map(|value| if value.is(k.parenthesized_expression) { value.named_child(0).unwrap_or(value) } else { value }).collect()
}

/// How a client hands over the body of an answer.
///
// port: src/extractors/plugins/javascript/data-sources.ts#bodyStyleOf@75de23d603d2
fn body_style(client: &str) -> BodyStyle {
    if js_regex!(r"^(?:fetch|ky)$", "i").test(client) {
        BodyStyle::Json
    } else if matches!(client, "$fetch" | "ofetch") {
        BodyStyle::Direct
    } else {
        BodyStyle::Data
    }
}

/// The fields of the answer that are read.
///
// port: src/extractors/plugins/javascript/data-sources.ts#readsFor@f7b1d6274d81
pub fn reads_for<'t>(index: &Index<'t>, node: Node<'t>, name: &str) -> Vec<Text<'t>> {
    response_reads_of(index, node, body_style(name))
}

/// The fields that the type of the answer asks for.
///
// port: src/extractors/plugins/javascript/data-sources.ts#expectedFor@3298fa3a7ee6
pub fn expected_for<'t>(index: &Index<'t>, node: Node<'t>, name: &str) -> Vec<Text<'t>> {
    expected_response_fields_of(index, node, body_style(name))
}

/// A queue by its address, by the setting that holds this, or by the name of a variable.
///
// port: src/extractors/plugins/javascript/data-sources.ts#queueTarget@9cd83c5095c7
pub fn queue_target<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    let k = kinds();
    if let Some(address) = stated(index, node) {
        let last = address.rsplit(['/', ':']).find(|part| !part.is_empty()).map(str::to_owned);
        return Some(last.map_or(address, Text::from));
    }
    let node = node?;
    let setting = js_regex!(r#"^process\.env\.([A-Za-z_][\w]*)$|^process\.env\[['"]([^'"]+)['"]\]$"#).exec(node.text(), 0);
    if let Some(setting) = setting {
        return setting.first_of(1..=2).map(Text::from);
    }
    node.is_one_of(&[k.identifier, k.member_expression]).then(|| node.text().rsplit('.').next().unwrap_or_default().into())
}

/// The names that hold an emitter which the file makes, and `this` where a class of it is one.
///
// port: src/extractors/plugins/javascript/data-sources.ts#emitterReceivers@2a59fd96316d
fn emitters(text: &str) -> Names<'_> {
    let made = js_regex!(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:new\s+(?:\w+\.)?EventEmitter\d*\b|mitt\s*\()", "g");
    let mut names: Names = made.match_all(text).filter_map(|made| Some(made.get(1)?.into())).collect();
    if js_regex!(r"\bclass\s+\w+\s+extends\s+(?:\w+\.)?EventEmitter\b").test(text) {
        names.insert("this".into());
    }
    names
}

/// The queues of Bull by the names that hold them.
fn bull_queues(text: &str) -> LookupMap<Text<'_>, Text<'_>> {
    let made = js_regex!(
        r#"(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*(?:new\s+)?(?:Queue|Bull)\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]"#,
        "g"
    );
    let injected = js_regex!(r#"@InjectQueue\(\s*['"`]([^'"`]+)['"`]\s*\)\s*(?:(?:private|protected|public|readonly)\s+)*([A-Za-z_$][\w$]*)"#, "g");
    let mut queues = LookupMap::new();
    for (names, holder, queue) in [(made, 1, 2), (injected, 2, 1)] {
        for found in names.match_all(text) {
            queues.insert(found.get(holder).unwrap_or_default().into(), found.get(queue).unwrap_or_default().into());
        }
    }
    queues
}

/// The packages for messages that a file loads, and what it holds of them.
///
// port: src/extractors/plugins/javascript/data-sources.ts#mqEvidence@b4ffdeaa7573
// port: src/extractors/plugins/javascript/data-sources.ts#BULL_IMPORT_RE@934dc8309e53
// port: src/extractors/plugins/javascript/data-sources.ts#SOCKET_IO_IMPORT_RE@366b5d0ba7d1
// port: src/extractors/plugins/javascript/data-sources.ts#PHOENIX_IMPORT_RE@3b4af0bc4e23
pub fn mq_evidence<'t>(index: &Index<'t>) -> MqEvidence<'t> {
    let text = index.text;
    let loads_bull = js_regex!(r#"(?:from\s*|require\(\s*)['"](?:bullmq|bull|@nestjs\/bullmq|@nestjs\/bull)['"]"#).test(text);
    let loads_phoenix = js_regex!(r#"(?:from\s*|require\(\s*)['"]phoenix['"]"#).test(text);
    MqEvidence {
        bull_queues: loads_bull.then(|| bull_queues(text)),
        socket_io: js_regex!(r#"(?:from\s*|require\(\s*)['"]socket\.io(?:-client)?['"]"#).test(text),
        phoenix_channels: loads_phoenix.then(|| topics::phoenix_channels(text)),
        nest_events: js_regex!(r#"['"]@nestjs\/event-emitter['"]"#).test(text),
        dapr: js_regex!(r#"(?:from\s*|require\(\s*)['"]@dapr\/dapr['"]"#).test(text),
        emitters: emitters(text),
        redis: js_regex!(r#"(?:from\s*|require\(\s*)['"](?:redis|ioredis|@redis\/client)['"]"#).test(text),
        mqtt: js_regex!(r#"(?:from\s*|require\(\s*)['"](?:mqtt|async-mqtt|precompiled-mqtt)['"]"#).test(text),
    }
}

/// A row whose addresses name the class of `this` without the cast around it.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.ds@52ac068db901
pub fn ds<'t>(source: DataSource<'t>) -> DataSource<'t> {
    let is_of_class = |target: &Text| target.contains("this.constructor");
    let mut source = source;
    source.target = source.target.map(|target| if is_of_class(&target) { uncast_constructor(target) } else { target });
    if source.target_alternatives.iter().any(is_of_class) {
        source.target_alternatives = source.target_alternatives.into_iter().map(uncast_constructor).collect();
    }
    source
}

/// The fields that a query compares: those of `where`, or of the first argument where the method takes a bare filter.
///
// port: src/extractors/plugins/javascript/data-sources.ts#ormWhereFields@9ccfa5bb5aed
// port: src/extractors/plugins/javascript/data-sources.ts#QUERY_OPTION_KEYS@5af619d3832a
pub fn orm_where_fields<'t>(index: &Index<'t>, call: Node<'t>, name: Option<&str>) -> Vec<WhereField<'t>> {
    let (k, f) = (kinds(), fields());
    let first = call.child(f.arguments).and_then(|all| all.named_children().find(|argument| !argument.is(k.comment)));
    let (Some(first), Some(name)) = (first.filter(|first| first.is(k.object)), name) else { return Vec::new() };
    let options: Vec<_> =
        first.named_children().filter(|option| option.is(k.pair)).map(|option| (bare_key(option.text_of(f.key).unwrap_or_default()), option)).collect();
    let is_option = |key: &str| {
        matches!(
            key,
            "where"
                | "select"
                | "include"
                | "data"
                | "orderBy"
                | "order"
                | "skip"
                | "take"
                | "cursor"
                | "distinct"
                | "relations"
                | "limit"
                | "offset"
                | "attributes"
                | "create"
                | "update"
        )
    };
    let takes_filter = js_regex!(
        r"^(?:find|findOne|findBy|findOneBy|findOneByOrFail|findOneOrFail|count|countBy|countDocuments|exists|existsBy|exist|delete|deleteOne|deleteMany|updateOne|updateMany|findOneAndUpdate|findOneAndDelete|findOneAndReplace|replaceOne)$"
    );
    let filter = match options.iter().find(|(key, _)| *key == "where") {
        Some((_, option)) => option.child_of(f.value, k.object),
        None => (!options.iter().any(|(key, _)| is_option(key)) && takes_filter.test(name)).then_some(first),
    };
    let origins = filter.and_then(|filter| filter_origins(index, filter)).unwrap_or_default();
    origins.into_iter().map(|of| WhereField { field: of.field, origin: of.origin, transform: of.transform }).collect()
}

// port: src/extractors/plugins/javascript/data-sources.ts#firstArgIsFunction@c1690275667f
pub fn first_arg_is_function(call: Node<'_>) -> bool {
    argument(call, 0).is_some_and(|first| first.is_one_of(&[kinds().arrow_function, kinds().function_expression]))
}

/// What a method is called on, one step before it: `http` of `this.http.get`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#directReceiver@8671ca384568
pub fn direct_receiver<'t>(function: Node<'t>) -> Option<Text<'t>> {
    let object = function.child(fields().object)?;
    if object.is(kinds().identifier) {
        return Some(object.text().into());
    }
    default_instance(object).or_else(|| member_of_this(object)).map(Text::from)
}

fn member_of_this<'t>(node: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let is_own = node.is(k.member_expression) && node.child_of(f.object, k.this).is_some();
    is_own.then(|| node.text_of(f.property)).flatten()
}

/// The client that is used where the caller hands over none: `(options.client ?? client)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#defaultInstance@e4bf1cb047ee
fn default_instance<'t>(node: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let choice = node.is(k.parenthesized_expression).then(|| node.named_child(0)).flatten().filter(|choice| choice.is(k.binary_expression))?;
    let right = choice.child_of(f.right, k.identifier)?;
    matches!(choice.text_of(f.operator), Some("??" | "||")).then(|| right.text())
}

/// The object of jQuery that a member is one of.
fn is_of_jquery(function: Node) -> bool {
    let (k, f) = (kinds(), fields());
    function.is(k.member_expression) && function.child_of(f.object, k.identifier).is_some_and(|object| matches!(object.text(), "$" | "jQuery"))
}

/// The verb of a short form of jQuery: `$.getJSON`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#jqueryShorthandVerb@4ea72b802969
// port: src/extractors/plugins/javascript/data-sources.ts#JQUERY_SHORTHANDS@a38848b01441
pub fn jquery_shorthand_verb(function: Option<Node<'_>>, leaf: &str) -> Option<&'static str> {
    function.filter(|function| is_of_jquery(*function))?;
    match leaf {
        "get" | "getJSON" => Some("get"),
        "post" => Some("post"),
        _ => None,
    }
}

// port: src/extractors/plugins/javascript/data-sources.ts#isJQueryAjax@193a83cee7d1
pub fn is_jquery_ajax(function: Option<Node<'_>>) -> bool {
    function.is_some_and(|function| is_of_jquery(function) && function.text_of(fields().property) == Some("ajax"))
}

/// What stands before a chain of calls whose members all have such a name.
fn before_chain<'t>(function: Node<'t>, is_link: impl Fn(&str) -> bool) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut object = function.child(f.object)?;
    while object.is(k.call_expression) {
        let inner = object.child_of(f.function, k.member_expression).filter(|inner| is_link(inner.text_of(f.property).unwrap_or_default()))?;
        object = inner.child(f.object)?;
    }
    Some(object)
}

/// The name that a chain of `.on(…)` begins with.
///
// port: src/extractors/plugins/javascript/data-sources.ts#onChainRoot@a48fe1b891c3
pub fn on_chain_root<'t>(function: Node<'t>) -> Option<Text<'t>> {
    let root = before_chain(function, |link| matches!(link, "on" | "once" | "off"))?;
    root.is(kinds().identifier).then(|| root.text().into())
}

/// The socket before the rooms that are chosen: `server` of `this.server.to(room).emit`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#socketTarget@5d521727665c
pub fn socket_target<'t>(function: Node<'t>) -> Option<Text<'t>> {
    let root = before_chain(function, |link| matches!(link, "to" | "in" | "of" | "except" | "volatile" | "compress" | "timeout"))?;
    let name = if root.is(kinds().identifier) { Some(root.text()) } else { member_of_this(root) };
    name.map(Text::from)
}

/// The names that the innermost function around a node takes as parameters.
///
// port: src/extractors/plugins/javascript/data-sources.ts#enclosingParameters@56f8250ca6fb
pub fn enclosing_parameters<'t>(index: &Index<'t>, node: Node<'t>) -> Names<'t> {
    let (k, f) = (kinds(), fields());
    let function = enclosing_function_node(index, node);
    let Some(taken) = function.and_then(|function| function.child(f.parameters).or_else(|| function.child(f.parameter))) else {
        return Names::default();
    };
    if taken.is(k.identifier) {
        return Names::from_iter([taken.text().into()]);
    }
    let names = taken.named_children().filter_map(|parameter| {
        if parameter.is(k.identifier) {
            Some(parameter)
        } else {
            parameter.child(f.pattern).or_else(|| parameter.child(f.left)).filter(|name| name.is(k.identifier))
        }
    });
    names.map(|name| name.text().into()).collect()
}

/// The name that a chain of members begins with.
///
// port: src/extractors/plugins/javascript/data-sources.ts#memberRoot@37d1b5237e99
pub fn member_root<'t>(function: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut object = function.child(f.object)?;
    while object.is(k.member_expression) {
        object = object.child(f.object)?;
    }
    let name = if object.is(k.identifier) { Some(object.text()) } else { default_instance(object) };
    name.map(Text::from)
}

/// The last part of the name of what is called.
///
// port: src/extractors/plugins/javascript/data-sources.ts#calleeLeaf@b4e42a708499
pub fn callee_leaf<'t>(function: Option<Node<'t>>) -> Option<Text<'t>> {
    let k = kinds();
    let function = function?;
    if function.is(k.identifier) {
        return Some(function.text().into());
    }
    function.is(k.member_expression).then(|| function.text_of(fields().property)).flatten().map(Text::from)
}

/// What a call does to a collection of a store of vectors.
///
// port: src/extractors/plugins/javascript/data-sources.ts#vectorStoreAccess@d3d27d7a1792
// port: src/extractors/plugins/javascript/data-sources.ts#VECTOR_READS@d5ad0d366b71
// port: src/extractors/plugins/javascript/data-sources.ts#VECTOR_WRITES@88bd7b6adf96
pub fn vector_store_access<'t>(index: &Index<'t>, verb: Option<&str>, call: Node<'t>) -> Option<VectorAccess<'t>> {
    let k = kinds();
    let verb = verb?;
    let access = if js_regex!(r"^(?:search|searchBatch|query|queryPoints|queryBatch|retrieve|scroll|count|recommend|discover|getCollection|get|collectionExists|facet)$").test(verb) {
        "read"
    } else if js_regex!(r"^(?:upsert|delete|deletePoints|createCollection|recreateCollection|deleteCollection|updateCollection|setPayload|overwritePayload|deletePayload|clearPayload|updateVectors|deleteVectors|batchUpdate|createPayloadIndex|deletePayloadIndex|insert|add|update)$").test(verb) {
        "write"
    } else {
        return None;
    };
    let first = argument(call, 0);
    let collection = match first {
        Some(first) if first.is_one_of(&[k.string, k.template_string]) => Some(strip_quotes(first.text()).into()),
        Some(first) if first.is(k.object) => {
            let named = ["collection_name", "collectionName", "name"].into_iter().find_map(|key| object_prop_value(first, key));
            literal_string(index, named)
        }
        _ => None,
    };
    Some(VectorAccess { collection: collection.filter(|name: &Text| name.is_empty() || js_regex!(r"^[\w.-]+$").test(&**name)), access })
}

/// The table of `supabase.from("clubs")`. The verb behind it says what is done.
///
// port: src/extractors/plugins/javascript/data-sources.ts#supabaseTable@f44f042e93b3
pub fn supabase_table<'t>(call: Node<'t>, function: Option<Node<'t>>) -> Option<SupabaseTable<'t>> {
    let (k, f) = (kinds(), fields());
    let function = function.filter(|function| function.is(k.member_expression))?;
    if !js_regex!(r"supabase", "i").test(function.text_of(f.object).unwrap_or_default()) {
        return None;
    }
    let table = argument(call, 0).filter(|argument| argument.is_one_of(&[k.string, k.template_string]))?;
    let table = strip_quotes(table.text());
    if !js_regex!(r"^[A-Za-z_][\w.]*$").test(table) {
        return None;
    }
    let verb = call.parent().filter(|parent| parent.is(k.member_expression)).and_then(|member| member.text_of(f.property));
    let access = match verb {
        Some("select") => Some("read"),
        Some("insert" | "update" | "upsert" | "delete") => Some("write"),
        _ => None,
    };
    Some(SupabaseTable { table: table.into(), verb: verb.map(Text::from), access })
}

/// Whether one side of a choice is `fetch` itself.
///
// port: src/extractors/plugins/javascript/data-sources.ts#fetchOperand@99f1d01c6204
// port: src/extractors/plugins/javascript/data-sources.ts#FETCH_OPERAND_RE@0d60a74946d4
pub fn fetch_operand<'t>(expression: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let sides = |choice: Node<'t>| [choice.child(f.right), choice.child(f.left)].into_iter().flatten();
    let mut open: Vec<Node> = sides(expression).collect();
    while let Some(node) = open.pop() {
        if node.is(k.parenthesized_expression) {
            open.extend(node.named_child(0));
        } else if node.is(k.binary_expression) && matches!(node.text_of(f.operator), Some("??" | "||")) {
            open.extend(sides(node));
        } else if js_regex!(r"^\(?\s*(?:(?:globalThis|window|self|global)\s*\??\.\s*)?fetch\s*\)?$").test(trim(node.text())) {
            return true;
        }
    }
    false
}

/// A name of a client for requests.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isHttpRoot@caefbe8bb488
// port: src/extractors/plugins/javascript/data-sources.ts#HTTP_ROOTS@5c31d66b15f6
pub fn is_http_root(name: &str) -> bool {
    let name = name.to_lowercase();
    matches!(&*name, "axios" | "request" | "ajax" | "needle" | "got") || name.contains("fetch") || name.contains("http")
}

// port: src/extractors/plugins/javascript/data-sources.ts#looksLikeUrl@6d86772c9b40
pub fn looks_like_url(text: &str) -> bool {
    text.contains('/') || js_regex!(r"^https?:", "i").test(text)
}

/// Whether a text is an address from its beginning on, and does not only have a slash in it.
///
// port: src/extractors/plugins/javascript/data-sources.ts#urlShaped@722feafa1a10
pub fn url_shaped(text: &str) -> bool {
    js_regex!(r"^(?:\.{0,2}\/|[a-z][\w+.-]*:\/\/|\$\{[^}]+\}\/)", "i").test(text)
}

/// Whether an address ends in a file of source code, or in a name in one.
///
// port: src/extractors/plugins/javascript/data-sources.ts#namesSourceSymbol@91d2e77e6d16
pub fn names_source_symbol(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    let last = path.rsplit('/').next().unwrap_or_default();
    js_regex!(r"\.(?:tsx?|mts|cts|py|rb|go|java|kt|cs|rs|swift|scala|c|cc|cpp|h|hpp)$", "i").test(last) || js_regex!(r"^[^:]+\.\w+:\w").test(last)
}

/// Whether a name is written as that of a class and is none of the language's own.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isModelLikeRoot@d4a9691f9d38
// port: src/extractors/plugins/javascript/data-sources.ts#CAP_BUILTINS@18afd240f9fd
pub fn is_model_like_root(segment: &str) -> bool {
    let is_own = matches!(
        segment,
        "Array"
            | "Object"
            | "Math"
            | "JSON"
            | "Promise"
            | "Map"
            | "Set"
            | "WeakMap"
            | "WeakSet"
            | "Date"
            | "String"
            | "Number"
            | "Boolean"
            | "Symbol"
            | "BigInt"
            | "Reflect"
            | "Proxy"
            | "Error"
            | "RegExp"
            | "Function"
            | "Infinity"
            | "NaN"
            | "Image"
            | "Audio"
            | "Intl"
            | "Buffer"
    );
    segment.starts_with(|first: char| first.is_ascii_uppercase()) && segment.chars().all(is_word) && !is_own
}

/// The names of a chain before its first arguments, type arguments or index.
///
// port: src/extractors/plugins/javascript/data-sources.ts#chainHead@ba8f12cd523a
pub fn chain_head(name: &str) -> Text<'_> {
    without_space(name.split(['[', '(', '<']).next().unwrap_or_default())
}

/// Whether the names of a chain read as those of a call on a table.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isOrmCall@f4d092494326
// port: src/extractors/plugins/javascript/data-sources.ts#CLIENT_API_SEGMENT@d6c6c38e8183
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_ROOTS@3557b4f264ab
// port: src/extractors/plugins/javascript/data-sources.ts#NON_ACCESS_LEAVES@798a847953b4
pub fn is_orm_call(name: &str) -> bool {
    let parts: Vec<&str> = name.split('.').collect();
    let [.., receiver, leaf] = parts[..] else { return false };
    let root = parts[0];
    let is_of_client = |segment: &&str| {
        let segment = segment.split('<').next().unwrap_or_default();
        js_regex!(r"^(?:interceptors|setConfig|getConfig|getQueryData|getQueriesData|setQueryData|setQueriesData|invalidateQueries|removeQueries|cancelQueries|prefetchQuery|fetchQuery|ensureQueryData|refetchQueries|resetQueries|getQueryCache|getMutationCache)$").test(segment)
    };
    if is_server_router(root) || is_http_root(root) || parts[1..].iter().any(is_of_client) {
        return false;
    }
    // What a reference holds under such a name is anything.
    let is_trusted = (matches!(root, "prisma" | "db" | "client") || root.ends_with("Repository")) && !matches!(parts[1], "value" | "current");
    if !is_trusted && parts[..parts.len() - 1].iter().any(|segment| segment.contains('(') || is_builtin_object(segment)) {
        return false;
    }
    match leaf {
        "delete" => chain_has_orm_evidence(&parts) || is_model_like_root(receiver),
        leaf if models::is_method(leaf) => true,
        "find" | "all" | "findBy" if is_model_like_root(receiver) => true,
        "postMessage" | "addEventListener" | "removeEventListener" | "dispatchEvent" | "on" | "off" | "once" | "emit" | "focus" | "navigate" | "contains" => {
            false
        }
        _ => is_trusted,
    }
}

/// A name that the server of an application or a part of it has.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#SERVER_ROUTER_OBJECTS@fdcfbd2d27df
fn is_server_router(name: &str) -> bool {
    matches!(name, "app" | "router" | "route" | "server" | "Router")
}

/// An object of the browser or the language whose methods are called like those of an ORM.
///
// port: src/extractors/plugins/javascript/data-sources.ts#DOM_BUILTIN_RECEIVERS@3a3a4c1af29d
fn is_builtin_object(name: &str) -> bool {
    matches!(
        &*name.to_lowercase(),
        "classlist"
            | "style"
            | "dataset"
            | "document"
            | "documentelement"
            | "window"
            | "location"
            | "history"
            | "navigator"
            | "console"
            | "localstorage"
            | "sessionstorage"
            | "math"
            | "json"
            | "object"
            | "array"
            | "string"
            | "number"
            | "boolean"
            | "date"
            | "promise"
            | "map"
            | "set"
            | "weakmap"
            | "weakset"
            | "reflect"
            | "symbol"
            | "element"
            | "node"
            | "event"
            | "e"
            | "evt"
    )
}

/// The table that Drizzle is given: `db.insert(clubs).values(…)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#drizzleTable@eacda227543c
pub fn drizzle_table<'t>(node: Node<'t>, name: Option<&str>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if !matches!(name, Some("insert" | "update" | "delete")) {
        return None;
    }
    let next = node.parent().filter(|parent| parent.is(k.member_expression)).and_then(|member| member.text_of(f.property));
    if !matches!(next, Some("values" | "set" | "where" | "returning")) {
        return None;
    }
    let table = argument(node, 0).filter(|table| table.is_one_of(&[k.identifier, k.member_expression]))?;
    table.text().rsplit('.').next().map(Text::from)
}

fn is_prop(name: &str) -> bool {
    js_regex!(r"^[\w$-]+$").test(name)
}

/// The names in an object or in a list of props.
///
// port: src/extractors/plugins/javascript/data-sources.ts#propNamesOf@ab367724d1c6
pub fn prop_names_of<'t>(index: &Index<'t>, value: Option<Node<'t>>) -> Vec<Text<'t>> {
    let k = kinds();
    let Some(value) = value else { return Vec::new() };
    let names: Vec<Text> = if value.is(k.object) {
        value.named_children().filter_map(|member| option_key(index, member)).collect()
    } else if value.is(k.array) {
        value.named_children().filter(|name| name.is(k.string)).map(|name| unquoted(name.text()).into()).collect()
    } else {
        Vec::new()
    };
    names.into_iter().filter(|name| is_prop(name)).collect()
}

/// The key of a member of an object.
///
// port: src/extractors/plugins/javascript/data-sources.ts#optionKey@50561bb6b978
pub fn option_key<'t>(_: &Index<'t>, member: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let key = if member.is(k.pair) {
        member.child(f.key)?
    } else if member.is(k.method_definition) {
        member.child(f.name)?
    } else {
        member
    };
    let is_name = key.is_one_of(&[k.property_identifier, k.string]) && key != member || key.is(k.shorthand_property_identifier);
    is_name.then(|| bare_key(key.text()).into())
}

/// Whether an object holds the options of a component, and says which props or data it has.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isOptionsComponent@495ca8402bec
pub fn is_options_component<'t>(index: &Index<'t>, object: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(parent) = object.parent() else { return false };
    let is_component = parent.is(k.export_statement)
        || parent.is(k.arguments)
            && match parent.parent().and_then(|call| call.text_of(f.function)) {
                Some("defineComponent" | "Vue.extend") => true,
                Some("Vue.component") => parent.named_child(1) == Some(object),
                _ => false,
            };
    is_component && object.named_children().any(|member| matches!(option_key(index, member).as_deref(), Some("props" | "data")))
}

/// The keys of the object that `data` returns.
///
// port: src/extractors/plugins/javascript/data-sources.ts#dataKeysOf@c5d87e1f379b
pub fn data_keys_of<'t>(index: &Index<'t>, member: Node<'t>) -> Vec<Text<'t>> {
    let keys = returned_object(member).into_iter().flat_map(|object| object.named_children()).filter_map(|member| option_key(index, member));
    keys.filter(|key| js_regex!(r"^[\w$]+$").test(&**key)).collect()
}

fn inside(node: Node<'_>) -> Option<Node<'_>> {
    if node.is(kinds().parenthesized_expression) {
        node.named_child(0)
    } else {
        Some(node)
    }
}

fn returned_object(member: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let function = if member.is(k.pair) { member.child(f.value)? } else { Some(member).filter(|member| member.is(k.method_definition))? };
    let body = inside(function.child(f.body)?)?;
    let value = if body.is(k.statement_block) {
        let last = body.named_children().filter(|statement| statement.is(k.return_statement)).last()?;
        inside(last.named_child(0)?)?
    } else {
        body
    };
    value.is(k.object).then_some(value)
}

/// The keys of a store that a helper of Vuex is given, with the module before them.
///
// port: src/extractors/plugins/javascript/data-sources.ts#mappedStoreKeys@a632d3df5c03
pub fn mapped_store_keys<'t>(index: &Index<'t>, call: Node<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let arguments: Vec<Node> = call.child(f.arguments).into_iter().flat_map(|all| all.named_children()).filter(|argument| !argument.is(k.comment)).collect();
    let Some(map) = arguments.last() else { return Vec::new() };
    let module = if arguments.len() > 1 {
        let Some(module) = literal_string(index, Some(arguments[0])) else { return Vec::new() };
        Some(module).filter(|module| !module.is_empty())
    } else {
        None
    };
    let keys: Vec<Text> = if map.is(k.array) {
        map.named_children().filter_map(|key| stated(index, Some(key))).collect()
    } else if map.is(k.object) {
        let members = map.named_children().filter_map(|member| Some((option_key(index, member).filter(|key| !key.is_empty())?, member)));
        members.map(|(key, member)| literal_string(index, member.is(k.pair).then(|| member.child(f.value)).flatten()).unwrap_or(key)).collect()
    } else {
        Vec::new()
    };
    let Some(module) = module else { return keys };
    keys.into_iter().map(|key| format!("{module}/{key}").into()).collect()
}

/// The props that `defineProps` is given: the keys of an object, the strings of a list or the members of a type.
///
// port: src/extractors/plugins/javascript/data-sources.ts#declaredProps@e52827eb4aa2
pub fn declared_props<'t>(index: &Index<'t>, call: Node<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let given = call.child(f.arguments).and_then(|all| all.named_children().find(|argument| !argument.is(k.comment)));
    if given.is_some() {
        return prop_names_of(index, given);
    }
    let types = call.child(f.type_arguments).or_else(|| call.named_children().find(|child| child.is(k.type_arguments)));
    let literal = types.and_then(|types| types.named_children().find(|of| of.is(types::kinds().object_type)));
    let members = literal.into_iter().flat_map(|literal| literal.named_children()).filter(|member| member.is(types::kinds().property_signature));
    members.filter_map(|member| Some(bare_key(member.text_of(f.name)?))).filter(|name| is_prop(name)).map(Text::from).collect()
}

/// Whether the holes of an address read a `this` that is not the one of the class around: a plain function is given its own.
///
// port: src/extractors/plugins/javascript/data-sources.ts#unboundThisHole@5441b69c3cc5
pub fn unbound_this_hole<'t>(node: Node<'t>, url: &str, alternatives: &[Text<'t>]) -> bool {
    let k = kinds();
    if !url.contains("${this.") && !alternatives.iter().any(|url| url.contains("${this.")) {
        return false;
    }
    let of_class = [k.method_definition, k.class_body, k.public_field_definition];
    let with_own_this = [k.function_expression, k.function_declaration, k.generator_function, k.generator_function_declaration];
    let owner = node.around().find(|around| around.is_one_of(&of_class) || around.is_one_of(&with_own_this));
    owner.is_some_and(|owner| owner.is_one_of(&with_own_this))
}
