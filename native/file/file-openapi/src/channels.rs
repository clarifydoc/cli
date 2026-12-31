//! What a document says is sent and received over a message bus, and the messages as entities.

use std::borrow::Cow;

use file_core::{call_head, Class, Node, Record, Relation};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, Writer};

use crate::schemas::{entity, named_schemas, ref_name, relations};

/// The names that code has for the systems that these protocols are spoken with. Any other is called by its protocol.
// port: src/extractors/plugins/openapi/asyncapi.ts#BROKER_BY_PROTOCOL@65e578f413c4
const BROKERS: [(&str, &str); 13] = [
    ("kafka", "kafka"),
    ("kafka-secure", "kafka"),
    ("amqp", "amqp"),
    ("amqps", "amqp"),
    ("mqtt", "mqtt"),
    ("mqtts", "mqtt"),
    ("secure-mqtt", "mqtt"),
    ("sqs", "sqs"),
    ("sns", "sns"),
    ("redis", "redis"),
    ("nats", "nats"),
    ("jms", "jms"),
    ("stomp", "stomp"),
];

// port: src/extractors/plugins/openapi/asyncapi.ts#brokerOfProtocol@caf1d01e81c0
fn broker_of(protocol: &str) -> Option<Cow<'static, str>> {
    let protocol = trim(protocol).to_lowercase();
    match BROKERS.iter().find(|(known, _)| *known == protocol) {
        Some((_, broker)) => Some((*broker).into()),
        None => (!protocol.is_empty()).then(|| protocol.into()),
    }
}

/// A part of a reference without its `%` codes; as it is written where one of them begins no letter.
fn decoded(text: &str) -> Cow<'_, str> {
    without_codes(text).map_or(text.into(), Cow::Owned)
}

/// `decodeURIComponent`, where the text has a `%`. Nothing where that throws.
fn without_codes(text: &str) -> Option<String> {
    if !text.contains('%') {
        return None;
    }
    let mut bytes = Vec::with_capacity(text.len());
    let mut parts = text.split('%');
    bytes.extend(parts.next().unwrap_or_default().bytes());
    for part in parts {
        let digits = part.get(..2).filter(|digits| digits.bytes().all(|digit| digit.is_ascii_hexdigit()))?;
        bytes.push(u8::from_str_radix(digits, 16).ok()?);
        bytes.extend(part[2..].bytes());
    }
    // A letter whose bytes are not all there makes the whole no text.
    String::from_utf8(bytes).ok()
}

/// `/` in a key is `~1` in a reference, and `~` is `~0`.
fn unescaped<'t>(text: Cow<'t, str>, escaped: &str, sign: &str) -> Cow<'t, str> {
    if text.contains(escaped) {
        text.replace(escaped, sign).into()
    } else {
        text
    }
}

/// The key that a part of a reference names.
// port: src/extractors/plugins/openapi/asyncapi.ts#keyOf@b31ee31ff609
fn key_of(part: &str) -> Cow<'_, str> {
    unescaped(unescaped(decoded(part), "~1", "/"), "~0", "~")
}

/// What a reference in the document is to.
// port: src/extractors/plugins/openapi/asyncapi.ts#pointer@8f9e21e135f1
fn pointed<'d>(root: Node<'d>, to: Option<&str>) -> Option<Node<'d>> {
    let way = to?.strip_prefix("#/")?;
    let mut at = root;
    for part in way.split('/') {
        at = at.get(&key_of(part))?;
    }
    Some(at)
}

/// What a node is a reference to, from one to the next, or the node itself.
// port: src/extractors/plugins/openapi/asyncapi.ts#deref@02412651c681
fn resolved<'d>(root: Node<'d>, node: Node<'d>) -> Node<'d> {
    let mut at = node;
    for _ in 0..4 {
        match pointed(root, at.text("$ref")) {
            Some(next) if next != at => at = next,
            _ => break,
        }
    }
    at
}

