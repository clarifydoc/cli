//! The calls of a body and of the module itself.

use std::fmt::Write;

use file_syntax::is_noise;
use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;

use crate::block_scope::{block_function_at, bound_at_site, callback_parameter_at, NameSet};
use crate::call_hooks::{
    argument_count, argument_origins, call_name, destructured_from_call, dispatch_key_of, extra_calls, handed_arguments, index_origin_of, is_imported_member,
    is_module_callback, is_receiver_rebound, is_stated_member, loaded_call_name, own_export_of, own_function, passed_arguments, receiver_of, written_name,
    Extra, Passed,
};
use crate::call_verb::verb_callee;
use crate::di::InjectedType;
use crate::index::{Index, Skip};
use crate::name_binding::{declared_at, name_binding_fields, NameBinding};
use crate::nearer_binding::{nearer_receiver, NearerReceiver};
use crate::records::{ArgumentOrigin, Call, Calls, ExportedName, Origin, ReceiverFrom, Text};
use crate::shared::bound_names::{collect_bound_names, is_binding_site, is_nested_scope, runs_for_the_outer, Enclosing};
use crate::shared::node_helpers::code_text;
use crate::syntax::{fields, kinds, Steps};

/// The name of a function that stands in a call: `<watch:cb@12>`.
///
// port: src/extractors/shared/call-graph.ts#isHandedOnName@af70cc19caa8
// port: src/extractors/shared/call-graph.ts#HANDED_ON_NAME@611c0e17a6cc
pub fn is_handed_on_name(name: &str) -> bool {
    js_regex!(r"^<.+@\d+(?:#\d+)?>$").test(name)
}

/// The node that says what a call calls.
#[derive(Clone, Copy)]
pub enum Callee<'t> {
    /// The one that the grammar has for it.
    Own,
    Given(Node<'t>),
}

/// The name that a callee of an unusual form has, by the one who asks.
type NameOf<'n, 't> = &'n dyn Fn(Node<'t>) -> Option<Text<'t>>;

/// The name of what a call or a `new` calls: a name, or a chain of members.
pub fn generic_name<'t>(index: &Index<'t>, call: Node<'t>, callee: Callee<'t>, other: Option<NameOf<'_, 't>>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let own = || [f.function, f.constructor, f.name].into_iter().find_map(|field| call.child(field)).or_else(|| call.child_at(0));
    let callee = match callee {
        Callee::Own => own()?,
        Callee::Given(callee) => callee,
    };
    if callee.is(k.identifier) {
        return Some(callee.text().into());
    }
    if callee.is(k.member_expression) {
        return Some(code_text(index, callee));
    }
    if let Some(name) = other.and_then(|other| other(callee)) {
        return Some(name);
    }
    let class = call.child(f.type_name).or_else(|| call.child(f.constructor)).filter(|_| call.is(k.new_expression))?;
    Some(format!("new {}", code_text(index, class)).into())
}

/// The name of what a call calls, with the breaks of its lines.
///
// port: src/extractors/shared/call-graph.ts#genericResolveCallName@458242738ea8
pub fn generic_resolve_call_name<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    written_name(index, node)
}

/// A chain that goes over several lines, as if it stood on one.
///
// port: src/extractors/shared/call-graph.ts#compactCallName@3fbfeae26980
// port: src/extractors/shared/call-graph.ts#BROKEN_CHAIN@88ea0efb3b15
pub fn without_breaks(name: Text<'_>) -> Text<'_> {
    if !name.contains('\n') {
        return name;
    }
    js_regex!(r"[ \t]*(?:\\[ \t]*)?\r?\n\s*(?=\?\.|\.|::|->)|(?<=\.|::|->)[ \t]*(?:\\[ \t]*)?\r?\n\s*", "g").replace(&*name, "").into()
}

/// The name of a call with its brackets: `loadClub()`.
///
// port: src/extractors/shared/call-graph.ts#callChainText@fb2b1f8192b0
pub fn call_chain_text<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    let call = node.filter(|node| is_call(*node))?;
    call_name(index, call).filter(|name| !name.is_empty()).map(|name| format!("{name}()").into())
}

fn is_call(node: Node) -> bool {
    node.is_one_of(&[kinds().call_expression, kinds().new_expression])
}

/// The calls of a function that is read as the handler of a route.
///
// port: src/extractors/routes/base.ts#collectCallNames@5210a7ccdce2
pub fn collect_call_names<'t>(index: &Index<'t>, function: Node<'t>) -> Vec<Call<'t>> {
    calls_in(index, function, None).list
}

