//! The parts of an address that a function returns: its base, the path that the caller hands in, and what a call puts around it.

use file_core::docs::one_spaced;
use file_tree::Node;
use js_regex::js_regex;
use model::without_space;

use super::returns::Locals;
use crate::index::{Index, Names};
use crate::node_utils::awaited_call;
use crate::records::Text;
use crate::server_listens::without_quotes;
use crate::shared::node_helpers::unwrap_parenthesized;
use crate::syntax::{fields, kinds, Steps};
use crate::type_aliases::top_declarations;

/// A parameter with the name of what it holds: an address or a path.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#URL_PARAM@8dacd0fce0c6
pub fn is_address_param(name: &str, params: &Names) -> bool {
    params.contains(name) && js_regex!(r"^(?:url|uri|path|pathname|route|endpoint|resource)$", "i").test(name)
}

/// The parameter behind a base with a name, `path` of `${API_BASE}{path}`. A name in capitals is a base. Any other one has to be
/// a constant of the file that holds a text, or with `of_environment` one of the environment that has a host to fall back on.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#namedBaseHandedPath@cb88e1b438e1
// port: src/extractors/plugins/javascript/functions-classes.ts#namedBasePath@63a002e4503f
pub fn named_base_path<'a>(index: &Index, address: &'a str, of_environment: bool) -> Option<&'a str> {
    let (k, f) = (kinds(), fields());
    let found = js_regex!(r"^\$\{([A-Za-z_$][\w$]*)\}\{([A-Za-z_$][\w$]*)\}$").exec(address, 0)?;
    let (base, path) = (found.get(1)?, found.get(2));
    if js_regex!(r"^[A-Z][A-Z0-9_]*$").test(base) {
        return path;
    }
    let constants = top_declarations(index).filter(|declaration| declaration.is(k.lexical_declaration) && declaration.text().starts_with("const"));
    let mut values = constants.flat_map(Node::named_children).filter(|entry| entry.text_of(f.name) == Some(base)).filter_map(|entry| entry.child(f.value));
    let is_base = |value: Node| if of_environment { is_host_of_environment(value) } else { value.is_one_of(&[k.string, k.template_string]) };
    values.any(is_base).then_some(path)?
}

/// `process.env.CLUB_HOST ?? "https://club.example"`: a base that adds nothing to a path.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#ENV_ORIGIN_VALUE@a147f2aed3aa
fn is_host_of_environment(value: Node) -> bool {
    let host = js_regex!(r#"^(?:import\.meta\.env|process\.env)\b[\w$.\[\]'"]*\s*(?:\?\?|\|\|)\s*(['"`])https?:\/\/[^/'"`\s]+\/?\1$"#);
    host.test(&*one_spaced(value.text()))
}

/// The key that an object for a request states its address under, and the address.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#descriptorUrl@139af3cf9ae9
// port: src/extractors/plugins/javascript/functions-classes.ts#DESCRIPTOR_URL_KEY@791576545401
pub fn descriptor_url(expression: Node<'_>) -> Option<(&str, Node<'_>)> {
    let (k, f) = (kinds(), fields());
    let object = unwrap_parenthesized(expression).filter(|object| object.is(k.object))?;
    object.named_children().filter(|entry| entry.is(k.pair)).find_map(|entry| {
        let key = without_quotes(entry.text_of(f.key)?);
        let value = entry.child(f.value)?;
        let is_address = js_regex!(r"^(?:url|uri|path|endpoint)$").test(key) && value.is_one_of(&[k.string, k.template_string, k.binary_expression]);
        is_address.then_some((key, value))
    })
}

/// `this.addressOf(id, "photo")` as `${this.addressOf({id}, "photo")}`, where its arguments are parameters and plain values.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#thisMethodCall@c09e6bd2f812
pub fn this_method_call<'t>(call: Node<'t>, params: &Names<'t>) -> Option<String> {
    let (k, f) = (kinds(), fields());
    let method = call.child_of(f.function, k.member_expression).filter(|_| call.is(k.call_expression))?;
    method.child_of(f.object, k.this)?;
    let handed = |argument: Node<'t>| {
        if argument.is(k.identifier) {
            return params.contains(argument.text()).then(|| ["{", argument.text(), "}"].concat());
        }
        argument.is_one_of(&[k.string, k.number, k.null, k.true_word, k.false_word]).then(|| argument.text().to_string())
    };
    let handed: Vec<String> = call.child(f.arguments).into_iter().flat_map(Node::named_children).map(handed).collect::<Option<_>>()?;
    Some(["${this.", method.text_of(f.property)?, "(", &handed.join(", "), ")}"].concat())
}

