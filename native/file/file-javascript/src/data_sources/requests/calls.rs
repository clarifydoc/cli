//! A call that sends a request: `fetch(…)`, a verb of a client, `$.post(…)`.

use file_tree::Node;
use js_regex::js_regex;

use super::bodies::body_of;
use super::clients::is_named;
use super::descriptors::{conditional_method_param, options_method, states_no_method};
use super::receivers::{is_client, is_client_chain, is_client_instance, is_collection, is_declared, is_global, is_root, is_verb};
use super::{literal_string, resolve_url_arg, Requested, ResolvedUrl, HTTP_VERBS};
use crate::data_sources::stores::{
    direct_receiver, ds, expected_for, is_http_root, jquery_shorthand_verb, looks_like_url, member_root, names_source_symbol, reads_for, unbound_this_hole,
    url_shaped,
};
use crate::data_sources::visit::Asked;
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{DataSource, Text};
use crate::routes::verb_call::{classify_verb_call, VerbCallKind};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// The keys of a request as they are written, each before the one that it would stand behind.
const ORDER: [(&str, &str); 4] = [("thisUnbound", "targetChoice"), ("baseEnv", "column"), ("targetConfidence", "client"), ("methodParam", "clientUnconfirmed")];

/// Whether an address leads out of no page: `data:`, `blob:`.
pub fn is_held_in_page(url: &str) -> bool {
    js_regex!(r"^(?:data|blob):", "i").test(url)
}

/// What a call is made on, and how sure that is a client for requests.
struct Sender<'t> {
    /// The beginning of the chain, and the name right before the verb.
    root: Option<Text<'t>>,
    receiver: Option<Text<'t>>,
    /// The verb of a short form of jQuery: `$.post(…)`.
    jquery: Option<&'static str>,
    /// One that the file makes itself.
    is_instance: bool,
    /// One that comes from another file of the project, which alone knows whether it is one.
    is_imported: bool,
    is_trusted: bool,
}

impl<'t> Sender<'t> {
    fn of(index: &Index<'t>, asked: &Asked<'t>, callee: Node<'t>, name: &str, first: Option<Node<'t>>, jquery: Option<&'static str>) -> Self {
        let (k, f) = (kinds(), fields());
        let is_member = callee.is(k.member_expression);
        let root = is_member.then(|| member_root(callee)).flatten();
        let receiver = is_member.then(|| direct_receiver(callee)).flatten();
        let of = receiver.as_deref().filter(|receiver| !receiver.is_empty());
        let is_client = jquery.is_some() || is_client_chain(index, callee, root.as_deref()) || of.is_some_and(|receiver| is_client(index, receiver));
        let plain = of.filter(|receiver| root.as_deref() == Some(*receiver) && callee.child_of(f.object, k.identifier).is_some() && HTTP_VERBS.contains(&name));
        let is_instance = plain.is_some_and(|name| index.request_facts().is_instance(index, name));
        let is_open = plain.filter(|_| !is_instance && !is_client);
        let is_imported = is_open.is_some_and(|name| index.imported_databases().project_names.contains(name) && !is_declared(index, name));
        // `request(…)` alone is the library where the file loads it, or is called as one: `request("POST", url)`.
        let is_verb_first = || first.is_some_and(|first| first.is(k.string) && is_verb(strip_quotes(first.text())));
        let is_library = || {
            let is_known = js_regex!(r"^(?:fetch|axios)$", "i").test(name) || is_verb_first() || index.imported_databases().names.contains(name);
            callee.is(k.identifier) && is_known
        };
        let is_exact = is_root(name) && (is_client || asked.injected_fetch || of.is_some_and(is_global) || is_library());
        Sender { is_trusted: is_exact || is_client || is_instance, root, receiver, jquery, is_instance, is_imported }
    }

    fn receiver(&self) -> Option<&str> {
        self.receiver.as_deref().filter(|receiver| !receiver.is_empty())
    }

    /// The name of the client whose address is put before that of the request.
    fn client(&self, index: &Index<'t>) -> Option<Text<'t>> {
        let is_client = |root: &str| is_name(root) && !is_global(root) && (!is_root(root) || is_client_instance(index, root));
        self.root.clone().filter(|root| is_client(root))
    }
}

/// `/^[A-Za-z0-9_.~-]+(?:[?#][^\s]*)?$/`: a path below the address of a client.
///
// port: src/extractors/plugins/javascript/data-sources.ts#RELATIVE_WORD@ab73b17351bd
fn is_path(url: &str) -> bool {
    js_regex!(r"^[A-Za-z0-9_.~-]+(?:[?#][^\s]*)?$").test(url)
}

/// Whether a row can be written for the call, and whether another file has the last word on it.
fn is_sent<'t>(index: &Index<'t>, sender: &Sender<'t>, address: &ResolvedUrl<'t>, first: Option<Node<'t>>) -> Option<bool> {
    let url = &*address.url;
    let is_path = || (sender.is_instance || sender.is_imported) && (looks_like_url(url) || is_path(url));
    let is_url = if sender.is_trusted {
        looks_like_url(url) || is_path()
    } else {
        url_shaped(url) && !names_source_symbol(url) && !sender.receiver().is_some_and(|receiver| is_collection(index, receiver))
    };
    let is_other_text = sender.jquery.is_some() && !is_url && first.is_some_and(|first| first.is(kinds().string));
    if !is_other_text && (is_url || sender.is_trusted) {
        return Some(false);
    }
    (sender.is_imported && is_path() && !names_source_symbol(url)).then_some(true)
}

// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn http_request<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> Requested {
    let (k, f) = (kinds(), fields());
    let (Some(name), Some(callee)) = (asked.name.as_deref().filter(|_| is_named(asked)), asked.callee) else { return Requested::No };
    let call = asked.call;
    let jquery = jquery_shorthand_verb(Some(callee), name);
    let is_short = jquery.is_some();
    if !is_http_root(name) && !is_verb(name) && !is_short || call.parent().is_some_and(|parent| parent.is(k.decorator)) {
        return Requested::No;
    }
    if !is_short && classify_verb_call(index, call) == VerbCallKind::Route {
        return Requested::No;
    }
    let given = call.child(f.arguments);
    let mut first = given.and_then(|given| given.child_at(1));
    let positional: Vec<Node> = given.into_iter().flat_map(Node::named_children).filter(|given| !given.is(k.comment)).collect();
    let sender = Sender::of(index, asked, callee, name, positional.first().copied(), jquery);
    let mut verb: Text = sender.jquery.map_or_else(|| name.to_owned().into(), Text::from);
    // `http.request("POST", url)`: the verb comes first.
    if let [stated, address, ..] = positional.as_slice() {
        let is_open = sender.is_trusted && js_regex!(r"^(?:request|needle)$", "i").test(name);
        let stated_verb = is_open.then_some(*stated).and_then(|stated| literal_string(index, Some(stated))).filter(|stated| is_verb(stated));
        if let Some(stated) = stated_verb {
            verb = stated.to_lowercase().into();
            first = Some(*address);
        }
        // `API.get("league", "/clubs")`: Amplify names the API first.
        if sender.receiver.as_deref() == Some("API") && is_verb(&verb) && stated.is(k.string) && index.request_facts().said(index).amplify {
            first = Some(*address);
        }
    }
    let mut method_param = None;
    if !is_verb(&verb) {
        let (options, is_bare) = (positional.get(1).copied(), callee.is(k.identifier));
        let is_fetch = js_regex!(r"^(?:fetch|\$fetch|ofetch|useFetch|useLazyFetch)$", "i").test(name) && is_bare;
        let is_of_sdk = sender.receiver.as_deref() == Some("oazapfts") && js_regex!(r"^fetch(?:Json|Blob|Text)$").test(name);
        if let Some(stated) = options_method(index, options) {
            verb = stated;
        } else if (is_fetch && (positional.len() == 1 || options.is_some_and(|options| states_no_method(options)))) || is_of_sdk {
            verb = "get".into();
        } else if is_bare && js_regex!(r"^fetch$", "i").test(name) {
            method_param = options.and_then(|options| conditional_method_param(index, options, call));
        }
    }
    // `request(app).get("/clubs")`: the verb behind it is the request.
    let behind = call.parent().filter(|behind| callee.is(k.identifier) && name == "request" && behind.is(k.member_expression));
    if behind.and_then(|behind| behind.text_of(f.property)).is_some_and(is_verb) {
        return Requested::Whole;
    }
    let is_client = |first: &Node| js_regex!(r"^(?:this\.)?(?:axios\w*|http(?:Client)?|client|instance)$", "i").test(first.text());
    let Some(mut address) = first.filter(|first| !is_client(first)).and_then(|first| resolve_url_arg(index, first)) else { return Requested::No };
    // jQuery reads an address from the page on: `$.post("clubs/order")`.
    if sender.jquery.is_some() && !address.url.starts_with('/') && js_regex!(r"^\.?\/?[\w.-]+(?:\/[\w.{}:$-]*)+$").test(&*address.url) {
        address.url = format!("/{}", address.url.strip_prefix("./").unwrap_or(&address.url)).into();
    }
    if is_held_in_page(&address.url) {
        return Requested::Whole;
    }
    let Some(is_open) = is_sent(index, &sender, &address, first) else { return Requested::No };
    let request_body = body_of(index, &verb, &positional, first);
    sources.push(ds(DataSource {
        kind: "api-call",
        name: verb,
        this_unbound: unbound_this_hole(call, &address.url, &address.alternatives),
        target_choice: address.choice && !address.alternatives.is_empty(),
        target: Some(address.url),
        target_alternatives: address.alternatives,
        line: index.line(call),
        column: Some(index.column(call)),
        base_env: address.base_env.filter(|base| !base.is_empty()),
        client: sender.client(index),
        target_confidence: Some(address.confidence).filter(|confidence| *confidence == "AMBIGUOUS"),
        client_unconfirmed: is_open,
        method_param,
        request_body,
        response_reads: reads_for(index, call, name),
        expected_response_fields: expected_for(index, call, name),
        order: ORDER.to_vec(),
        ..DataSource::default()
    }));
    Requested::Row
}