/// The calls of a body, each once.
///
// port: src/extractors/shared/call-graph.ts#extractCalls@228fc188e850
pub fn extract_calls<'t>(index: &Index<'t>, body: Option<Node<'t>>, skip: Skip<'_, 't>) -> Calls<'t> {
    body.map(|body| calls_in(index, body, skip)).unwrap_or_default()
}

/// A name that a body calls or hands on. Whether that is a call is known when all names are read that the body binds.
struct Found<'t> {
    name: Text<'t>,
    node: Node<'t>,
    is_reference: bool,
    is_own_member: bool,
    passed: Option<&'static str>,
    returned_as: Option<Text<'t>>,
    library_option: Option<Text<'t>>,
    receiver: Option<InjectedType<'t>>,
    key: Option<Text<'t>>,
    arguments: Option<Vec<Text<'t>>>,
    argument_count: Option<u32>,
    argument_origins: Vec<ArgumentOrigin<'t>>,
    index_origin: Option<Origin<'t>>,
    /// The file says what the member is, or a map that it loads.
    is_stated: bool,
    is_map_member: bool,
    declared_at: Option<NameBinding>,
    /// What is asked of a call alone.
    site: Site<'t>,
}

/// What the scopes around a call make of its name.
#[derive(Default)]
struct Site<'t> {
    is_bound: bool,
    is_callback_parameter: bool,
    is_rebound: bool,
    /// The block whose function the name means.
    block: Option<Text<'t>>,
    nearer: Option<NearerReceiver<'t>>,
    own_export: Option<ExportedName<'t>>,
    verb: Option<&'static str>,
}

impl<'t> Site<'t> {
    fn of(index: &Index<'t>, call: Node<'t>, name: &str, has_type: bool) -> Self {
        let has_dot = name.contains('.');
        Site {
            is_bound: bound_at_site(index, call, name),
            is_callback_parameter: callback_parameter_at(index, call, name),
            is_rebound: has_dot && is_receiver_rebound(index, call, name),
            block: if has_dot { None } else { block_function_at(index, call, name).filter(|block| !block.is_empty()) },
            nearer: if has_dot && !has_type { nearer_receiver(index, call, name) } else { None },
            own_export: own_export_of(index, call, name),
            verb: verb_callee(call).map(|through| through.verb),
        }
    }
}

impl<'t> Found<'t> {
    fn new(index: &Index<'t>, name: Text<'t>, node: Node<'t>, is_reference: bool, receiver: Option<InjectedType<'t>>) -> Self {
        let has_type = receiver.as_ref().is_some_and(|receiver| !receiver.of.is_empty());
        Found {
            node,
            is_reference,
            is_own_member: false,
            passed: None,
            returned_as: None,
            library_option: None,
            key: None,
            arguments: None,
            argument_count: None,
            argument_origins: Vec::new(),
            index_origin: None,
            is_stated: false,
            is_map_member: false,
            declared_at: declared_at(index, node, &name),
            site: if is_reference { Site::default() } else { Site::of(index, node, &name, has_type) },
            receiver,
            name,
        }
    }

    fn call(index: &Index<'t>, name: Text<'t>, call: Node<'t>) -> Self {
        let is_stated = is_stated_member(index, call, &name);
        let is_map_member = !is_stated && is_noise(&name) && is_imported_member(index, &name);
        Found {
            key: dispatch_key_of(index, call),
            arguments: handed_arguments(index, call),
            argument_count: argument_count(call),
            argument_origins: argument_origins(index, call),
            index_origin: index_origin_of(index, call, &name),
            is_stated: is_stated || is_map_member,
            is_map_member,
            ..Found::new(index, name, call, false, receiver_of(index, call))
        }
    }

    fn passed(index: &Index<'t>, name: Text<'t>, node: Node<'t>, how: &'static str) -> Self {
        Found { passed: Some(how), ..Found::new(index, name, node, true, None) }
    }

    fn argument(index: &Index<'t>, argument: Passed<'t>) -> Self {
        Found { is_own_member: argument.is_own_member, ..Found::passed(index, argument.name.into(), argument.node, "argument") }
    }

    fn extra(index: &Index<'t>, extra: Extra<'t>) -> Self {
        let found = match extra.passed {
            Some(how) => Found::passed(index, extra.name, extra.node, how),
            None => Found::new(index, extra.name, extra.node, false, None),
        };
        Found { returned_as: extra.returned_as, library_option: extra.library_option, ..found }
    }

