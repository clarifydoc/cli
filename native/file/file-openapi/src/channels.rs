//! What a document says is sent and received over a message bus, and the messages as entities.

use std::borrow::Cow;

use file_core::{Class, Node, Record, Relation};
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

/// A reference has a `%` that begins no letter. TypeScript cannot read such a file either.
#[derive(Debug, PartialEq)]
pub struct Malformed;

/// `decodeURIComponent`.
fn decoded(text: &str) -> Result<Cow<'_, str>, Malformed> {
    if !text.contains('%') {
        return Ok(text.into());
    }
    let mut bytes = Vec::with_capacity(text.len());
    let mut parts = text.split('%');
    bytes.extend(parts.next().unwrap_or_default().bytes());
    for part in parts {
        let digits = part.get(..2).filter(|digits| digits.bytes().all(|digit| digit.is_ascii_hexdigit())).ok_or(Malformed)?;
        bytes.push(u8::from_str_radix(digits, 16).map_err(|_| Malformed)?);
        bytes.extend(part[2..].bytes());
    }
    // A letter whose bytes are not all there makes the whole no text.
    String::from_utf8(bytes).map(Cow::Owned).map_err(|_| Malformed)
}

/// `/` in a key is `~1` in a reference, and `~` is `~0`.
fn unescaped<'t>(text: Cow<'t, str>, escaped: &str, sign: &str) -> Cow<'t, str> {
    if text.contains(escaped) {
        text.replace(escaped, sign).into()
    } else {
        text
    }
}

/// What a reference in the document is to.
// port: src/extractors/plugins/openapi/asyncapi.ts#pointer@8b41ae91ba4e
fn pointed<'d>(root: Node<'d>, to: Option<&str>) -> Result<Option<Node<'d>>, Malformed> {
    let Some(way) = to.and_then(|to| to.strip_prefix("#/")) else { return Ok(None) };
    let mut at = root;
    for part in way.split('/') {
        let key = unescaped(unescaped(decoded(part)?, "~1", "/"), "~0", "~");
        let Some(next) = at.get(&key) else { return Ok(None) };
        at = next;
    }
    Ok(Some(at))
}

/// What a node is a reference to, from one to the next, or the node itself.
// port: src/extractors/plugins/openapi/asyncapi.ts#deref@02412651c681
fn resolved<'d>(root: Node<'d>, node: Node<'d>) -> Result<Node<'d>, Malformed> {
    let mut at = node;
    for _ in 0..4 {
        match pointed(root, at.text("$ref"))? {
            Some(next) if next != at => at = next,
            _ => break,
        }
    }
    Ok(at)
}