/// The key that a reference ends with.
// port: src/extractors/plugins/openapi/asyncapi.ts#refKey@cd6f0aa189b9
fn last_key(node: Node<'_>) -> Option<Cow<'_, str>> {
    let to = node.text("$ref").filter(|to| to.starts_with("#/"))?;
    Some(key_of(to.rsplit('/').next().unwrap_or_default()))
}

/// A channel as code names it: what is filled in later is a hole.
// port: src/extractors/plugins/openapi/asyncapi.ts#addressOf@3d7ee818742d
fn address_of(address: &str, broker: Option<&str>) -> String {
    js_regex!(r"\{[^}]*\}", "g").replace(address, if broker == Some("mqtt") { "+" } else { "*" })
}

/// A message by the type of what it holds or else by its name.
type Message<'d> = Option<Cow<'d, str>>;

/// A record of the list `busContracts`: what is sent to a channel, or received from it.
pub struct Contract<'d> {
    sends: bool,
    target: String,
    line: u32,
    broker: Option<Cow<'d, str>>,
    message: Message<'d>,
}

impl Record for Contract<'_> {
    fn write(&self, out: &mut Writer) {
        let (kind, name) = if self.sends { ("queue-publish", "AsyncAPI: send") } else { ("queue-consume", "AsyncAPI: receive") };
        call_head(out, kind, name, &self.target, self.line as usize);
        out.key("fromContract").boolean(true);
        if let Some(broker) = &self.broker {
            out.key("broker").text(broker);
        }
        if let Some(message) = self.message.as_deref().filter(|message| !message.is_empty()) {
            out.key("entity").text(message);
        }
        if self.broker.as_deref() == Some("mqtt") {
            out.key("topicSyntax").text("mqtt");
        }
    }
}

/// What a document says, as far as it is read.
pub struct Channels<'d> {
    root: Node<'d>,
    /// The broker of each server by the name of that, and all of them once.
    servers: LookupMap<&'d str, Option<Cow<'d, str>>>,
    brokers: Vec<Option<Cow<'d, str>>>,
    /// The schemas and messages that are entities, each by its name.
    entities: Vec<(Cow<'d, str>, Node<'d>)>,
    names: LookupSet<Cow<'d, str>>,
    pub contracts: Vec<Contract<'d>>,
}

