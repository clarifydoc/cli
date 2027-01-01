//! Objects that describe a request: `{ method: "POST", url: "/clubs" }`.

use file_tree::Node;
use js_regex::js_regex;
use model::without_space;

use super::bodies::body_schema;
use super::clients::{is_of_resource, is_of_slice};
use super::names::{declared_param_in_scope, is_const, local_initializer};
use super::receivers::{is_global, is_handed_to_client, is_root, is_verb};
use super::templates::filled;
use super::urls::{is_param_hole, Urls};
use super::{has_prop, literal_string, object_prop_value};
use crate::data_sources::stores::{callee_leaf, ds, is_jquery_ajax, looks_like_url, member_root};
use crate::index::Index;
use crate::records::{DataSource, PathValue, Text};
use crate::shared::node_helpers::{enclosing_function_node, unwrap_expression};
use crate::syntax::{fields, kinds, Steps};

/// The keys that only a request has beside its address.
///
// port: src/extractors/plugins/javascript/data-sources.ts#REQUEST_KEYS@8acb27dd77d1
const REQUEST_KEYS: [&str; 9] = ["data", "body", "params", "queryParams", "headers", "dataType", "contentType", "traditional", "timeout"];

fn has_spread(object: Node) -> bool {
    object.named_children().any(|member| member.is(kinds().spread_element))
}

fn short_key<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    object.named_children().find(|member| member.is(kinds().shorthand_property_identifier) && member.text() == key)
}

/// The value of a name that a constant holds, unless a parameter hides it.
fn constant<'t>(index: &Index<'t>, name: Node<'t>) -> Option<Node<'t>> {
    if declared_param_in_scope(name.text(), name) {
        return None;
    }
    local_initializer(index, name).filter(|value| value.parent().is_some_and(is_const))
}

/// The text that a key of an object has, written there or held by a constant.
///
// port: src/extractors/plugins/javascript/data-sources.ts#heldLiteral@5706e16919ee
pub fn held_literal<'t>(index: &Index<'t>, object: Node<'t>, key: &str) -> Option<Text<'t>> {
    let value = object_prop_value(object, key);
    literal_string(index, value).or_else(|| {
        let name = value.filter(|value| value.is(kinds().identifier)).or_else(|| short_key(object, key))?;
        literal_string(index, Some(constant(index, name)?))
    })
}

/// The verb in the options of a request, also in those that a function is given: `json({ method: "POST" })`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#optionsMethod@beb6e47d4645
// port: src/extractors/plugins/javascript/data-sources.ts#constObjectLiteral@2d9894cef0db
pub fn options_method<'t>(index: &Index<'t>, options: Option<Node<'t>>) -> Option<Text<'t>> {
    let k = kinds();
    let mut options = options?;
    if options.is(k.call_expression) {
        options = options.child(fields().arguments)?.named_child(0)?;
    }
    if options.is(k.identifier) {
        options = constant(index, options).filter(|value| value.is(k.object) && !has_spread(*value))?;
    }
    let verb = held_literal(index, Some(options).filter(|options| options.is(k.object))?, "method")?;
    is_verb(&verb).then(|| verb.to_lowercase().into())
}

/// Whether options say nothing of a method, and nothing is spread into them that could.
///
// port: src/extractors/plugins/javascript/data-sources.ts#statesNoMethod@6e7c21fed995
pub fn states_no_method(options: Node<'_>) -> bool {
    options.is(kinds().object) && !has_prop(options, "method") && !has_spread(options)
}

/// Which parameter of the function around brings the method, where options only have one if the caller gives it:
/// `{ ...(method === undefined ? {} : { method }) }`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#conditionalMethodParam@ad0ea11ddbc1
pub fn conditional_method_param<'t>(index: &Index<'t>, options: Node<'t>, call: Node<'t>) -> Option<u32> {
    let (k, f) = (kinds(), fields());
    if !options.is(k.object) || has_prop(options, "method") {
        return None;
    }
    let mut with_method = None;
    for spread in options.named_children().filter(|member| member.is(k.spread_element)) {
        let choice = unwrap_expression(index, spread.named_child(0)).filter(|choice| choice.is(k.ternary_expression))?;
        let arm = |arm: u16| unwrap_expression(index, choice.child(arm)).filter(|arm| arm.is(k.object));
        let arms = [arm(f.consequence)?, arm(f.alternative)?];
        if arms.iter().any(|arm| has_prop(*arm, "method")) && with_method.replace((choice, arms)).is_some() {
            return None;
        }
    }
    let (choice, arms) = with_method?;
    let stated = match arms.map(|arm| arm.named_children().count()) {
        [0, 1] => arms[1],
        [1, 0] => arms[0],
        _ => return None,
    };
    let member = stated.named_child(0)?;
    let name = if member.is(k.shorthand_property_identifier) {
        Some(member).filter(|member| member.text() == "method")?
    } else {
        let pair = Some(member).filter(|member| member.is(k.pair) && member.text_of(f.key) == Some("method"))?;
        pair.child_of(f.value, k.identifier)?
    };
    let name = name.text();
    if !choice.text_of(f.condition).is_some_and(|condition| without_space(condition).contains(name)) {
        return None;
    }
    let parameters = enclosing_function_node(index, call)?.child(f.parameters)?;
    let mut parameters = parameters.named_children().filter(|parameter| !parameter.is(k.comment));
    let at = parameters.position(|parameter| parameter.child(f.pattern).unwrap_or(parameter).text() == name && parameter.child(f.value).is_none());
    at.map(|at| at as u32)
}

