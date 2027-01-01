//! What a call is made on: a client for requests, or something of the file that only has the same verbs.

use crate::node_utils::{is_key, is_member_path};
use crate::shared::node_helpers::unwrap_parenthesized;
use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupSet;
use model::trim;

use super::names::value_of;
use super::HTTP_VERBS;
use crate::data_sources::stores::{callee_leaf, direct_receiver, fetch_operand, is_http_root, member_root};
use crate::index::Index;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/data-sources.ts#HTTP_ROOTS@5c31d66b15f6
pub fn is_root(name: &str) -> bool {
    matches!(&*name.to_lowercase(), "fetch" | "axios" | "http" | "request" | "ajax" | "needle" | "got")
}

/// Whether a name is one of the globals that a client can hang on.
///
// port: src/extractors/plugins/javascript/data-sources.ts#GLOBAL_RECEIVERS@c31f5a83af8e
pub fn is_global(name: &str) -> bool {
    matches!(name, "$" | "jQuery" | "window" | "globalThis" | "self")
}

/// The name of a client for requests.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#HTTP_RECEIVER_RE@7239970e8ec9
fn is_client_name(name: &str) -> bool {
    js_regex!(r"^\$?(http|axios|ky|got|api|request|requests|needle)(client|service)?$", "i").test(name) || js_regex!(r"client$", "i").test(name)
}

/// Whether what a call is made on is a client by its name.
pub fn is_client(index: &Index, name: &str) -> bool {
    is_client_name(name) && !is_local_like_library(index, name) && !is_dynamo_client(index, name)
}

/// The text of a chain that is only read, `http.silent.put`. Nothing for one with a call or an index in it.
pub fn plain_chain<'t>(index: &Index<'t>, function: Node<'t>) -> Option<String> {
    let member = kinds().member_expression;
    let mut head = function;
    while head.is(member) {
        head = head.child(fields().object)?;
    }
    if !function.is(member) || head.named_child(0).is_some() {
        return None;
    }
    Some(model::without_space(&crate::shared::node_helpers::code_text(index, function)).into_owned())
}

/// A chain that begins with a client and does not go through the data of a request: `http.params.get("x")` reads a parameter.
///
// port: src/extractors/plugins/javascript/data-sources.ts#CLIENT_ROOT_RE@86f797120a18
// port: src/extractors/plugins/javascript/data-sources.ts#REQUEST_DATA_SEGMENT@7af2018f509a
pub fn is_client_chain<'t>(index: &Index<'t>, function: Node<'t>, root: Option<&str>) -> bool {
    let is_client = |root: &str| js_regex!(r"^\$?(http|axios|ky|got|api|needle)(client|service)?$", "i").test(root) && !is_local_like_library(index, root);
    let Some(chain) = root.filter(|root| is_client(root)).and_then(|_| plain_chain(index, function)) else { return false };
    let mut middle: Vec<&str> = chain.split('.').skip(1).collect();
    middle.pop();
    is_member_path(&chain)
        && !middle.iter().any(|part| js_regex!(r"^(?:params|query|headers|body|data|cookies|searchParams|form|files|session)$", "i").test(*part))
}

/// A name that holds a client of DynamoDB: its `get` reads a table.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.isDynamoClient@c092cbbfb791
fn is_dynamo_client(index: &Index, name: &str) -> bool {
    index.text.contains("DynamoDB")
        && index.request_facts().of_name("dynamo", name, || {
            let name = escape(name);
            let made = dynamic(
                &format!(r"(?:^|[\s,;({{]){name}\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*(?:new\s+[\w$.]*DynamoDB\w*|DynamoDB(?:Document)?(?:Client)?\.from)\b"),
                "",
            );
            made.is_ok_and(|made| made.test(index.text))
        })
}

/// Whether the name of a library is that of a client with an address of its own, made here or loaded from the project.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.isClientInstance@e0972b0d87f3
pub fn is_client_instance(index: &Index, name: &str) -> bool {
    index.imported_databases().project_names.contains(name)
        || index.request_facts().of_name("instance", name, || {
            let made = dynamic(&format!(r"\b(?:const|let|var)\s+{name}\s*(?::[^=;\n]*)?=\s*(?!require\s*\()[\w$]"), "");
            made.is_ok_and(|made| made.test(index.text))
        })
}

/// Whether the file declares a name itself.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.declaredLocally@fab038a3a0e9
pub fn is_declared(index: &Index, name: &str) -> bool {
    index.request_facts().of_name("declared", name, || {
        let declared = dynamic(&format!(r"\b(?:const|let|var)\s+{}\s*(?::[^=;\n]*)?=", escape(name)), "");
        declared.is_ok_and(|declared| declared.test(index.text))
    })
}

