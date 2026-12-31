//! Where a file reads and writes data: its statements, requests and messages, and the variables of the environment that it
//! reads.

use std::borrow::Cow;
use std::cell::OnceCell;
use std::rc::Rc;

use file_program::{dapr, sql_strings, DataSource, DbVerbs};
use js_regex::{column, dynamic, js_regex, JsRegex, Match};
use lookup::LookupSet;
use model::{trim, trim_end, trim_start};

use crate::functions::{function_at, GoFunction};
use crate::http_clients::registered;
use crate::module_values::terms;
use crate::mq_destinations::{arguments, arguments_at, Constants, Destinations};
use crate::path_arg_calls::{formatted, is_served, is_too_long, requests};
use crate::scope::{is_name, string_literal};
use crate::syntax::without_comment;
use crate::text::Text;
use crate::xorm::statements;

/// All of them, in the order in which the TypeScript finds them.
///
// port: src/extractors/plugins/go/data-sources.ts#extractGoDataSources@16b4406cb623
pub fn sources<'t>(text: &Text<'t>, functions: &[GoFunction<'t>]) -> Vec<DataSource<'t>> {
    let whole = text.forms.text;
    let has_resty = js_regex!(r"go-resty|resty\.New").test(whole);
    let clients = if has_resty || js_regex!(r"\bhttp\.").test(whole) { registered(text) } else { LookupSet::default() };
    let mut reader = Reader {
        text,
        functions,
        constants: Constants::new(text.forms),
        has_resty,
        has_dapr: js_regex!(r#""github\.com\/dapr\/go-sdk\b"#).test(whole),
        has_mqtt: js_regex!(r#"["/]eclipse\/paho\.mqtt\.golang["/]|\bmqtt\.NewClient\b"#).test(whole),
        has_store: OnceCell::new(),
        has_aws: js_regex!(r#""github\.com\/aws\/aws-sdk-go-v2\/service\/(?:sqs|sns)""#).test(whole),
        clients,
        all: sql_strings::sources(quoted_by_lines(whole).split('\n')),
    };
    let mut row = 0;
    while row < text.count() {
        row = reader.read(row) + 1;
    }
    let Reader { clients, mut all, .. } = reader;
    // A request whose address begins with what has a base goes through that.
    for source in all.iter_mut().filter(|source| source.kind == "api-call" && source.client.is_none()) {
        let held = source.target.as_deref().and_then(|target| js_regex!(r"^\$\{(?:\w+\.)*(\w+)\}").first_group(target));
        source.client = held.filter(|name| clients.contains(*name)).map(|name| name.to_owned().into());
    }
    let requested: LookupSet<u32> = all.iter().filter(|source| source.kind == "api-call").map(|source| source.line).collect();
    all.extend(requests(text, functions).into_iter().filter(|source| !requested.contains(&source.line)));
    let stated: LookupSet<u32> = all.iter().filter(|source| source.name.starts_with("GORM:")).map(|source| source.line).collect();
    all.extend(statements(text).into_iter().filter(|source| !stated.contains(&source.line)));
    all
}

/// The text with each raw string written as a string of its own on each line, so that a statement in it is read like one in
/// strings that are put together.
///
// port: src/extractors/plugins/go/data-sources.ts#normalizeRawStrings@988e30b8ed13
fn quoted_by_lines(text: &str) -> String {
    let mut all = String::with_capacity(text.len() + text.len() / 16 + 1);
    let mut rest = text;
    while let Some(at) = rest.find(['"', '`']) {
        let (before, behind) = rest.split_at(at);
        all.push_str(before);
        all.push('"');
        let (quote, behind) = behind.split_at(1);
        let mut is_escaped = false;
        let end = behind.bytes().position(|byte| {
            let ends = byte == quote.as_bytes()[0] && !is_escaped;
            is_escaped = quote == "\"" && byte == b'\\' && !is_escaped;
            ends
        });
        let held = &behind[..end.unwrap_or(behind.len())];
        if quote == "\"" {
            all.push_str(held);
        } else {
            for piece in held.split_inclusive(['"', '\n']) {
                match piece.as_bytes()[piece.len() - 1] {
                    b'"' => all.extend([&piece[..piece.len() - 1], "\\\""]),
                    b'\n' => all.extend([&piece[..piece.len() - 1], "\"\n\""]),
                    _ => all.push_str(piece),
                }
            }
        }
        if end.is_some() || quote == "\"" {
            all.push('"');
        }
        rest = end.map_or("", |end| &behind[end + 1..]);
    }
    all.push_str(rest);
    all
}

/// The calls of GORM on a line. `Preload` and `Model` only build a statement.
///
// port: src/extractors/plugins/go/data-sources.ts#GORM_ACCESS@1b130afe8b0c
const GORM: DbVerbs = DbVerbs { reads: &["Find", "First", "Take", "Last"], writes: &["Create", "Save", "Update", "Updates", "Delete"] };

struct Reader<'a, 't> {
    text: &'a Text<'t>,
    functions: &'a [GoFunction<'t>],
    constants: Constants<'t>,
    has_resty: bool,
    has_dapr: bool,
    has_mqtt: bool,
    has_store: OnceCell<bool>,
    has_aws: bool,
    /// The names that have a base.
    clients: LookupSet<Cow<'t, str>>,
    all: Vec<DataSource<'t>>,
}

impl<'t> Reader<'_, 't> {
    /// Reads what a line says, the first thing of all in this order, and gives the last line that it goes to.
    fn read(&mut self, row: usize) -> usize {
        let line = self.text.raw(row);
        if trim_start(line).starts_with("//") {
            return row;
        }
        // All but one of them is a call.
        if !line.contains('(') {
            self.all.extend(self.message_of_sarama(row));
            return row;
        }
        if let Some(statement) = statement(line, row) {
            self.all.push(statement);
            return row;
        }
        if let Some((request, end)) = self.request_of_resty(row) {
            self.all.push(request);
            return end;
        }
        if let Some(request) = self.request(row) {
            self.all.extend(request);
            return row;
        }
        if let Some(message) = self.message_of_sarama(row) {
            self.all.push(message);
            return row;
        }
        let filters = self.messages_of_mqtt(row);
        if !filters.is_empty() {
            self.all.extend(filters);
            return row;
        }
        let source = variable(line, row).or_else(|| self.event(row)).or_else(|| self.message(row));
        self.all.extend(source);
        row
    }

    /// The text that a constant holds.
    fn constant(&self, name: &str) -> Option<Cow<'t, str>> {
        self.constants.get(name).map(Cow::Borrowed)
    }

    /// A request in the chain of a builder: `client.R().SetBody(club).Post("/clubs")`, which may go over lines.
    ///
    // port: src/extractors/plugins/go/data-sources.ts#RESTY_RE@68bb46876a2f
    fn request_of_resty(&self, row: usize) -> Option<(DataSource<'t>, usize)> {
        let line = self.text.raw(row);
        if !self.has_resty || !line.contains(".R()") {
            return None;
        }
        let request = js_regex!(r"\.R\(\)(?:\s*\.\s*\w+\((?:[^()]|\([^()]*\))*\))*\s*\.\s*(Get|Post|Put|Patch|Delete|Head)\s*\(\s*");
        let (mut chain, mut end) = (Cow::Borrowed(line), row);
        if !request.test(line) {
            for next in row + 1..self.text.count().min(row + 13) {
                let line = self.text.raw(next);
                if trim_start(line).starts_with("//") {
                    continue;
                }
                if !trim_end(&chain).ends_with('.') && !trim_start(line).starts_with('.') {
                    break;
                }
                chain = [&chain, " ", trim(line)].concat().into();
                end = next;
            }
        }
        let found = request.exec(&*chain, 0)?;
        let verb = found.get(1)?;
        let (row, column) = if end == row {
            (row, line[..found.end()].rfind(verb))
        } else {
            let call = dynamic(&[r"\b", verb, r"\s*\("].concat(), "").expect("a name is a pattern");
            let row = (row + 1..=end).rev().find(|row| call.test(self.text.raw(*row))).unwrap_or(row);
            (row, call.exec(self.text.raw(row), 0).map(|call| call.start()))
        };
        let argument = expression(&[&chain[found.end()..], self.text.forms.rows(self.text.forms.text, end + 1, end + 8)].join("\n"));
        let target = self.address(row, &argument).map(Cow::Owned).or_else(|| self.constant(&argument));
        let client = js_regex!(r"(?:\w+\.)*(\w+)\s*\.R\(\)").first_group(&*chain).filter(|name| self.clients.contains(*name));
        let mut request = api_call(verb, target, self.text.raw(row), row, column);
        request.client = client.map(|name| name.to_owned().into());
        Some((request, end))
    }

    /// A request of the library: `http.Get(url)`, `http.NewRequest("GET", url, nil)`, `client.Get(url)`. The outer None: it is
    /// none. The inner one: it is one that no route gets.
    fn request(&self, row: usize) -> Option<Option<DataSource<'t>>> {
        let line = self.text.raw(row);
        if line.contains("http") {
            // port: src/extractors/plugins/go/data-sources.ts#HTTP_HELPER_RE@78f55620a77f
            if let Some(found) = js_regex!(r"\bhttp\.(Get|Post|PostForm|Head)\s*\(\s*").exec(line, 0) {
                let target = self.address(row, &argument_at(self.text, row, found.end())).map(Cow::Owned);
                let verb = found.get(1).map(|verb| verb.strip_suffix("Form").unwrap_or(verb));
                return Some(Some(api_call(verb.unwrap_or_default(), target, line, row, Some(found.start()))));
            }
            // port: src/extractors/plugins/go/data-sources.ts#NEW_REQUEST_RE@4d5a28e973be
            let new = js_regex!(
                r#"\b(http|httptest)\.NewRequest(?:WithContext\s*\(\s*[\w.]+(?:\(\s*\))?\s*,|\s*\()\s*(?:["'`](GET|POST|PUT|PATCH|DELETE|HEAD)["'`]|http\.Method(Get|Post|Put|Patch|Delete|Head))\s*,\s*"#
            );
            if let Some(found) = new.exec(line, 0) {
                return Some(self.new_request(&found, line, row));
            }
        }
        // port: src/extractors/plugins/go/data-sources.ts#CLIENT_VERB_RE@c7b278ae5fe8
        let found = js_regex!(r"\b(\w*[Cc]lient)\.\s*(Get|Post|Put|Patch|Delete|Head)\s*\(\s*").exec(line, 0)?;
        let argument = &line[found.end()..];
        // One called after a store requests only what is an address with a scheme.
        //
        // port: src/extractors/plugins/go/data-sources.ts#STORE_CLIENT_RE@32eca2f29141
        let caller = &line[..found.start() + found.get(1).unwrap_or_default().len()];
        let caller = &caller[caller.trim_end_matches(|c: char| c == '.' || c == '_' || c.is_ascii_alphanumeric()).len()..];
        if js_regex!(r"(?:cache|redis|valkey|etcd|\bkv)\w*(?:\.\w+)?$", "i").test(caller) && !js_regex!(r#"^["`]https?:"#).test(argument) {
            return None;
        }
        if !argument.starts_with(['"', '`']) {
            // The client of a store has the same verbs: `client.Get(ctx, key)`.
            let first = js_regex!(r"^\s*([\w.]+)").first_group(argument).unwrap_or_default();
            if js_regex!(r"^(?:ctx|c|context\.\w+)$").test(first) || self.has_store() {
                return None;
            }
        }
        // What is called a key is looked up in a store, whatever it is built from.
        let argument = argument_at(self.text, row, found.end());
        let is_key = is_name(&argument) && argument.len() > 2 && argument[argument.len() - 3..].eq_ignore_ascii_case("key");
        let target = if is_key { None } else { self.address(row, &argument) }.filter(|target| !target.is_empty()).map(Cow::Owned);
        Some(Some(api_call(found.get(2).unwrap_or_default(), target, line, row, Some(found.start()))))
    }

    /// Whether the file imports the client of a cache or of a store of keys and values.
    ///
    // port: src/extractors/plugins/go/data-sources.ts#KV_CLIENT_IMPORT_RE@146e03311929
    fn has_store(&self) -> bool {
        let import = js_regex!(
            r#""[^"]*(?:\/go-redis\/|redis\/go-redis|gomodule\/redigo|\/gomemcache\/|\/memcache"|\/bigcache|\/groupcache|\/etcd\/client|hashicorp\/consul\/api|\/ristretto|\/badger)[^"]*""#
        );
        *self.has_store.get_or_init(|| self.text.forms.raw.iter().any(|line| import.test(line.text)))
    }

    /// The address that an argument is: a name that holds one, or texts that are put together. A local variable that it begins
    /// with stands for what it holds where that has a path: `club + "/players"`.
    fn address(&self, row: usize, argument: &str) -> Option<String> {
        let mut address = if is_name(argument) { held_address(self.text, row, argument) } else { joined(argument) }?;
        let mut seen = vec![argument.to_owned()];
        while seen.len() < 4 {
            let Some(start) = js_regex!(r"^\$\{([A-Za-z_]\w*)\}").exec(&*address, 0) else { break };
            let name = start.get(1).unwrap_or_default().to_owned();
            if seen.contains(&name) || self.clients.contains(&*name) {
                break;
            }
            let Some(before) = held_address(self.text, row, &name) else { break };
            if !js_regex!(r"\/.").test(&*js_regex!(r"^https?:\/\/").replace(&*before, "")) {
                break;
            }
            address = before + &address[start.end()..];
            seen.push(name);
        }
        Some(address)
    }

    fn new_request(&self, found: &Match<'t>, line: &'t str, row: usize) -> Option<DataSource<'t>> {
        let in_process = found.get(1) == Some("httptest");
        let argument = argument_at(self.text, row, found.end());
        let makes = |function: &&GoFunction| (in_process || !function.helps_a_test()) && function.params.iter().any(|param| *param == argument);
        let is_given = is_name(&argument) && function_at(self.functions, row).filter(makes).is_some();
        let target = if is_given { Some(hole(&argument)) } else { self.address(row, &argument) }.map(Cow::Owned);
        let target = target.or_else(|| in_process.then(|| self.constant(&argument)).flatten());
        if in_process && (target.as_deref().is_none_or(|target| target == "/") || !is_served(self.text, row, self.functions)) {
            return None;
        }
        Some(api_call(found.first_of(2..=3)?, target, line, row, Some(found.start())))
    }

    /// `sarama.ProducerMessage{Topic: "goals"}`: what a producer sends.
    fn message_of_sarama(&self, row: usize) -> Option<DataSource<'t>> {
        let line = self.text.raw(row);
        if !line.contains("sarama.") || !js_regex!(r"\bsarama\.ProducerMessage\s*\{").test(line) {
            return None;
        }
        let (mut target, mut unknown) = (None, None);
        for next in row..self.text.count().min(row + 12) {
            let line = self.text.raw(next);
            if let Some(found) = js_regex!(r#"\bTopic\s*:\s*(?:"([^"]+)"|([\w.]+))"#).exec(line, 0) {
                target = found.get(1).map(Cow::Borrowed).or_else(|| {
                    let name = found.get(2)?;
                    self.constant(name).or_else(|| {
                        unknown = Some(name);
                        unknown.map(Cow::Borrowed)
                    })
                });
                break;
            }
            if next > row && trim_start(line).starts_with('}') {
                break;
            }
        }
        Some(message(true, "MQ: sarama ProducerMessage".into(), target, unknown, row))
    }

    /// Whether the call whose bracket stands at `open` takes three arguments or more: a topic, a quality of service, and a
    /// callback or a message.
    ///
    // port: src/extractors/plugins/go/data-sources.ts#takesQos@86bb04ea7493
    fn takes_qos(&self, row: usize, open: usize) -> bool {
        let mut text = without_comment(&self.text.raw(row)[open + 1..]).to_owned();
        for next in row + 1..self.text.count().min(row + 8) {
            text.push('\n');
            text.push_str(self.text.plain(next));
        }
        // A callback may go on past these lines: what it leaves open is closed behind them.
        text.push_str(&")".repeat(20));
        arguments(&text).iter().filter(|argument| !argument.is_empty()).count() >= 3
    }

    /// The topics that a call of MQTT names: `client.Subscribe("stadium/+/score", 0, callback)`.
    fn messages_of_mqtt(&self, row: usize) -> Vec<DataSource<'t>> {
        let line = self.text.raw(row);
        let mut all = Vec::new();
        if !self.has_mqtt {
            return all;
        }
        // port: src/extractors/plugins/go/data-sources.ts#MQTT_CALL_RE@3f9745af6236
        let calls = js_regex!(
            r#"\b\w+\.(Publish|Subscribe|SubscribeMultiple)\s*\(\s*(?:"([^"]+)"|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*[,)]|(map\[string\]byte\s*\{))"#,
            "g"
        );
        let takes_topics = |call: &Match| call.get(4).is_some() || self.takes_qos(row, call.start() + call.as_str().find('(').unwrap_or(0));
        let Some(found) = calls.match_all(line).find(takes_topics) else { return all };
        let is_publish = found.get(1) == Some("Publish");
        let mut add = |text: Option<&'t str>, name: Option<&'t str>| {
            let target = text.map(Cow::Borrowed).or_else(|| self.constant(name?));
            let unknown = name.filter(|name| target.is_none() && js_regex!(r"^(?:[A-Za-z_]\w*\.)?[A-Z]\w*$").test(*name));
            if target.is_some() || unknown.is_some() {
                let name = if is_publish { "MQTT: publish" } else { "MQTT: subscribe" };
                all.push(DataSource { topic_syntax: Some("mqtt"), ..message(is_publish, name.into(), target, unknown, row) });
            }
        };
        let Some(map) = found.get(4) else {
            add(found.get(2), found.get(3));
            return all;
        };
        // One topic for each key, on the next lines as well.
        let filters = &self.text.forms.rows(self.text.forms.text, row, row + 40)[line.find(map).map_or(0, |at| at + map.len())..];
        for entry in filters.split_once('}').map_or("", |(filters, _)| filters).split([',', '\n']) {
            if let Some(key) = js_regex!(r#"^\s*(?:"([^"]+)"|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?))\s*:"#).exec(entry, 0) {
                add(key.get(1), key.get(2));
            }
        }
        all
    }

    /// An event that goes by its type: `events.Dispatch(&GoalEvent{…})`, and `events.RegisterListener((&GoalEvent{}).Name(),
    /// &Notify{})` where the file has the `Handle` of the listener.
    fn event(&self, row: usize) -> Option<DataSource<'t>> {
        let line = self.text.raw(row);
        // port: src/extractors/plugins/go/data-sources.ts#EVENT_DISPATCH_RE@13d6ed97b4ae
        let dispatch = js_regex!(r"\b(?:events?|eventBus|bus|dispatcher)\.\s*(Dispatch|DispatchOnCommit|DispatchAsync|Emit|Fire)\s*\(").exec(line, 0);
        let sent = dispatch.and_then(|call| {
            let given = [&line[call.end()..], self.text.raw(row + 1)].join(" ");
            // port: src/extractors/plugins/go/data-sources.ts#EVENT_LITERAL_RE@9b4b7e84ec37
            let literal = js_regex!(r"^\s*(?:\w+\s*,\s*)?&?(?:\w+\.)?([A-Z]\w*)\s*\{").first_group(&*given).map(|event| event.to_owned().into());
            let event = literal.or_else(|| self.held_event(row, arguments_at(self.text.forms, row, call.end() - 1).last()?).map(Cow::Borrowed))?;
            Some(of_event(true, call.get(1)?, event, row))
        });
        if sent.is_some() {
            return sent;
        }
        // port: src/extractors/plugins/go/data-sources.ts#EVENT_LISTEN_RE@0f293ab2957d
        let listen = js_regex!(r"\b(?:events?|eventBus|bus|dispatcher)\.\s*(RegisterListener|AddListener|Listen|On)\s*\(").exec(line, 0)?;
        let given = arguments_at(self.text.forms, row, listen.end() - 1);
        // port: src/extractors/plugins/go/data-sources.ts#EVENT_NAME_ARG_RE@eed294166faf
        let event = js_regex!(r"^\(?\s*&?(?:\w+\.)?([A-Z]\w*)\s*\{\s*\}\s*\)?\s*\.\s*Name\s*\(\s*\)$").first_group(*given.first()?)?;
        // port: src/extractors/plugins/go/data-sources.ts#LISTENER_ARG_RE@dc913e7a1131
        let listener = js_regex!(r"^&?(?:\w+\.)?([A-Z]\w*)\s*\{").first_group(*given.get(1)?)?;
        let handle = [r"^func\s*\(\s*\w*\s*\*?", listener, r"\s*\)\s*Handle\s*\("].concat();
        let is_handled = dynamic(&handle, "m").expect("a name is a pattern").test(self.text.forms.text);
        let handler = Some([listener, ".Handle"].concat().into());
        is_handled.then(|| DataSource { handler, ..of_event(false, listen.get(1).unwrap_or_default(), event.into(), row) })
    }

    /// The type of the event that a variable holds: one that is built above, or a parameter.
    ///
    // port: src/extractors/plugins/go/data-sources.ts#heldEventType@b36226235180
    fn held_event(&self, row: usize, name: &str) -> Option<&'t str> {
        if !js_regex!(r"^[a-z_]\w*$").test(name) {
            return None;
        }
        let mut built = None;
        for line in (row.saturating_sub(80)..=row).rev().map(|row| self.text.raw(row)) {
            if line.contains(name) {
                let built =
                    built.get_or_insert_with(|| dynamic(&[r"\b", name, r"\s*:?=\s*&?(?:\w+\.)?([A-Z]\w*)\s*\{"].concat(), "").expect("a name is a pattern"));
                if let Some(event) = built.first_group(line) {
                    return Some(event);
                }
            }
            if js_regex!(r"^func\b").test(line) {
                let param = dynamic(&[r"[(,]\s*", name, r"\s+\*?(?:\w+\.)?([A-Z]\w*)\b"].concat(), "").expect("a name is a pattern");
                // The interface of the bus names no event.
                return param.first_group(line).filter(|of| !matches!(*of, "Event" | "Message" | "Msg"));
            }
        }
        None
    }

    /// A message of Dapr, of the AWS SDK or of a broker, in this order.
    fn message(&self, row: usize) -> Option<DataSource<'t>> {
        let line = self.text.raw(row);
        let mut named = Destinations { constants: &self.constants, row, unknown: None };
        if self.has_dapr {
            if let Some(message) = self.message_of_dapr(row, &mut named) {
                return Some(message);
            }
        }
        if self.has_aws {
            if let Some(call) = named.of_aws() {
                return Some(message(call.is_publish, ["AWS: ", call.method].concat().into(), call.target, call.unknown, row));
            }
        }
        // port: src/extractors/plugins/go/data-sources.ts#MQ_PUBLISH_RE@251592d9453f
        let publish = js_regex!(r"\b(\w+)\.\s*(Publish|PublishWithContext|PublishMsg|WriteMessages|SendMessage)\s*\(").exec(line, 0);
        let publish = publish.filter(is_broker);
        // port: src/extractors/plugins/go/data-sources.ts#MQ_CONSUME_RE@d2e21152107a
        let consume = || {
            js_regex!(r"\b(\w+)\.\s*(Consume|Subscribe|QueueSubscribe|ChanSubscribe|ReadMessage|FetchMessage|ReceiveMessage)\s*\(")
                .exec(line, 0)
                .filter(is_broker)
        };
        let is_publish = publish.is_some();
        let call = publish.or_else(consume)?;
        let method = call.get(2)?;
        let given = arguments_at(self.text.forms, row, call.end() - 1);
        let stated = if is_publish { named.of_publish(method, &given) } else { named.of_consume(method, &given) };
        let unknown = named.unknown.filter(|_| stated == Some(None));
        // port: src/extractors/plugins/go/data-sources.ts#FIRST_STRING_RE@afd293f8580b
        let first = || js_regex!(r#"["'`]([^"'`]+)["'`]"#).first_group(&line[line.find(method)?..]).map(Cow::Borrowed);
        Some(message(is_publish, ["MQ: ", method].concat().into(), stated.unwrap_or_else(first), unknown, row))
    }

    /// `client.PublishEvent(ctx, "bus", "goals", data)`, and `AddTopicEventHandler` with the struct of a subscription.
    fn message_of_dapr(&self, row: usize, named: &mut Destinations<'_, 't>) -> Option<DataSource<'t>> {
        let line = self.text.raw(row);
        let told = |topic: &Cow<str>| !topic.is_empty();
        if let Some(call) = js_regex!(r"\b\w+\.\s*(PublishEvent|PublishEventfromCustomContent)\s*\(").exec(line, 0) {
            let topic = arguments_at(self.text.forms, row, call.end() - 1).get(2).copied();
            if let Some(topic) = named.text_of(topic).filter(told) {
                return Some(dapr(true, call.get(1)?, topic, row as u32 + 1));
            }
        }
        if !js_regex!(r"\bAddTopicEventHandler\s*\(").test(line) {
            return None;
        }
        let topic = (row..self.text.count().min(row + 8)).find_map(|row| {
            let found = js_regex!(r#"\bTopic\s*:\s*(?:"([^"]+)"|([A-Za-z_]\w*))"#).exec(self.text.raw(row), 0)?;
            found.get(1).map(Cow::Borrowed).or_else(|| named.text_of(found.get(2)))
        });
        Some(dapr(false, "AddTopicEventHandler", topic.filter(told)?, row as u32 + 1))
    }
}