    fn head(&self) -> &str {
        self.name.split('.').next().unwrap_or_default()
    }

    /// What two calls of a body have in common that are written as one.
    fn claim(&self, index: &Index<'t>) -> String {
        let site = &self.site;
        let mut claim = self.name.to_string();
        let mut add = |parts: &[&str]| parts.iter().for_each(|part| claim.push_str(part));
        let of = self.receiver.as_ref().map_or("", |receiver| &receiver.of);
        let is_at_its_place = !self.argument_origins.is_empty() || self.index_origin.is_some();
        if let Some(passed) = self.passed {
            add(&["\0passed"]);
            if passed == "property" {
                add(&["\0", self.returned_as.as_deref().unwrap_or_default()]);
            }
        } else if let Some(key) = &self.key {
            add(&["\0", key]);
        } else if self.arguments.is_none() && is_at_its_place {
            add(&["\0@", &place(index, self.node)]);
        } else {
            if let Some(arguments) = &self.arguments {
                add(&["\0(", &arguments.join(","), ")"]);
            }
            if !of.is_empty() {
                add(&["\0<", of, ">"]);
            }
        }
        if site.is_callback_parameter {
            add(&["\0callback"]);
        } else if site.is_bound {
            add(&["\0bound"]);
        } else if site.is_rebound {
            add(&["\0rebound"]);
        }
        if let Some(block) = &site.block {
            add(&["\0block:", block]);
        }
        if !site.is_bound && !site.is_callback_parameter {
            add(&[&declared_key(self.declared_at)]);
        }
        if site.verb.is_some() && self.name.contains('.') {
            add(&["\0verb"]);
        }
        if let Some(nearer) = &site.nearer {
            add(&["\0nearer:", &format!("{nearer:?}")]);
        }
        claim
    }

    fn site_key(&self, index: &Index<'t>) -> String {
        let of = if self.passed == Some("property") { format!("\0{}", self.returned_as.as_deref().unwrap_or_default()) } else { String::new() };
        format!("{}\0@{}{of}", self.name, place(index, self.node))
    }
}

fn place(index: &Index, node: Node) -> String {
    format!("{}:{}", index.line(node), index.column(node))
}

// port: src/extractors/shared/call-graph.ts#declaredKey@0551606c4454
fn declared_key(at: Option<NameBinding>) -> String {
    match at {
        Some(NameBinding::Outside) => "\0outside".to_string(),
        Some(NameBinding::At(at)) => format!("\0at:{}:{}", at.line, at.column),
        None => String::new(),
    }
}

/// The names that a body calls and hands on, in the order of the text, and what it binds.
struct Reading<'t> {
    found: Vec<Found<'t>>,
    bound: NameSet<'t>,
    /// What it takes out of the result of a call: the module of the function that is called says what that is.
    from_factory: LookupSet<&'t str>,
}

fn read_body<'t>(index: &Index<'t>, body: Node<'t>, skip: Skip<'_, 't>) -> Reading<'t> {
    let mut reading = Reading { found: Vec::new(), bound: LookupSet::new(), from_factory: LookupSet::new() };
    let mut extras = Vec::new();
    let mut walk = body.and_below();
    while let Some(node) = walk.next() {
        if !node.is_named() {
            continue;
        }
        if node.index() != body.index() {
            if skip.is_some_and(|skip| skip(node)) || is_nested_scope(node) && !runs_for_the_outer(node) {
                walk.pass(node);
                continue;
            }
            if let Some(name) = own_function(index, node).filter(|_| is_nested_scope(node)) {
                reading.found.push(Found::passed(index, name, node, "argument"));
                walk.pass(node);
                continue;
            }
        }
        collect_bound_names(node, &mut reading.bound, None);
        if is_call(node) {
            if let Some(name) = call_name(index, node).filter(|name| !name.is_empty()) {
                reading.found.push(Found::call(index, name, node));
            }
            reading.found.extend(passed_arguments(node).into_iter().map(|argument| Found::argument(index, argument)));
        }
        extra_calls(index, node, &mut extras);
        reading.found.extend(extras.drain(..).filter(|extra| !extra.name.is_empty()).map(|extra| Found::extra(index, extra)));
        destructured_from_call(node, &mut reading.from_factory);
    }
    reading
}