/// A variable that has the name of a library and is not made with it: `const got = players(…)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.localNamedLikeLibrary@210f75b43dc9
fn is_local_like_library(index: &Index, name: &str) -> bool {
    if !matches!(name, "got" | "ky") || index.imported_databases().names.contains(name) {
        return false;
    }
    index.request_facts().of_name("library", name, || {
        let declared = dynamic(&[r"\b(?:const|let|var)\s+", name, r"\s*=\s*([^;\n]*)"].concat(), "");
        let value = declared.ok().and_then(|declared| declared.first_group(index.text));
        value.is_some_and(|value| !js_regex!(r"\b(?:got|ky)\s*\.\s*(?:extend|create)\s*\(").test(value))
    })
}

/// The names of the file that hold a map, a set, or the parts of an address or a form.
pub fn collections(text: &str) -> LookupSet<&str> {
    const KINDS: &str = "(?:Map|Set|WeakMap|WeakSet|URLSearchParams|Headers|FormData)";
    let held = dynamic(
        &format!(
            r"(?:^|[\s,;({{])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*(?:Readonly)?{KINDS}\b[^=;\n]*)?=\s*new\s+{KINDS}\b|(?:^|[\s,;({{])([A-Za-z_$][\w$]*)\s*[?!]?:\s*(?:Readonly)?{KINDS}\s*<"
        ),
        "g",
    );
    let Ok(held) = held else { return LookupSet::new() };
    held.match_all(text).filter_map(|held| held.first_of(1..=2)).collect()
}

/// Whether a name holds a collection, whose `get` is no request.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.isCollectionReceiver@6529d9f2c120
// port: src/extractors/plugins/javascript/data-sources.ts#NON_HTTP_RECEIVERS@27616f886f6b
#[rustfmt::skip]
pub fn is_collection(index: &Index, name: &str) -> bool {
    matches!(
        name,
        "cy" | "searchParams" | "params" | "query" | "headers" | "formData" | "map" | "cache" | "store"
            | "localStorage" | "sessionStorage" | "storage" | "registry" | "seen" | "visited"
    ) || index.request_facts().is_collection(index, name)
}

/// Whether one side of a choice, as it is written, is `fetch`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#FETCH_OPERAND_RE@0d60a74946d4
fn holds_fetch(value: &str) -> bool {
    let sides = js_regex!(r"\?\?|\|\|").split(value, None);
    sides.len() > 1
        && sides.into_iter().flatten().any(|side| js_regex!(r"^\(?\s*(?:(?:globalThis|window|self|global)\s*\??\.\s*)?fetch\s*\)?$").test(trim(side)))
}

/// The fields and names that are given `fetch` where nothing else is there.
pub fn fetchers(text: &str) -> LookupSet<&str> {
    let given = js_regex!(r"(?:\bthis\s*\.\s*|^\s*)([\w$]+)\s*=(?!=)(?=\s*([^;\n]+))", "gm").match_all(text);
    given.filter(|given| given.get(2).is_some_and(holds_fetch)).filter_map(|given| given.get(1)).collect()
}

/// Whether what is called is `fetch`, or one that the function is given in place of it: `const send = options.fetch ?? fetch`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.injectedFetch@0945fc26772e
pub fn is_injected_fetch<'t>(index: &Index<'t>, function: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    if !index.request_facts().said(index).fetch {
        return false;
    }
    if function.is(k.identifier) {
        let value = value_of(index, function.text(), function).and_then(unwrap_parenthesized);
        let choice = value.filter(|value| value.is(k.binary_expression) && matches!(value.text_of(f.operator), Some("??" | "||")));
        return choice.is_some_and(|choice| fetch_operand(choice));
    }
    if !function.is(k.member_expression) || function.child_of(f.object, k.this).is_none() {
        return false;
    }
    let Some(name) = function.text_of(f.property).filter(|name| !name.is_empty()) else { return false };
    if is_key(name) {
        return index.request_facts().is_fetcher(index, name);
    }
    index.request_facts().of_name("fetch", name, || {
        let given = dynamic(&[r"(?:\bthis\s*\.\s*|^\s*)", &escape(name), r"\s*=(?!=)\s*([^;\n]+)"].concat(), "gm");
        given.is_ok_and(|given| given.match_all(index.text).any(|given| given.get(1).is_some_and(holds_fetch)))
    })
}

/// Whether an object is given to a client for requests: `http.request({…})`, `axios({…})`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.passedToHttpClient@b5d023c84ad6
pub fn is_handed_to_client(object: Node<'_>) -> bool {
    let (k, f) = (kinds(), fields());
    let call = object.parent().filter(|given| given.is(k.arguments)).and_then(Node::parent);
    let Some(function) = call.and_then(|call| call.child(f.function)) else { return false };
    let Some(leaf) = callee_leaf(Some(function)).filter(|leaf| !leaf.is_empty()) else { return false };
    if function.is(k.identifier) {
        return is_http_root(&leaf);
    }
    let receiver = function.is(k.member_expression).then(|| direct_receiver(function).or_else(|| member_root(function))).flatten();
    receiver.is_some_and(|name| is_client_name(&name) || js_regex!(r"^https?$", "i").test(&*name)) && (is_root(&leaf) || is_verb(&leaf))
}

/// Whether a name is that of a verb, in letters of any size.
pub fn is_verb(name: &str) -> bool {
    HTTP_VERBS.contains(&&*name.to_lowercase())
}