/// The key that a reference ends with.
// port: src/extractors/plugins/openapi/asyncapi.ts#refKey@89bcd7c5ce3d
fn last_key(node: Node<'_>) -> Result<Option<Cow<'_, str>>, Malformed> {
    let Some(to) = node.text("$ref").filter(|to| to.starts_with("#/")) else { return Ok(None) };
    let key = decoded(to.rsplit('/').next().unwrap_or_default())?;
    Ok(Some(unescaped(key, "~1", "/")))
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
        out.key("kind").text(kind);
        out.key("name").text(name);
        out.key("target").text(&self.target);
        out.key("calls").list([(); 0], |_, ()| ());
        out.key("line").whole(self.line.into());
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
    pub fn read(root: Node<'d>) -> Result<Channels<'d>, Malformed> {
        let below = |of: Option<Node<'d>>, key: &str| of.and_then(|of| of.get(key)).into_iter().flat_map(|of| of.children());
        let entities: Vec<_> = named_schemas(root).map(|(name, schema)| (Cow::Borrowed(name), schema)).collect();
        let names = entities.iter().map(|(name, _)| name.clone()).collect();
        let mut channels = Channels { root, servers: LookupMap::new(), brokers: Vec::new(), entities, names, contracts: Vec::new() };
        let mut brokers = Vec::new();
        for (name, server) in below(Some(root), "servers") {
            brokers.push(resolved(root, server)?.text("protocol").and_then(broker_of));
            channels.servers.insert(name, brokers.last().cloned().flatten());
        }
        channels.brokers = once(brokers.iter());
        for (key, message) in below(root.get("components"), "messages") {
            channels.message(Some(key), message)?;
        }
        if root.text("asyncapi").is_some_and(|version| version.starts_with('3')) {
            for (_, operation) in below(Some(root), "operations") {
                channels.operation(operation)?;
            }
        } else {
            for (address, channel) in below(Some(root), "channels") {
                channels.channel(address, resolved(root, channel)?)?;
            }
        }
        Ok(channels)
    }

    /// An operation of version 3: what the application does, and the channel it does it with.
    fn operation(&mut self, written: Node<'d>) -> Result<(), Malformed> {
        let operation = resolved(self.root, written)?;
        let sends = match operation.text("action") {
            Some("send") => true,
            Some("receive") => false,
            _ => return Ok(()),
        };
        let Some(named) = operation.get("channel") else { return Ok(()) };
        let channel = resolved(self.root, named)?;
        let address = match channel.text("address") {
            Some(address) => Some(address.into()),
            None => last_key(named)?,
        };
        let Some(address) = address.filter(|address| !address.is_empty() && address != "null") else { return Ok(()) };
        // Without messages of its own it is about all that the channel has.
        let messages = match operation.get("messages").and_then(|messages| messages.list()) {
            Some(own) => own.map(|message| self.message(None, message)).collect::<Result<Vec<_>, _>>()?,
            None => {
                let all = channel.get("messages").into_iter().flat_map(|messages| messages.children());
                all.map(|(key, message)| self.message(Some(key), message)).collect::<Result<_, _>>()?
            }
        };
        self.contract(channel, &address, sends, messages, written.line())
    }

    /// A channel of version 2, which speaks of what a client does: the application receives what a client publishes.
    fn channel(&mut self, address: &str, channel: Node<'d>) -> Result<(), Malformed> {
        for (verb, sends) in [("publish", false), ("subscribe", true)] {
            if let Some(operation) = channel.get(verb) {
                let message = resolved(self.root, operation)?.get("message");
                let messages = self.messages(message)?;
                self.contract(channel, address, sends, messages, operation.line())?;
            }
        }
        Ok(())
    }

    /// One message, or each of those that it can be.
    // port: src/extractors/plugins/openapi/asyncapi.ts#messagesIn@bfe933403ef3
    fn messages(&mut self, written: Option<Node<'d>>) -> Result<Vec<Message<'d>>, Malformed> {
        let Some(written) = written else { return Ok(Vec::new()) };
        match written.get("oneOf").and_then(|each| each.list()).or_else(|| written.list()) {
            Some(each) => each.map(|message| self.message(None, message)).collect(),
            None => Ok(vec![self.message(None, written)?]),
        }
    }

    /// Reads a message. One that says itself what it holds is an entity with its name.
    // port: src/extractors/plugins/openapi/asyncapi.ts#messageOf@8505c093198d
    fn message(&mut self, key: Option<&'d str>, written: Node<'d>) -> Result<Message<'d>, Malformed> {
        let message = resolved(self.root, written)?;
        let name = match message.text("name").or_else(|| message.text("messageId")).or(key) {
            Some(name) => Some(name.into()),
            None => last_key(written)?,
        };
        let Some(held) = message.get("payload") else { return Ok(name) };
        if let Some(schema) = held.text("$ref").and_then(ref_name) {
            return Ok(Some(schema.into()));
        }
        let held = resolved(self.root, held)?;
        if let Some(name) = name.as_ref().filter(|name| js_regex!(r"^[A-Za-z_]\w*$").test(&***name)) {
            if (held.get("properties").is_some() || held.get("allOf").is_some()) && self.names.insert(name.clone()) {
                self.entities.push((name.clone(), held));
            }
        }
        Ok(name)
    }

    /// Takes down what is sent or received, for each message and each broker that the channel is served by.
    fn contract(&mut self, channel: Node, address: &str, sends: bool, messages: Vec<Message<'d>>, line: u32) -> Result<(), Malformed> {
        let mut known = Vec::new();
        for server in channel.get("servers").into_iter().flat_map(|servers| servers.items()) {
            let name = match server.value() {
                Some(name) => Some(name.into()),
                None => last_key(server)?,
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
        Ok(())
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
    use file_core::pieces::json_of;

    use super::{address_of, broker_of, decoded, Malformed};

    #[test]
    fn a_reference_is_decoded_as_a_uri() {
        assert_eq!(decoded("match.finished"), Ok("match.finished".into()));
        assert_eq!(decoded("club%2Fplayers%20of%C3%A9"), Ok("club/players ofé".into()));
        for bad in ["%", "goal%2", "goal%zz", "%C3", "%C3a", "%80", "%ED%A0%80", "%+1a"] {
            assert_eq!(decoded(bad), Err(Malformed), "{bad}");
        }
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
        let from = json.find("\"busContracts\":").unwrap();
        assert_eq!(
            &json[from..],
            r#""busContracts":[{"kind":"queue-publish","name":"AsyncAPI: send","target":"match.finished","calls":[],"line":9,"fromContract":true,"broker":"kafka","entity":"MatchFinished"},{"kind":"queue-consume","name":"AsyncAPI: receive","target":"lineup.*","calls":[],"line":13,"fromContract":true,"broker":"kafka","entity":"Lineup"}],"lineCount":15}"#
        );
    }
}