fn calls_in<'t>(index: &Index<'t>, body: Node<'t>, skip: Skip<'_, 't>) -> Calls<'t> {
    let Reading { found, mut bound, from_factory } = read_body(index, body, skip);
    if let Some(function) = body.parent().filter(|_| !is_binding_site(body)) {
        collect_bound_names(function, &mut bound, None);
    }
    let enclosing = Enclosing::around(index, body, &mut bound);
    let mut calls: Vec<(Call, bool)> = Vec::new();
    let mut seen: LookupSet<String> = LookupSet::new();
    for found in found {
        // A name that the body binds is a value, and no function of the project that is called so.
        let is_value = found.is_reference && !found.is_own_member && bound.contains(found.head());
        if is_value && !(found.passed.is_some() && from_factory.contains(found.head())) {
            continue;
        }
        let (claim, site) = (found.claim(index), found.site_key(index));
        if seen.contains(&claim) || !seen.insert(site) {
            continue;
        }
        let (is_reference, is_stated, has_key) = (found.is_reference, found.is_stated, found.key.is_some());
        let has_receiver = found.receiver.as_ref().is_some_and(|receiver| !receiver.of.is_empty() || receiver.qualifier.is_some());
        let call = found.into_call(index, &enclosing);
        if !has_key && !has_receiver && call.receiver_type.is_none() && !is_stated && is_noise(&call.name) {
            seen.insert(call.name.to_string());
            if !is_reference {
                calls.push((call, true));
            }
        } else {
            seen.insert(claim);
            calls.push((call, false));
        }
    }
    without_repeats(calls)
}

impl<'t> Found<'t> {
    fn into_call(self, index: &Index<'t>, enclosing: &Enclosing) -> Call<'t> {
        let site = self.site;
        let is_bound = !self.is_reference && (site.is_bound || enclosing.binds(&self.name));
        let mut call = Call {
            line: index.line(self.node),
            column: Some(index.column(self.node)),
            passed: self.passed,
            returned_as: self.returned_as.filter(|key| !key.is_empty()),
            library_option: self.library_option.filter(|option| !option.is_empty()),
            map_member: self.is_map_member,
            receiver_rebound: site.is_rebound,
            own_export: site.own_export,
            through_verb: site.verb,
            bound_locally: is_bound || site.is_callback_parameter,
            callback_param: site.is_callback_parameter,
            args: self.arguments,
            argument_count: self.argument_count,
            argument_origins: self.argument_origins,
            index_origin: self.index_origin,
            name: self.name,
            ..Call::default()
        };
        if let Some(nearer) = site.nearer {
            state_nearer_receiver(&mut call, nearer);
        }
        name_binding_fields(&mut call, self.declared_at);
        if self.key.is_some() {
            call.key = self.key;
        } else if let Some(receiver) = self.receiver {
            if !receiver.of.is_empty() {
                call.receiver_type = Some(receiver.of);
            }
            call.receiver_qualifier = receiver.qualifier.filter(|qualifier| !qualifier.is_empty());
        }
        call
    }
}

/// What a nearer binding of the receiver's name says: its type, where the receiver is that name, else what it comes from.
///
// port: src/extractors/shared/call-graph.ts#stateNearerReceiver@6c4ee475c579
fn state_nearer_receiver<'t>(call: &mut Call<'t>, nearer: NearerReceiver<'t>) {
    call.receiver_untyped = true;
    let NearerReceiver { from, of, element, awaited, member } = nearer;
    let of = of.filter(|of| !of.is_empty());
    let is_plain = of.as_ref().is_some_and(|of| !of.contains('.')) && !element && !awaited && call.name.split('.').count() == 2;
    if is_plain {
        call.receiver_type = of;
        call.order.push(("receiverType", "receiverUntyped"));
    } else if of.is_some() || from.as_ref().is_some_and(|from| !from.is_empty()) {
        call.receiver_from = Some(ReceiverFrom { from: from.unwrap_or_default(), of, element, awaited, member });
    }
}