/// The name that an address begins with, or that it is.
fn head_of<'t>(index: &Index<'t>, address: Node<'t>) -> Option<Node<'t>> {
    let k = kinds();
    let address = unwrap_expression(index, Some(address))?;
    if address.is(k.identifier) {
        return Some(address);
    }
    let first = address.named_child(0).filter(|first| address.is(k.template_string) && first.is(k.template_substitution));
    first.filter(|first| first.start() == address.start() + 1)?.named_child(0).filter(|name| name.is(k.identifier))
}

/// The choice that an address takes its arms from: itself, or what the name at its beginning is declared with.
///
// port: src/extractors/plugins/javascript/data-sources.ts#urlCondition@316d67459b2b
fn choice_of<'t>(index: &Index<'t>, address: Node<'t>) -> Option<Node<'t>> {
    let is_choice = |node: &Node| node.is(kinds().ternary_expression);
    let own = unwrap_expression(index, Some(address)).filter(is_choice);
    own.or_else(|| {
        let head = head_of(index, address).filter(|head| !declared_param_in_scope(head.text(), *head))?;
        unwrap_expression(index, local_initializer(index, head)).filter(is_choice)
    })
}

/// A verb and an address for each side of one question: `method: id ? "PUT" : "POST"` beside `url: id ? one : all`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.conditionalRequests@b3ecfd6ff301
fn conditional_requests<'t>(index: &Index<'t>, object: Node<'t>) -> Option<[(Text<'t>, Text<'t>); 2]> {
    let (k, f) = (kinds(), fields());
    let method = unwrap_expression(index, object_prop_value(object, "method")).filter(|method| method.is(k.ternary_expression))?;
    let address = object_prop_value(object, "url").filter(|_| !has_spread(object))?;
    let verb = |arm: u16| literal_string(index, method.child(arm)).map(|verb| verb.to_lowercase()).filter(|verb| is_verb(verb));
    let verbs = [verb(f.consequence)?, verb(f.alternative)?];
    let question = without_space(method.text_of(f.condition)?);
    let choice = choice_of(index, address).filter(|_| verbs[0] != verbs[1])?;
    if question.is_empty() || without_space(choice.text_of(f.condition)?) != question {
        return None;
    }
    let whole = unwrap_expression(index, Some(address))?;
    let head = head_of(index, whole).filter(|_| whole.is(k.template_string));
    let url = |arm: u16| {
        let url = Urls::of(index).urls_of(choice.child(arm)?, false).into_iter().next()?;
        let url = match head {
            Some(head) => {
                let value = |name: &str| if name == head.text() { Some(url.clone()) } else { Urls::of(index).lookup(name, whole).map(|found| found.url) };
                filled(whole, &value).into()
            }
            None => url,
        };
        (looks_like_url(&url) || is_param_hole(&url, object)).then_some(url)
    };
    let urls = [url(f.consequence)?, url(f.alternative)?];
    if urls[0] == urls[1] {
        return None;
    }
    let ([first, second], [one, other]) = (verbs, urls);
    Some([(first.into(), one), (second.into(), other)])
}

/// The first call behind the declaration of an object that is given the object by its name.
///
// port: src/extractors/plugins/javascript/data-sources.ts#objectHandedTo@c6ef77e84653
fn handed_to<'t>(index: &Index<'t>, object: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let declarator = object.parent().filter(|declarator| declarator.is(k.variable_declarator) && is_const(*declarator))?;
    if declarator.child(f.value)?.index() != object.index() || has_spread(object) {
        return None;
    }
    let name = declarator.child_of(f.name, k.identifier)?.text();
    let opens = |around: &Node| crate::shared::node_helpers::is_function(*around) || around.is_one_of(&[k.statement_block, k.program]);
    let scope = declarator.around().find(opens)?;
    let mut calls = index.request_facts().handed(index, name).iter();
    let is_behind = |call: &&Node<'t>| call.start() > declarator.end() && scope.index() <= call.index() && call.index() < scope.end_index();
    calls.find(|call| is_behind(call) && !declared_param_in_scope(name, **call)).copied()
}