/// Whether what a method is called on has the name of a broker.
///
// port: src/extractors/plugins/go/data-sources.ts#MQ_RECEIVER_RE@95c7937cfb2d
fn is_broker(call: &Match) -> bool {
    let broker = js_regex!(r"^(ch(an(nel)?)?|amqp\w*|nats\w*|nc|js|producer|writer|pub\w*|sub\w*|consumer|reader|kafka\w*|\w*broker)$", "i");
    call.get(1).is_some_and(|name| broker.test(name))
}

fn api_call<'t>(verb: &str, target: Option<Cow<'t, str>>, line: &str, row: usize, at: Option<usize>) -> DataSource<'t> {
    DataSource {
        kind: "api-call",
        name: verb.to_ascii_uppercase().into(),
        target,
        line: row as u32 + 1,
        column: at.map(|at| column(line, at) as u32),
        ..DataSource::default()
    }
}

fn message<'t>(is_publish: bool, name: Cow<'t, str>, target: Option<Cow<'t, str>>, unknown: Option<&'t str>, row: usize) -> DataSource<'t> {
    let kind = if is_publish { "queue-publish" } else { "queue-consume" };
    DataSource { kind, name, target, target_ref: unknown.map(Cow::Borrowed), line: row as u32 + 1, ..DataSource::default() }
}