/// The calls without the names that are handed on where the body calls them too. What an object holds stays: a call through the
/// object reaches it.
fn without_repeats(calls: Vec<(Call<'_>, bool)>) -> Calls<'_> {
    let invoked: LookupSet<String> = calls.iter().filter(|(call, is_held)| !is_held && call.passed.is_none()).map(|(call, _)| call.name.to_string()).collect();
    let mut kept = Calls::default();
    for (call, is_held) in calls {
        if is_held {
            kept.hold(call);
        } else if call.passed.is_none_or(|passed| passed == "property") || !invoked.contains(&*call.name) {
            kept.push(call);
        }
    }
    kept
}

/// The calls that stand in no function: those of the module, and of what it runs in place.
///
// port: src/extractors/shared/call-graph.ts#extractTopLevelCalls@1accba4dc435
pub fn extract_top_level_calls<'t>(index: &Index<'t>) -> Calls<'t> {
    let (k, f) = (kinds(), fields());
    let mut module = Module { calls: Calls::default(), seen: LookupSet::new() };
    let mut functions: LookupSet<&str> = LookupSet::new();
    let mut passed: Vec<Passed> = Vec::new();
    let mut extras = Vec::new();
    // Up to here all stands in a function that the module runs.
    let mut run_end = 0;
    let mut walk = index.tree.root().and_below();
    while let Some(node) = walk.next() {
        if !node.is_named() {
            continue;
        }
        let is_nested = is_nested_scope(node);
        if is_nested {
            if let Some(name) = own_function(index, node) {
                module.hand_on(index, name, node);
                walk.pass(node);
                continue;
            }
        }
        let is_run = node.index() < run_end && runs_for_the_outer(node);
        if is_nested && !is_run && is_module_callback(node) {
            run_end = run_end.max(node.end_index());
        } else if is_nested && !is_run
            || node.is(k.method_definition)
            || node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration])
        {
            if node.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
                node.text_of(f.name).map(|name| functions.insert(name));
            }
            walk.pass(node);
            continue;
        }
        if node.is(k.variable_declarator) && node.child(f.value).is_some_and(is_nested_scope) {
            node.child_of(f.name, k.identifier).map(|name| functions.insert(name.text()));
        }
        if is_call(node) {
            module.take(index, node);
            passed.extend(passed_arguments(node));
        }
        extra_calls(index, node, &mut extras);
        extras.drain(..).filter(|extra| extra.passed == Some("property") && !extra.name.is_empty()).for_each(|extra| module.hold_member(index, extra));
    }
    for argument in passed {
        let head = argument.name.split('.').next().unwrap_or_default();
        if argument.is_own_member || functions.contains(head) && !callback_parameter_at(index, argument.node, head) {
            module.pass(index, argument);
        }
    }
    module.calls
}

/// The use of a name as a call, at the place of a node.
pub fn call_at<'t>(index: &Index<'t>, name: Text<'t>, node: Node<'t>) -> Call<'t> {
    Call { name, line: index.line(node), column: Some(index.column(node)), ..Call::default() }
}

struct Module<'t> {
    calls: Calls<'t>,
    seen: LookupSet<String>,
}

impl<'t> Module<'t> {
    fn hand_on(&mut self, index: &Index<'t>, name: Text<'t>, node: Node<'t>) {
        if self.seen.insert(format!("{name}\0passed")) {
            self.calls.push(Call { passed: Some("argument"), ..call_at(index, name, node) });
        }
    }

    fn hold_member(&mut self, index: &Index<'t>, member: Extra<'t>) {
        let holder = member.returned_as.filter(|holder| !holder.is_empty());
        if self.seen.insert(format!("{}\0passed\0{}", member.name, holder.as_deref().unwrap_or_default())) {
            let option = member.library_option.filter(|option| !option.is_empty());
            let row = call_at(index, member.name, member.node);
            self.calls.push(Call { passed: member.passed, returned_as: holder, library_option: option, ..row });
        }
    }

    fn pass(&mut self, index: &Index<'t>, argument: Passed<'t>) {
        let binding = declared_at(index, argument.node, argument.name);
        if self.seen.insert(format!("{}\0passed{}", argument.name, declared_key(binding))) {
            let mut call = Call { passed: Some("argument"), ..call_at(index, argument.name.into(), argument.node) };
            name_binding_fields(&mut call, binding);
            self.calls.push(call);
        }
    }