/// Which parameter of the function fills the holes of the address, where the object spreads it: `{ url: "/clubs/{id}", ...options }`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#spreadPathValues@725ee128e6e9
fn spread_path_values<'t>(index: &Index<'t>, object: Node<'t>, url: &str) -> Option<PathValue<'t>> {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"\{[A-Za-z_$][\w$]*\}").test(url) {
        return None;
    }
    let spread = object.named_children().find(|member| member.is(k.spread_element))?.named_child(0).filter(|spread| spread.is(k.identifier))?;
    let function = enclosing_function_node(index, object)?;
    let at = if let Some(only) = function.child(f.parameter) {
        (only.is(k.identifier) && only.text() == spread.text()).then_some(0)?
    } else {
        let mut parameters = function.child(f.parameters)?.named_children().filter(|parameter| !parameter.is(k.comment));
        parameters.position(|parameter| parameter.child(f.pattern).unwrap_or(parameter).text() == spread.text())?
    };
    Some(PathValue { index: at as u32, field: "path".into() })
}

/// A function of the project that is named for sending requests.
///
// port: src/extractors/plugins/javascript/data-sources.ts#REQUEST_CALLEE_RE@3fb1ff0ea44d
fn is_sender_name(name: &str) -> bool {
    js_regex!(r"^(?:request|\w+Request|sendRequest|httpRequest)$").test(name)
}

// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn request_descriptors<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) {
    let (k, f) = (kinds(), fields());
    if !(has_prop(node, "url") || has_prop(node, "path")) || is_of_resource(index, node) {
        return;
    }
    let given = node.parent().filter(|parent| parent.is(k.arguments));
    let handed_to = if given.is_some() { given.and_then(Node::parent) } else { handed_to(index, node) };
    let function = handed_to.and_then(|call| call.child(f.function));
    let callee = function.and_then(|function| callee_leaf(Some(function))).filter(|callee| !callee.is_empty());
    let stated = held_literal(index, node, "method").or_else(|| literal_string(index, object_prop_value(node, "type")));
    let of_callee = || callee.as_ref().filter(|callee| is_verb(callee) && object_prop_value(node, "url").is_some());
    let method = stated.filter(|verb| is_verb(verb)).or_else(|| of_callee().cloned()).map(|verb| verb.to_lowercase());
    let is_read_elsewhere = || has_prop(node, "handler") || is_of_slice(index, node);
    let row = |name: Text<'t>, target| DataSource {
        kind: "api-call",
        name,
        target: Some(target),
        line: index.line(node),
        column: Some(index.column(node)),
        ..DataSource::default()
    };
    if let Some(both) = method.is_none().then_some(node).and_then(|node| conditional_requests(index, node)) {
        if !is_read_elsewhere() {
            sources.extend(both.into_iter().map(|(verb, url)| ds(row(verb, url))));
        }
        return;
    }
    let mut urls = Urls::of(index).of_key(node, "url");
    if urls.is_empty() && method.is_some() && is_handed_to_client(node) {
        urls = Urls::of(index).of_key(node, "path");
    }
    let mut urls = urls.into_iter();
    let Some(url) = urls.next().filter(|url| !url.is_empty() && !is_read_elsewhere()) else { return };
    // Without a method it is a request where it is handed on with what only a request has.
    let is_request = || {
        let is_named = || given.is_some() && REQUEST_KEYS.iter().any(|key| has_prop(node, key));
        let is_sent = || is_jquery_ajax(function) || callee.as_deref().is_some_and(is_sender_name);
        handed_to.is_some() && (looks_like_url(&url) || is_param_hole(&url, node)) && (is_named() || is_sent())
    };
    if method.is_none() && !is_request() {
        return;
    }
    let client = function.filter(|function| function.is(k.member_expression)).and_then(|function| member_root(function));
    let body = ["data", "json", "body"].into_iter().find_map(|key| object_prop_value(node, key));
    sources.push(ds(DataSource {
        request_body: body.and_then(|body| body_schema(index, body, 0)),
        path_values: spread_path_values(index, node, &url),
        target_alternatives: urls.collect(),
        client: client.filter(|client| !client.is_empty() && !is_root(client) && !is_global(client)),
        order: vec![("requestBody", "endpoint"), ("targetAlternatives", "pathValues")],
        ..row(method.map_or("request".into(), Text::from), url)
    }));
}