fn of_event<'t>(is_publish: bool, method: &str, event: Cow<'t, str>, row: usize) -> DataSource<'t> {
    DataSource { entity: Some(event.clone()), ..message(is_publish, ["Event: ", method].concat().into(), Some(event), None, row) }
}

/// A call of GORM on what has the name of a database.
///
// port: src/extractors/plugins/go/data-sources.ts#GORM_RE@c94c6789077d
fn statement(line: &str, row: usize) -> Option<DataSource<'_>> {
    let found = js_regex!(r"\b(\w*(?:db|DB|tx|orm|conn)\w*)\.\s*(Find|First|Take|Last|Create|Save|Update|Updates|Delete|Preload|Model)\s*\(\s*&?(\w+)")
        .exec(line, 0)?;
    let verb = found.get(2)?;
    // port: src/extractors/plugins/go/data-sources.ts#STRUCT_ENTITY_RE@28bc5100ac3c
    let entity = js_regex!(r"&(?:[a-z_]\w*\.)?([A-Z]\w*)\s*\{").first_group(line);
    Some(DataSource {
        kind: "database",
        name: ["GORM: ", verb].concat().into(),
        target: entity.or(found.get(3)).map(Cow::Borrowed),
        entity: entity.map(Cow::Borrowed),
        access: GORM.access(verb),
        line: row as u32 + 1,
        ..DataSource::default()
    })
}

