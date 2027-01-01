//! Routes that are registered one behind the other in one expression.

use file_tree::Node;

use super::paths::join_prefix;
use super::small;
use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::{first_given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// Whether the file loads Hono.
///
// port: src/extractors/plugins/javascript/routes/express.ts#isHonoFile@0b0c49d7d70b
pub fn is_hono(index: &Index) -> bool {
    js_regex::js_regex!(r#"\bfrom\s+['"]hono(?:\/[^'"]*)?['"]|require\(\s*['"]hono['"]"#).test(index.text)
}

/// The last call of the chain that a call stands in, and the name that is given to what it returns.
///
// port: src/extractors/plugins/javascript/routes/express.ts#chainTop@58fd044f40c7
fn chain_top<'t>(call: Node<'t>) -> (Node<'t>, Option<Node<'t>>) {
    let (k, f) = (kinds(), fields());
    let mut top = call;
    while let Some(member) = top.parent().filter(|member| member.is(k.member_expression) && member.child(f.object) == Some(top)) {
        match member.parent() {
            Some(outer) if outer.is(k.call_expression) && outer.child(f.function) == Some(member) => top = outer,
            _ => break,
        }
    }
    let holder = top.parent().filter(|holder| holder.is(k.variable_declarator) && holder.child(f.value) == Some(top));
    (top, holder.and_then(|holder| holder.child(f.name)))
}

/// What a call in a chain of Hono is on, and the prefixes before it that no variable holds.
pub(super) struct HonoChain<'t> {
    pub receiver: Option<Text<'t>>,
    pub prefix: String,
}

// port: src/extractors/plugins/javascript/routes/express.ts#honoChain@44e8534c08ab
pub(super) fn hono_chain<'t>(call: Node<'t>) -> Option<HonoChain<'t>> {
    let (k, f) = (kinds(), fields());
    let mut bases = Vec::new();
    let mut object = call.child(f.function).and_then(|member| member.child(f.object));
    while let Some(inner) = object.filter(|object| object.is(k.call_expression)) {
        let member = inner.child_of(f.function, k.member_expression)?;
        if member.text_of(f.property) == Some("basePath") {
            bases.extend(first_text(inner));
        }
        object = member.child(f.object);
    }
    let head = object?;
    if let (_, Some(name)) = chain_top(call) {
        if name.is(k.identifier) {
            return Some(HonoChain { receiver: Some(small(name.text())), prefix: String::new() });
        }
    }
    let prefix = bases.iter().rev().fold(String::new(), |prefix, base| join_prefix(&prefix, base));
    Some(HonoChain { receiver: Some(head).filter(|head| head.is(k.identifier)).map(|head| small(head.text())), prefix })
}

/// The first argument of a call, where it is a text.
pub(super) fn first_text<'t>(call: Node<'t>) -> Option<&'t str> {
    let first = first_given(call)?;
    first.is(kinds().string).then(|| strip_quotes(first.text()))
}

/// What `Router().use(clubs).use("/x", players)` is.
pub(super) enum RouterChain<'t> {
    /// No such chain, or that of another file.
    None,
    /// The router of the module.
    OfModule,
    /// It has a name.
    Of(Text<'t>),
}

// port: src/extractors/plugins/javascript/routes/express.ts#routerChainReceiver@785c53b6bf40
pub(super) fn router_chain<'t>(call: Node<'t>) -> RouterChain<'t> {
    let (k, f) = (kinds(), fields());
    let mut object = call.child(f.function).and_then(|member| member.child(f.object));
    loop {
        let Some(inner) = object.filter(|object| object.is(k.call_expression)) else { return RouterChain::None };
        let Some(callee) = inner.child(f.function) else { return RouterChain::None };
        if callee.is(k.identifier) && callee.text() == "Router" {
            break;
        }
        if !callee.is(k.member_expression) {
            return RouterChain::None;
        }
        object = callee.child(f.object);
        if callee.text_of(f.property) == Some("Router") && object.is_some_and(|object| object.is(k.identifier)) {
            break;
        }
    }
    let (top, name) = chain_top(call);
    if let Some(name) = name.filter(|name| name.is(k.identifier)) {
        return RouterChain::Of(small(name.text()));
    }
    let is_module = |holder: Node| holder.is(k.export_statement) || (holder.is(k.assignment_expression) && holder.text_of(f.left) == Some("module.exports"));
    if top.parent().is_some_and(is_module) {
        RouterChain::OfModule
    } else {
        RouterChain::None
    }
}