impl<'d> Channels<'d> {
    // port: src/extractors/plugins/openapi/asyncapi.ts#extractAsyncApi@5ce4f0de7d85
    pub fn read(root: Node<'d>) -> Channels<'d> {
        let below = |of: Option<Node<'d>>, key: &str| of.and_then(|of| of.get(key)).into_iter().flat_map(|of| of.children());
        let entities: Vec<_> = named_schemas(root).map(|(name, schema)| (Cow::Borrowed(name), schema)).collect();
        let names = entities.iter().map(|(name, _)| name.clone()).collect();
        let mut channels = Channels { root, servers: LookupMap::new(), brokers: Vec::new(), entities, names, contracts: Vec::new() };
        let mut brokers = Vec::new();
        for (name, server) in below(Some(root), "servers") {
            brokers.push(resolved(root, server).text("protocol").and_then(broker_of));
            channels.servers.insert(name, brokers.last().cloned().flatten());
        }
        channels.brokers = once(brokers.iter());
        for (key, message) in below(root.get("components"), "messages") {
            channels.message(Some(key), message);
        }
        if root.text("asyncapi").is_some_and(|version| version.starts_with('3')) {
            for (_, operation) in below(Some(root), "operations") {
                channels.operation(operation);
            }
        } else {
            for (address, channel) in below(Some(root), "channels") {
                channels.channel(address, resolved(root, channel));
            }
        }
        channels
    }

    /// An operation of version 3: what the application does, and the channel it does it with.
    fn operation(&mut self, written: Node<'d>) {
        let operation = resolved(self.root, written);
        let sends = match operation.text("action") {
            Some("send") => true,
            Some("receive") => false,
            _ => return,
        };
        let Some(named) = operation.get("channel") else { return };
        let channel = resolved(self.root, named);
        let address = match channel.text("address") {
            Some(address) => Some(address.into()),
            None => last_key(named),
        };
        let Some(address) = address.filter(|address| !address.is_empty() && address != "null") else { return };
        // Without messages of its own it is about all that the channel has.
        let messages: Vec<_> = match operation.get("messages").and_then(|messages| messages.list()) {
            Some(own) => own.map(|message| self.message(None, message)).collect(),
            None => {
                let all = channel.get("messages").into_iter().flat_map(|messages| messages.children());
                all.map(|(key, message)| self.message(Some(key), message)).collect()
            }
        };
        self.contract(channel, &address, sends, messages, written.line());
    }

    /// A channel of version 2, which speaks of what a client does: the application receives what a client publishes.
    fn channel(&mut self, address: &str, channel: Node<'d>) {
        for (verb, sends) in [("publish", false), ("subscribe", true)] {
            if let Some(operation) = channel.get(verb) {
                let message = resolved(self.root, operation).get("message");
                let messages = self.messages(message);
                self.contract(channel, address, sends, messages, operation.line());
            }
        }
    }

    /// One message, or each of those that it can be.
    // port: src/extractors/plugins/openapi/asyncapi.ts#messagesIn@bfe933403ef3
    fn messages(&mut self, written: Option<Node<'d>>) -> Vec<Message<'d>> {
        let Some(written) = written else { return Vec::new() };
        match written.get("oneOf").and_then(|each| each.list()).or_else(|| written.list()) {
            Some(each) => each.map(|message| self.message(None, message)).collect(),
            None => vec![self.message(None, written)],
        }
    }

    /// Reads a message. One that says itself what it holds is an entity with its name.
    // port: src/extractors/plugins/openapi/asyncapi.ts#messageOf@8505c093198d
    fn message(&mut self, key: Option<&'d str>, written: Node<'d>) -> Message<'d> {
        let message = resolved(self.root, written);
        let name = match message.text("name").or_else(|| message.text("messageId")).or(key) {
            Some(name) => Some(name.into()),
            None => last_key(written),
        };
        let Some(held) = message.get("payload") else { return name };
        if let Some(schema) = held.text("$ref").and_then(ref_name) {
            return Some(schema.into());
        }
        let held = resolved(self.root, held);
        if let Some(name) = name.as_ref().filter(|name| js_regex!(r"^[A-Za-z_]\w*$").test(&***name)) {
            if (held.get("properties").is_some() || held.get("allOf").is_some()) && self.names.insert(name.clone()) {
                self.entities.push((name.clone(), held));
            }
        }
        name
    }

    /// Takes down what is sent or received, for each message and each broker that the channel is served by.
    fn contract(&mut self, channel: Node, address: &str, sends: bool, messages: Vec<Message<'d>>, line: u32) {
        let mut known = Vec::new();
        for server in channel.get("servers").into_iter().flat_map(|servers| servers.items()) {
            let name = match server.value() {
                Some(name) => Some(name.into()),
                None => last_key(server),
            };
            known.extend(name.filter(|name| !name.is_empty()).and_then(|name| self.servers.get(&*name)));
        }
        let own = once(known.into_iter());
        let brokers = if own.is_empty() { &self.brokers } else { &own };
        let brokers = if brokers.is_empty() { &[None][..] } else { brokers };
        let messages = if messages.is_empty() { vec![None] } else { messages };
        for broker in brokers {
            let target = address_of(address, broker.as_deref());
            let contract = |message: &Message<'d>| Contract { sends, target: target.clone(), line, broker: broker.clone(), message: message.clone() };
            self.contracts.extend(messages.iter().map(contract));
        }
    }

    pub fn entities(&self) -> Vec<Class<'_>> {
        self.entities.iter().map(|(name, schema)| entity(name, *schema)).collect()
    }