/// What an `URL` that is returned is made of: `path` for `url.href`, `url.toString()` and `String(url)` with `url = new URL(path)`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#urlObjectArgument@6ead7bc2e1b4
pub fn url_object_argument<'t>(returned: Node<'t>, locals: &Locals<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let object_of =
        |member: Node<'t>, name: &str| member.child(f.object).filter(|_| member.is(k.member_expression) && member.text_of(f.property) == Some(name));
    let url = if returned.is(k.call_expression) {
        let called = returned.child(f.function)?;
        let handed = || returned.child(f.arguments).filter(|_| called.text() == "String").and_then(|handed| handed.named_child(0));
        object_of(called, "toString").or_else(handed)
    } else {
        object_of(returned, "href")
    };
    let made = locals.values.get(url.filter(|url| url.is(k.identifier))?.text()).filter(|made| made.is(k.new_expression))?;
    made.child(f.arguments).filter(|_| made.text_of(f.constructor) == Some("URL"))?.named_child(0)
}

/// The path that a function of the project puts a base and a query around: the first argument of `addressOf("/clubs", query)`.
/// A call that sends a request is none.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#decoratedPath@5f453cb1c0ed
// port: src/extractors/plugins/javascript/functions-classes.ts#REQUEST_CALLEE@9dc1232865da
pub fn decorated_path(expression: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let called = expression.child_of(f.function, k.identifier).filter(|_| expression.is(k.call_expression))?;
    let first = expression.child(f.arguments)?.named_child(0).filter(|first| first.is_one_of(&[k.string, k.template_string]))?;
    let sends = js_regex!(r"^(?:fetch|request|get|post|put|patch|delete|head|axios|ajax|send|open)$", "i").test(called.text());
    (!sends && js_regex!(r#"^['"`]\/"#).test(first.text())).then_some(first)
}

/// The call that an address begins with: `this.base()` of `` `${this.base()}/clubs` `` and of `this.base() + "/clubs"`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#leadingBaseText@df0f354e8909
pub fn leading_base_text<'t>(index: &Index<'t>, address: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut first = address;
    while first.is(k.binary_expression) && first.text_of(f.operator) == Some("+") {
        first = first.child(f.left)?;
    }
    let call = if first.is(k.template_string) {
        let hole = first.named_child(0).filter(|hole| hole.is(k.template_substitution) && hole.start() == first.start() + 1)?;
        awaited_call(index, hole.named_child(0))
    } else {
        awaited_call(index, Some(first)).filter(|_| first.index() != address.index())
    };
    Some(call?.text().into())
}

/// Whether a later pass may know what a source holds: a field of `this`, or a name with at most two members. What a browser and a
/// process hold is only known when it runs, and so is a longer chain.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#resolvableHole@d2bf96824284
pub fn is_resolvable(source: &str) -> bool {
    let source = without_space(source);
    if js_regex!(r"^this\.[A-Za-z_$][\w$]*$").test(&*source) {
        return true;
    }
    js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,2}$").test(&*source)
        && !js_regex!(r"^(?:this|window|document|location|globalThis|self|navigator|process|import)\b").test(&*source)
}

/// An address without its host, and without a hole before the first `/`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#stripUrlBase@a0f25d9fce23
pub fn strip_url_base(address: &str) -> &str {
    let path = js_regex!(r"^https?:\/\/[^/]+", "i").strip_start(address);
    if path.starts_with("{}/") {
        &path[2..]
    } else {
        path
    }
}