    fn take(&mut self, index: &Index<'t>, node: Node<'t>) {
        let name = call_name(index, node).or_else(|| loaded_call_name(index, node)).filter(|name| !name.is_empty());
        let Some(name) = name else { return };
        if let Some(key) = dispatch_key_of(index, node).filter(|key| !key.is_empty()) {
            if self.seen.insert(format!("{name}\0{key}")) {
                self.calls.push(Call { key: Some(key), ..call_at(index, name, node) });
            }
            return;
        }
        let args = handed_arguments(index, node);
        let is_callback = callback_parameter_at(index, node, &name);
        let binding = declared_at(index, node, &name);
        let mut claim = name.to_string();
        if let Some(args) = &args {
            let _ = write!(claim, "\0({})", args.join(","));
        }
        claim.push_str(if is_callback { "\0callback" } else { "" });
        claim.push_str(&declared_key(binding));
        if !self.seen.insert(claim) {
            return;
        }
        let (of, qualifier) = receiver_of(index, node).map_or((None, None), |receiver| (Some(receiver.of), receiver.qualifier));
        let mut call = Call {
            bound_locally: is_callback,
            callback_param: is_callback,
            own_export: own_export_of(index, node, &name),
            args,
            argument_origins: argument_origins(index, node),
            receiver_type: of.filter(|of| !of.is_empty()),
            receiver_qualifier: qualifier.filter(|qualifier| !qualifier.is_empty()),
            order: vec![("ownExport", "boundOutside"), ("mapMember", "receiverQualifier")],
            ..call_at(index, name, node)
        };
        name_binding_fields(&mut call, binding);
        let has_receiver = call.receiver_type.is_some() || call.receiver_qualifier.is_some();
        if has_receiver || !is_noise(&call.name) || is_stated_member(index, node, &call.name) {
            self.calls.push(call);
        } else if is_imported_member(index, &call.name) {
            self.calls.push(Call { map_member: true, ..call });
        } else if call.name.contains('.') {
            self.calls.hold(call);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    /// The calls of the first function of a text, each with what is said of it.
    fn calls(text: &str) -> String {
        with_tree(text, |index| {
            let function = first(index, kinds().function_declaration);
            let said = |call: &Call| {
                let marks = [(call.bound_locally, " bound"), (call.callback_param, " callback"), (call.receiver_rebound, " rebound")];
                let marks: String = marks.into_iter().filter(|(is_so, _)| *is_so).map(|(_, mark)| mark).collect();
                let passed = call.passed.map(|passed| format!(" {passed}")).unwrap_or_default();
                format!("{}{passed}{marks}", call.name)
            };
            extract_calls(index, function.child(fields().body), None).iter().map(said).collect::<Vec<_>>().join(", ")
        })
    }

    #[test]
    fn the_name_of_a_function_in_a_call_is_known() {
        for (name, expected) in [("<watch:cb@12>", true), ("<kick:arg0@7#2>", true), ("<watch:cb>", false), ("kick@12", false)] {
            assert_eq!(is_handed_on_name(name), expected, "{name}");
        }
    }

    #[test]
    fn a_chain_over_several_lines_stands_on_one() {
        for (written, expected) in [
            ("club\n    .kick", "club.kick"),
            ("club.\r\n  kick", "club.kick"),
            ("club \n\n  ?.kick", "club?.kick"),
            ("clubs[\n  0].kick", "clubs[\n  0].kick"),
            ("club .kick", "club .kick"),
        ] {
            assert_eq!(without_breaks(written.into()), expected);
        }
    }

    #[test]
    fn a_call_in_a_chain_has_brackets() {
        with_tree("loadClub().then(kick); league\n  .clubs();", |index| {
            assert_eq!(call_chain_text(index, Some(at(index, "loadClub()"))).as_deref(), Some("loadClub()"));
            assert_eq!(call_chain_text(index, Some(at(index, "league\n  .clubs()"))).as_deref(), Some("league.clubs()"));
            assert_eq!(call_chain_text(index, Some(at(index, "kick"))), None);
        });
    }

    #[test]
    fn a_body_has_each_of_its_calls_once() {
        assert_eq!(calls("function play() { kick(); kick(); pass(kick); new Club(); }"), "kick, pass, Club");
        assert_eq!(calls("function play() { run(save); const later = () => shoot(); }"), "run, save argument");
        assert_eq!(calls("function play(ball) { run(ball); each(clubs, (side) => { side(); }); }"), "run, each, clubs argument, side bound callback");
        assert_eq!(calls("function play() { const { save } = useClub(); run(save); }"), "useClub, run, save argument");
    }

    #[test]
    fn a_call_whose_name_says_nothing_is_held() {
        with_tree("function play() { balls.push(1); kick(); }", |index| {
            let calls = extract_calls(index, first(index, kinds().function_declaration).child(fields().body), None);
            assert_eq!(calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["kick"]);
            assert_eq!(calls.held().map(|call| &*call.name).collect::<Vec<_>>(), ["balls.push"]);
        });
    }

    #[test]
    fn the_module_has_the_calls_that_stand_in_no_function() {
        let text = "start(kick); function kick() { shoot(); } class Club { sign() { pay(); } } ready(() => { open(); });";
        with_tree(text, |index| {
            let calls = extract_top_level_calls(index);
            assert_eq!(calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["start", "ready", "open", "kick"]);
        });
    }
}