    pub fn relations(&self) -> Vec<Relation<'_>> {
        relations(self.root, &self.entities.iter().map(|(name, _)| &**name).collect())
    }
}

/// Each broker once, in the order in which they come.
fn once<'b, 'd: 'b>(brokers: impl Iterator<Item = &'b Option<Cow<'d, str>>>) -> Vec<Option<Cow<'d, str>>> {
    let mut each: Vec<Option<Cow<str>>> = Vec::new();
    let mut seen: LookupSet<&Option<Cow<str>>> = LookupSet::new();
    for broker in brokers {
        if seen.insert(broker) {
            each.push(broker.clone());
        }
    }
    each
}

#[cfg(test)]
mod tests {
    use file_core::pieces::{json_of, list};

    use super::{address_of, broker_of, decoded, key_of};

    #[test]
    fn a_reference_is_decoded_as_a_uri() {
        assert_eq!(decoded("match.finished"), "match.finished");
        assert_eq!(decoded("club%2Fplayers%20of%C3%A9"), "club/players ofé");
        for bad in ["%", "goal%2", "%41goal%zz", "%C3", "%C3a", "%80", "%ED%A0%80", "%+1a"] {
            assert_eq!(decoded(bad), bad);
        }
    }

    #[test]
    fn a_reference_names_a_key_with_its_signs() {
        assert_eq!(key_of("club~1goal~0v2"), "club/goal~v2");
        assert_eq!(key_of("club~01goal"), "club~1goal");
        assert_eq!(key_of("club%7E1goal"), "club/goal");
    }

    #[test]
    fn a_reference_that_is_no_uri_costs_no_other() {
        let json = json_of(
            &crate::LANGUAGES,
            "openapi",
            "asyncapi: 2.6.0\nchannels:\n  lost: { publish: { message: { $ref: '#/components/messages/Lost%2' } } }\n  goals: { publish: { message: { $ref: '#/components/messages/Goal' } } }\ncomponents:\n  messages:\n    Goal: { name: GoalScored }\n",
        );
        let contracts = list(&json, "busContracts", "lineCount");
        assert!(contracts.contains(r#""entity":"Lost%2""#), "{contracts}");
        assert!(contracts.contains(r#""entity":"GoalScored""#), "{contracts}");
    }

    #[test]
    fn what_is_filled_in_later_is_a_hole() {
        assert_eq!(address_of("club/{club}/player/{player}", Some("mqtt")), "club/+/player/+");
        assert_eq!(address_of("club.{club}.{open", Some("kafka")), "club.*.{open");
        assert_eq!(address_of("club.{}", None), "club.*");
    }

    #[test]
    fn a_secure_protocol_is_of_the_same_broker() {
        assert_eq!(broker_of("kafka-secure"), broker_of("kafka"));
        assert_ne!(broker_of("kafka"), broker_of("mqtt"));
    }

    #[test]
    fn a_channel_with_an_operation_is_a_contract() {
        let json = json_of(
            &crate::LANGUAGES,
            "openapi",
            "asyncapi: 2.6.0\ninfo:\n  title: Match events\nservers:\n  league:\n    protocol: kafka\nchannels:\n  match.finished:\n    subscribe:\n      message:\n        name: MatchFinished\n  lineup.{club}:\n    publish:\n      message:\n        name: Lineup\n",
        );
        assert_eq!(
            list(&json, "busContracts", "lineCount"),
            r#""busContracts":[{"kind":"queue-publish","name":"AsyncAPI: send","target":"match.finished","calls":[],"line":9,"fromContract":true,"broker":"kafka","entity":"MatchFinished"},{"kind":"queue-consume","name":"AsyncAPI: receive","target":"lineup.*","calls":[],"line":13,"fromContract":true,"broker":"kafka","entity":"Lineup"}]"#
        );
    }
}