/// A variable of the environment: `os.Getenv("LEAGUE_URL")`.
///
// port: src/extractors/plugins/go/data-sources.ts#ENV_RE@ca30081f75a6
fn variable(line: &str, row: usize) -> Option<DataSource<'_>> {
    let found = js_regex!(r#"\bos\.(Getenv|LookupEnv)\s*\(\s*["'`]([^"'`]+)["'`]"#).exec(line, 0)?;
    let name = ["os.", found.get(1)?].concat().into();
    Some(DataSource { kind: "env", name, target: found.get(2).map(Cow::Borrowed), line: row as u32 + 1, ..DataSource::default() })
}

/// The argument that begins at a place of a line. It may go on for seven lines more.
///
// port: src/extractors/plugins/go/data-sources.ts#expressionAt@dc09aecbdbcf
fn argument_at(text: &Text, row: usize, from: usize) -> String {
    expression(&text.forms.rows(text.forms.text, row, row + 8)[from..])
}

/// The expression that a text begins with, without its comments: an argument to its comma or to the bracket that closes the
/// call, a value to the end of its statement. Empty where the text ends before it does.
///
// port: src/extractors/plugins/go/data-sources.ts#expressionOf@dcc07629c9d9
// port: src/extractors/plugins/go/data-sources.ts#PIECE@d31caf006840
fn expression(text: &str) -> String {
    let (mut all, mut depth) = (String::new(), 0);
    let pieces = js_regex!(r#""(?:\\.|[^"\\\n])*"|`[^`]*`|'(?:\\.|[^'\\\n])+'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[\s\S]"#, "g");
    for piece in pieces.match_all(text).map(|piece| piece.as_str()).filter(|piece| !piece.starts_with("//") && !piece.starts_with("/*")) {
        let ends = match piece {
            "," | ";" | ")" | "}" | "]" => true,
            "\n" => !matches!(trim_end(&all).as_bytes().last(), None | Some(b'+')),
            _ => false,
        };
        if ends && depth == 0 {
            return trim(&all).to_owned();
        }
        match piece {
            "(" | "{" | "[" => depth += 1,
            ")" | "}" | "]" => depth -= 1,
            _ => {}
        }
        all.push_str(piece);
    }
    String::new()
}

/// A part of an address that is no text.
///
// port: src/extractors/plugins/go/data-sources.ts#urlHole@fedb6b15aefe
fn hole(part: &str) -> String {
    if part.contains(['{', '}']) || part.ends_with("...") {
        return "{}".to_owned();
    }
    ["${", &js_regex!(r"\s+", "g").replace(part, " "), "}"].concat()
}

/// The text that an expression puts together, with a hole for each part that is no text.
///
// port: src/extractors/plugins/go/data-sources.ts#builtText@97bbb1d7de63
fn built(value: &str) -> String {
    let of = |part: &str| string_literal(part).map(str::to_owned).or_else(|| formatted(part, &built)).unwrap_or_else(|| hole(part));
    terms(value).into_iter().filter(|part| !part.is_empty()).map(of).collect()
}

/// Whether an address is more than holes.
///
// port: src/extractors/plugins/go/data-sources.ts#hasText@f6901a45d962
fn has_text(address: &str) -> bool {
    !js_regex!(r"\$\{[^{}]*\}|\{\}", "g").replace(address, "").is_empty()
}

/// The address that an expression puts together. None where all of it is holes.
///
// port: src/extractors/plugins/go/data-sources.ts#urlText@62485bfa431f
fn joined(value: &str) -> Option<String> {
    string_literal(value).map(str::to_owned).or_else(|| Some(built(value)).filter(|address| has_text(address)))
}

/// How a line gives a name something.
enum Given {
    /// `club := …`, `var club = …`.
    New,
    /// `club = …`
    Again,
    /// `club += …`
    More,
}

/// The patterns of the lines that give one name something.
struct Holder {
    given: Rc<JsRegex>,
    /// Together with others, or in the head of a statement: `club, err := …`, `for _, club := range …`.
    bound: Rc<JsRegex>,
    declared: Rc<JsRegex>,
    parameter: Rc<JsRegex>,
}

impl Holder {
    fn of(name: &str) -> Self {
        const IS_ONE: &str = "a name is a pattern";
        Holder {
            given: dynamic(&[r"^\s*((?:var|const)\s+)?", name, r"(?:\s+string)?\s*(:=|\+=|=)(?!=)"].concat(), "").expect(IS_ONE),
            bound: dynamic(&[r"^\s*(?:(if|for|switch|case|\}\s*else\s+if)\s+)?(?:[\w.]+\s*,\s*)*", name, r"\s*(?:,[\w.,\s]*)?(:?=)(?!=)"].concat(), "")
                .expect(IS_ONE),
            declared: dynamic(&[r"^\s*var\s+", name, r"\b"].concat(), "").expect(IS_ONE),
            parameter: dynamic(&[r"\bfunc\s*\((?:[^()]*,)?\s*", name, r"\b"].concat(), "").expect(IS_ONE),
        }
    }
}

/// Where a line stands to a request below it, read from the request up.
#[derive(Default)]
struct Above {
    /// The blocks that end between the line and the request.
    closed: usize,
    /// The line stands in another branch of an `if` that the request stands in, or in another `case`.
    branch: bool,
    clause: bool,
    /// The line opens a block that the request stands in.
    opens: bool,
    /// What the line's own head binds is seen by the request: that of an `if` too whose other branch the request stands in.
    heads: bool,
    /// The line is the `case` that the request stands in.
    own_case: bool,
}

impl Above {
    fn pass(&mut self, code: &str) {
        self.opens = false;
        for byte in code.bytes().rev() {
            match byte {
                b'}' => self.closed += 1,
                b'{' if self.closed > 0 => self.closed -= 1,
                b'{' => self.opens = true,
                _ => {}
            }
        }
        self.heads = self.opens || self.branch && self.closed == 0;
        let labels = self.closed == 0 && !self.opens && js_regex!(r"^\s*(?:case\b|default\s*:)").test(code);
        self.own_case = labels && !self.clause;
        self.clause = labels || self.clause && !self.opens;
        if self.opens || self.closed == 0 {
            self.branch = self.opens && self.closed > 0;
        }
    }

    /// In a branch that the program does not go through on its way to the request.
    fn is_apart(&self) -> bool {
        self.branch || self.clause
    }

    fn is_visible(&self) -> bool {
        self.closed == 0 && !self.is_apart()
    }
}

/// The address that a local variable holds at a line: what it was given last above it, and what was added to that. None where
/// something nearer binds the name to what is not told. A field of the receiver has the name of its type.
///
// port: src/extractors/plugins/go/data-sources.ts#localUrl@9dbab5d2483d
fn held_address(text: &Text, row: usize, name: &str) -> Option<String> {
    let holder = Holder::of(name);
    let own = hole(name);
    let (mut address, mut is_settled, mut above) = (own.clone(), false, Above::default());
    for at in (row.saturating_sub(79)..=row).rev() {
        let line = text.raw(at);
        if let Some(function) = js_regex!(r"^func\b\s*(?:\(\s*([A-Za-z_]\w*)\s+\*?([A-Za-z_]\w*)\s*\))?").exec(line, 0) {
            if let Some((name, of)) = function.get(1).zip(function.get(2)) {
                address = address.replace(&["${", name, "."].concat(), &["${", of, "."].concat());
            }
            break;
        }
        if is_settled {
            continue;
        }
        let code = text.code(at);
        above.pass(code);
        let mut binds = (above.opens || at == row) && holder.parameter.test(code);
        if at < row && !binds {
            if let Some(found) = holder.given.exec(code, 0) {
                let how = match found.get(2) {
                    Some("+=") => Given::More,
                    Some("=") if found.get(1).is_none() => Given::Again,
                    _ => Given::New,
                };
                // What a block sets that ended may be what the request has: the block may have run.
                if if let Given::Again = how { above.is_apart() } else { !above.is_visible() } {
                    continue;
                }
                let mut value = built(&argument_at(text, at, found.end()));
                if let Given::More = how {
                    if value.is_empty() {
                        return None;
                    }
                    value.insert_str(0, &own);
                }
                address = address.replace(&own, &value);
                if is_too_long(&address) {
                    return None;
                }
                is_settled = !address.contains(&own);
                continue;
            }
            binds = match holder.bound.exec(code, 0) {
                Some(found) => match (found.get(1), found.get(2)) {
                    (Some("case"), _) => above.own_case,
                    (Some(_), _) => above.heads,
                    (None, Some("=")) => !above.is_apart(),
                    _ => above.is_visible(),
                },
                None => above.is_visible() && holder.declared.test(code),
            };
        }
        if binds {
            if address == own {
                return None;
            }
            is_settled = true;
        }
    }
    has_text(&address).then_some(address)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions::functions;
    use crate::testkit::with_text;

    /// `line kind name target` of each source, with what else it says.
    fn read(lines: &[&str]) -> Vec<String> {
        with_text(&lines.join("\n"), |text| {
            let told = |of: &DataSource| {
                let mut told = format!("{} {} {} {}", of.line, of.kind, of.name, of.target.as_deref().unwrap_or("-"));
                let column = of.column.map(|column| column.to_string());
                let more = [
                    ("at", column.as_deref()),
                    ("of", of.client.as_deref()),
                    ("ref", of.target_ref.as_deref()),
                    ("in", of.topic_syntax),
                    ("to", of.handler.as_deref()),
                ];
                more.iter().filter_map(|(key, value)| Some((key, (*value)?))).for_each(|(key, value)| told.extend([" ", key, " ", value]));
                told
            };
            sources(text, &functions(text)).iter().map(told).collect()
        })
    }

    #[test]
    fn a_raw_string_is_a_string_on_each_line() {
        assert_eq!(quoted_by_lines("a(`b \"c\"\nd`, \"`\\\"\", `"), "a(\"b \\\"c\\\"\"\n\"d\", \"`\\\"\", \"");
        assert_eq!(quoted_by_lines("a(\"b\\"), "a(\"b\\\"");
    }

    #[test]
    fn a_statement_stands_in_a_string_or_in_calls() {
        let source =
            ["row := q.Query(`SELECT name", "  FROM clubs WHERE id = ?`, id)", "db.Model(&models.Club{}).Find(&all)", "// db.Find(&clubs)", "tx.Save(&club)"];
        assert_eq!(read(&source), ["1 database SELECT clubs", "3 database GORM: Model Club", "5 database GORM: Save club"]);
    }

    #[test]
    fn a_request_has_an_address() {
        let source = [
            "const clubsPath = \"/clubs\"",
            "func (l *League) load(ctx context.Context, address string, id string) {",
            "\turl := \"http://\" + l.host + \"/clubs/\" + id",
            "\thttp.PostForm(url, nil)",
            "\thttp.Get(\"http://league/cars\")",
            "\thttp.Post(l.baseURL+\"/cars\", \"a\", nil)",
            "\treq, _ := http.NewRequestWithContext(ctx, http.MethodPut, address, nil)",
            "\treq, _ = http.NewRequest(\"GET\", url, nil)",
            "\treq = httptest.NewRequest(\"GET\", clubsPath, nil)",
            "\trouter.ServeHTTP(rec, req)",
            "\treq = httptest.NewRequest(\"GET\", \"/\", nil)",
            "\thttpClient.Get(\"/cups\")",
            "\thttpClient.Delete(name)",
            "\tredisClient.Get(ctx, key)",
            "\tl.baseURL = \"http://league:80\"",
            "}",
        ];
        let expected = [
            "4 api-call POST http://${League.host}/clubs/${id} at 1",
            "5 api-call GET http://league/cars at 1",
            "6 api-call POST ${l.baseURL}/cars at 1 of baseURL",
            "7 api-call PUT ${address} at 11",
            "8 api-call GET http://${League.host}/clubs/${id} at 10",
            "9 api-call GET /clubs at 7",
            "12 api-call GET /cups at 1",
            "13 api-call DELETE - at 1",
        ];
        assert_eq!(read(&source), expected);
        assert_eq!(read(&["import \"github.com/redis/go-redis/v9\"", "aClient.Get(key)", "aClient.Get(\"/cups\")"]), ["3 api-call GET /cups at 0"]);
    }

    #[test]
    fn an_address_has_a_hole_for_what_is_no_text() {
        let told = |lines: &[&str]| read(lines).iter().map(|row| row.splitn(4, ' ').last().unwrap_or_default().to_owned()).collect::<Vec<_>>();
        let source = [
            "http.Get(\"/cars/\" + id + \"/bays\")",
            "http.Get(fmt.Sprintf(\"%s/cars/%05d/%[2]d%%\", l.base+\"/v1\", id))",
            "http.Get(\"/cars/\" + // one car",
            "\tname(\"a+b\", `)`) + \"/bays\")",
            "http.Get(fmt.Sprintf(\"/cars/%s/%s/%s\", key{id}.text, all...))",
            "http.Get(fmt.Sprintf(\"%s%s\", base, id))",
            "address := fmt.Sprintf(\"/cars/%s\",",
            "\tid)",
            "aClient.Get(address)",
        ];
        let expected = [
            "/cars/${id}/bays at 0",
            "${l.base}/v1/cars/${id}/${id}% at 0",
            "/cars/${name(\"a+b\", `)`)}/bays at 0",
            "/cars/{}/{}/{} at 0",
            "- at 0",
            "/cars/${id} at 0",
        ];
        assert_eq!(told(&source), expected);
    }

    #[test]
    fn a_chain_of_resty_goes_over_lines() {
        let source = [
            "import \"github.com/go-resty/resty/v2\"",
            "const clubs = \"/clubs\"",
            "league := resty.New().SetBaseURL(\"http://league\")",
            "a, b := league.R().SetBody(Post(x)).Post(clubs)",
            "league.R().",
            "\t// why",
            "\tSetQuery(\"a\").",
            "\tGet(\"/cars/\" + id)",
            "league.R()",
            "other.R().Delete( \"/cups\")",
        ];
        let expected = ["4 api-call POST /clubs at 36 of league", "8 api-call GET /cars/${id} at 1 of league", "10 api-call DELETE /cups at 10"];
        assert_eq!(read(&source), expected);
    }

    #[test]
    fn a_message_names_a_topic() {
        let source = [
            "import (",
            "\t\"github.com/eclipse/paho.mqtt.golang\"",
            "\t\"github.com/dapr/go-sdk/client\"",
            "\t\"github.com/aws/aws-sdk-go-v2/service/sqs\"",
            ")",
            "const goals = \"goals\"",
            "m := &sarama.ProducerMessage{",
            "\tTopic: goals,",
            "}",
            "m = &sarama.ProducerMessage{Topic: topics.Cards}",
            "m = &sarama.ProducerMessage{",
            "}",
            "client.Subscribe(\"stadium/+\", 0, f)",
            "client.Publish(topics.Cards, 0, false, m)",
            "hub.Publish(\"cups\", Cup{a: 1, b: 2}); client.Publish(\"a,b\", byte(q.of(1)), false, m)",
            "client.SubscribeMultiple(map[string]byte{\"a/b\": 0,",
            "\tgoals: 1, topics.Cards: 2, x: 3}, f)",
            "client.PublishEvent(ctx, \"bus\", goals, data)",
            "s.AddTopicEventHandler(&common.Subscription{",
            "\tTopic: \"cards\",",
            "}, h)",
            "q.SendMessage(ctx, &sqs.SendMessageInput{QueueUrl: queueURL})",
            "ch.Consume(goals, \"\", true)",
            "ch.Publish(\"\", key, false, false, m)",
            "reader.ReadMessage(ctx, \"cups\")",
            "shelf.WriteMessages(\"a\")",
            "a := os.Getenv(\"LEAGUE_URL\")",
        ];
        let expected = [
            "7 queue-publish MQ: sarama ProducerMessage goals",
            "10 queue-publish MQ: sarama ProducerMessage topics.Cards ref topics.Cards",
            "11 queue-publish MQ: sarama ProducerMessage -",
            "13 queue-consume MQTT: subscribe stadium/+ in mqtt",
            "14 queue-publish MQTT: publish - ref topics.Cards in mqtt",
            "15 queue-publish MQTT: publish a,b in mqtt",
            "16 queue-consume MQTT: subscribe a/b in mqtt",
            "16 queue-consume MQTT: subscribe goals in mqtt",
            "16 queue-consume MQTT: subscribe - ref topics.Cards in mqtt",
            "18 queue-publish Dapr: PublishEvent goals",
            "19 queue-consume Dapr: AddTopicEventHandler cards",
            "22 queue-publish AWS: SendMessage - ref queueURL",
            "23 queue-consume MQ: Consume goals",
            "24 queue-publish MQ: Publish - ref key",
            "25 queue-consume MQ: ReadMessage cups",
            "27 env os.Getenv LEAGUE_URL",
        ];
        assert_eq!(read(&source), expected);
    }

    #[test]
    fn an_event_goes_by_its_type() {
        let source = [
            "func (n *Notify) Handle(m *Message) error { return nil }",
            "func a(e *models.GoalEvent, m events.Event) {",
            "\tevents.Dispatch(&CardEvent{})",
            "\tevents.DispatchOnCommit(s, e)",
            "\tbus.Emit(m)",
            "\tcup := &CupEvent{}",
            "\tbus.Emit(cup)",
            "\tevents.RegisterListener((&CardEvent{}).Name(), &Notify{})",
            "\tevents.RegisterListener((&CardEvent{}).Name(), &Other{})",
            "}",
        ];
        let expected = [
            "3 queue-publish Event: Dispatch CardEvent",
            "4 queue-publish Event: DispatchOnCommit GoalEvent",
            "7 queue-publish Event: Emit CupEvent",
            "8 queue-consume Event: RegisterListener CardEvent to Notify.Handle",
        ];
        assert_eq!(read(&source), expected);
    }
}
