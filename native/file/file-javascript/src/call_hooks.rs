//! What a call of JavaScript is: the name of what it calls, what it hands on, and what it is called on.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::arg_origins::arg_origins_of;
use crate::block_scope::{module_binding_at, own_export_at, own_member_object_at, rebound_below_module_at};
use crate::call_verb::{argument_nodes, received_arguments, verb_callee, VerbCallee};
use crate::contract_handlers::contract_function;
use crate::di::{receiver_type_of_call, InjectedType};
use crate::dispatch_maps::{
    default_export_map, dispatch_map_callee, dispatch_map_entries, dispatch_map_member, imported_map_member, record_callee, record_index_origin,
};
use crate::held_functions::held_function;
use crate::imports_exports::required_source;
use crate::index::{Index, Names};
use crate::library_callbacks::{
    derived_locals_in, derived_member_keys, library_binding_callee, library_bound_name, library_destructured_members, library_object_at,
    library_object_members, library_subscription_callee, LibraryObject,
};
use crate::loaded_members::loaded_member_call;
use crate::member_values::{array_map_entries, member_assignment, names_function};
use crate::node_utils::is_name;
use crate::records::{ArgumentOrigin, ExportedName, Origin, Text};
use crate::server_listens::without_quotes;
use crate::shared::call_graph::{generic_name, without_breaks, Callee};
use crate::shared::node_helpers::{enclosing_function_node, param_names, unquoted};
use crate::signal_receivers::signal_receiver_type_of_call;
use crate::syntax::{fields, kinds, kinds_where, Steps};
use crate::test_cases::registers_test;
use crate::vue_macros::is_hook_name;
use crate::vuex::{dispatch_key_of_args, is_store_commit, MUTATION_KEY_PREFIX};
use crate::wrapped_functions::{bound_handler, bound_through_wrapper};

mod jsx {
    file_tree::kinds! {
        crate::family();
        kinds: jsx_attribute, jsx_opening_element, jsx_self_closing_element;
        fields: ;
    }
}

/// A name that stands for a value, plain or with the names that lead to it.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#JSX_PASSED_NAME@9aa6788d6460
fn is_passed_name(text: &str) -> bool {
    js_regex!(r"^(?!undefined$|null$|true$|false$)[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(text)
}

/// A name that a node hands on without calling it, or calls in its own way.
#[derive(Clone)]
pub struct Extra<'t> {
    pub name: Text<'t>,
    pub node: Node<'t>,
    /// `attribute`, `return` or `property`, and nothing where it is a call.
    pub passed: Option<&'static str>,
    pub returned_as: Option<Text<'t>>,
    pub library_option: Option<Text<'t>>,
}

impl<'t> Extra<'t> {
    fn call(name: impl Into<Text<'t>>, node: Node<'t>) -> Self {
        Extra { name: name.into(), node, passed: None, returned_as: None, library_option: None }
    }

    fn passed(name: impl Into<Text<'t>>, node: Node<'t>, how: &'static str) -> Self {
        Extra { passed: Some(how), ..Extra::call(name, node) }
    }

    /// What a member of an object holds.
    fn held(name: impl Into<Text<'t>>, node: Node<'t>, holder: impl Into<Text<'t>>) -> Self {
        Extra { returned_as: Some(holder.into()), ..Extra::passed(name, node, "property") }
    }
}

/// What a node hands on or calls beside its calls. A name can be empty: that is none.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.collectExtraCalls@2b7e287dbe3a
pub fn extra_calls<'t>(index: &Index<'t>, node: Node<'t>, found: &mut Vec<Extra<'t>>) {
    let (k, f, j) = (kinds(), fields(), jsx::kinds());
    if node.is_one_of(&[j.jsx_opening_element, j.jsx_self_closing_element]) {
        let name = node.child(f.name).or_else(|| node.child_at(1));
        if let Some(name) = name.filter(|name| name.text().starts_with(|sign: char| sign.is_ascii_uppercase())) {
            found.push(Extra::call(name.text(), name));
        }
    } else if node.is(j.jsx_attribute) {
        let expression = node.named_children().find(|child| child.is(k.jsx_expression));
        let Some(value) = expression.and_then(|expression| expression.named_child(0)) else { return };
        if let Some(method) = library_method_at(index, value) {
            found.push(Extra::call(method, value));
        } else if value.is_one_of(&[k.identifier, k.member_expression]) && is_passed_name(value.text()) {
            found.push(Extra::passed(value.text(), value, "attribute"));
        }
    } else if node.is(k.return_statement) {
        let returned = returned_names(node.named_child(0)).into_iter();
        found.extend(returned.map(|(value, key)| Extra { returned_as: Some(key), ..Extra::passed(value.text(), value, "return") }));
    } else if node.is(k.variable_declarator) {
        declared_members(index, node, found);
    } else if node.is(k.export_statement) {
        let Some(map) = default_export_map(index, node) else { return };
        found.extend(map.entries.iter().map(|entry| Extra::held(entry.value.text(), entry.value, format!("default.{}", entry.key))));
        let program = node.parent();
        let inline = map.inline.iter().filter(|entry| !program.is_some_and(|program| declares_at_top_level(program, entry.key)));
        found.extend(inline.map(|entry| Extra::held(entry.key, entry.value, format!("default.{}", entry.key))));
    } else if node.is(k.assignment_expression) {
        found.extend(member_assignment(index, node).into_iter().map(|value| Extra::held(value.name, value.node, value.holder)));
    }
}

/// The functions that the members of a declared object hold, each under the names that lead to it.
fn declared_members<'t>(index: &Index<'t>, declarator: Node<'t>, found: &mut Vec<Extra<'t>>) {
    if let Some(map) = dispatch_map_entries(index, declarator) {
        found.extend(map.entries.iter().map(|entry| Extra::held(entry.value.text(), entry.value, format!("{}.{}", map.holder, entry.key))));
    }
    if let Some(list) = array_map_entries(index, declarator) {
        let entries = list.entries.into_iter();
        found.extend(entries.map(|entry| Extra::held(entry.name, entry.node, format!("{}[].{}", list.holder, entry.key))));
    }
    let held = |node: Node<'t>| held_function(index, node);
    let names = |site: Node<'t>, name: &str| names_function(index, site, name);
    let object = library_object_members(index, declarator, &held, &names);
    let methods = |of: &LibraryObject<'t>, found: &mut Vec<Extra<'t>>| {
        let holder = |method: &str| format!("{}.{method}", of.holder);
        found.extend(of.members.iter().map(|member| library_member(member, holder(&member.method))));
    };
    if let Some(object) = &object {
        methods(object, found);
    }
    for object in library_destructured_members(index, declarator, &held, &names) {
        methods(&object, found);
    }
    let Some(object) = object.filter(|object| object.members.iter().any(|member| member.method.contains('.'))) else { return };
    let Some(scope) = declarator.around().nth(1) else { return };
    for local in derived_locals_in(scope, &object.holder) {
        for member in &object.members {
            found.extend(derived_member_keys(&local, &member.method).into_iter().map(|key| library_member(member, key)));
        }
    }
}

fn library_member<'t>(member: &crate::library_callbacks::LibraryObjectMember<'t>, holder: impl Into<Text<'t>>) -> Extra<'t> {
    Extra { library_option: Some(member.option.clone()), ..Extra::held(member.name.clone(), member.node, holder) }
}

/// The names that a returned object or list hands back, each with the key by which one takes it.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#returnedNames@a03882861c95
fn returned_names(returned: Option<Node<'_>>) -> Vec<(Node<'_>, Text<'_>)> {
    let (k, f) = (kinds(), fields());
    let wrappers = [k.parenthesized_expression, k.as_expression, k.satisfies_expression];
    let Some(returned) = returned.and_then(|returned| returned.under(&wrappers)) else { return Vec::new() };
    let is_name = |node: &Node| node.is_one_of(&[k.identifier, k.member_expression]) && is_passed_name(node.text());
    if returned.is(k.object) {
        let members = returned.named_children().filter_map(|member| {
            if member.is(k.shorthand_property_identifier) {
                return Some((member, Text::Borrowed(member.text())));
            }
            let part = |field| Some(member).filter(|member| member.is(k.pair)).and_then(|member| member.child(field));
            let key = part(f.key).filter(|key| key.is_one_of(&[k.property_identifier, k.string]))?;
            let value = part(f.value).filter(is_name)?;
            Some((value, js_regex!(r#"^["']|["']$"#, "g").replace(key.text(), "").into()))
        });
        members.collect()
    } else if returned.is(k.array) {
        let elements = returned.named_children().enumerate().filter(|(_, element)| is_name(element));
        elements.map(|(at, element)| (element, format!("[{at}]").into())).collect()
    } else {
        Vec::new()
    }
}

/// The method of a library's object that an attribute is given, by the name under which its functions are held.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#libraryMethodAt@fba0ce53b01f
fn library_method_at<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if value.is(k.identifier) {
        return library_bound_name(index, value);
    }
    if !value.is(k.member_expression) || !index.library_factory() {
        return None;
    }
    let object = value.child_of(f.object, k.identifier)?;
    let method = value.text_of(f.property)?;
    let held = |node: Node<'t>| held_function(index, node);
    let names = |site: Node<'t>, name: &str| names_function(index, site, name);
    let members = library_object_at(index, value, object.text(), &held, &names)?;
    members.iter().any(|member| member.method == method).then(|| value.text().into())
}

/// The name of a function that is read as one of its own though it stands in another.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.heldFunction@4f8c55f5d79f
pub fn own_function<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    held_function(index, node).or_else(|| contract_function(index, node))
}

/// The member of a module that a call loads in place.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.loadedCallName@eb07310554f5
pub fn loaded_call_name<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    loaded_member_call(index, call).map(|member| member.name)
}

/// The name of what a call or a `new` calls, as it is written but for comments and breaks of its lines.
///
// port: src/extractors/shared/call-graph.ts#resolveCallName@6da73929ba1d
pub fn call_name<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    written_name(index, call).map(without_breaks)
}

// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.resolveCallName@037f1e117510
pub fn written_name<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if loaded_member_call(index, call).is_some() || required_source(index, call).is_some_and(|source| !source.is_empty()) {
        return None;
    }
    if let Some(through) = verb_callee(index, call) {
        return generic_name(index, call, Callee::Given(through.target), None);
    }
    let mut callee = call.child(f.function);
    // The grammar takes `await pick<Club>(id)` for a call of `await pick`.
    let is_awaited = callee.is_some_and(|callee| callee.is(k.await_expression));
    if is_awaited {
        callee = Some(callee?.named_children().last()?);
    }
    let of_library = callee.and_then(|callee| {
        if callee.is(k.identifier) {
            library_binding_callee(index, call)
        } else if callee.is(k.member_expression) {
            let of_record = if callee.text().contains('[') { record_callee(index, callee) } else { None };
            of_record.or_else(|| if callee.text().starts_with('$') { library_subscription_callee(index, call) } else { None })
        } else {
            None
        }
    });
    let given = callee.filter(|_| is_awaited).map_or(Callee::Own, Callee::Given);
    let of_object = |callee: Node<'t>| dispatch_map_callee(index, callee).or_else(|| mapped_action_callee(index, callee));
    of_library.or_else(|| generic_name(index, call, given, Some(&of_object)))
}

/// The two parts of a name at its first dot.
fn halves(name: &str) -> Option<(&str, &str)> {
    name.split_once('.')
}

/// Whether the file says itself what the member is that a call names: one of its own export, or one of an object that it holds.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.statedMember@99a43706db7a
pub fn is_stated_member<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> bool {
    let of_object = |(head, key): (&str, &str)| {
        dispatch_map_member(index, name, true) && (module_binding_at(index, call, head) || own_member_object_at(index, call, head, key))
    };
    own_export_of(index, call, name).is_some() || halves(name).is_some_and(of_object)
}

/// Whether the name before the first dot is bound again below the module, and not to an object that has the member.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.receiverReboundAt@500cd121080b
pub fn is_receiver_rebound<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> bool {
    let Some((head, key)) = halves(name) else { return false };
    let head = head.strip_suffix(['?', '!']).unwrap_or(head);
    is_name(head) && rebound_below_module_at(index, call, head) && !own_member_object_at(index, call, head, key)
}

// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.importedMapMember@3ec0aac724f1
pub fn is_imported_member(index: &Index, name: &str) -> bool {
    imported_map_member(index, name)
}

/// A function that a call is handed by its name.
#[derive(Clone, Copy)]
pub struct Passed<'t> {
    pub name: &'t str,
    pub node: Node<'t>,
    /// It is a method of the class itself.
    pub is_own_member: bool,
}

impl<'t> Passed<'t> {
    fn of(node: Node<'t>, is_own_member: bool) -> Self {
        Passed { name: node.text(), node, is_own_member }
    }
}

/// The names that a call is handed: first those of the list as they stand there, then the methods of the class and what is bound
/// before it is handed on.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.passedArguments@73cd8392d382
pub fn passed_arguments<'t>(call: Node<'t>) -> Vec<Passed<'t>> {
    let (k, f) = (kinds(), fields());
    let Some(arguments) = call.child(f.arguments).filter(|_| call.is(k.call_expression)) else { return Vec::new() };
    let starts_plain = |node: Node| node.text().starts_with(|sign: char| sign.is_ascii_alphabetic() || sign == '_');
    let is_own_method = |node: Node| node.is(k.member_expression) && js_regex!(r"^this\.[A-Za-z_$][\w$]*$").test(node.text());
    let mut found: Vec<Passed> = Vec::new();
    found.extend(arguments.named_children().filter(|node| node.is(k.identifier) && starts_plain(*node)).map(|node| Passed::of(node, false)));
    for argument in arguments.named_children() {
        if is_own_method(argument) {
            found.push(Passed::of(argument, true));
        } else if argument.is(k.identifier) && !starts_plain(argument) && is_passed_name(argument.text()) {
            found.push(Passed::of(argument, false));
        } else if argument.is(k.call_expression) {
            let bind = argument.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("bind"));
            match bind.and_then(|callee| callee.child(f.object)) {
                Some(bound) if is_own_method(bound) => found.push(Passed::of(bound, true)),
                Some(bound) if bound.is(k.identifier) => found.push(Passed::of(bound, false)),
                _ => {}
            }
        }
    }
    found
}

/// The names that a declaration takes out of what a call gives back.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.destructuredFromCall@c619b60db392
pub fn destructured_from_call<'t>(node: Node<'t>, names: &mut LookupSet<&'t str>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.variable_declarator) {
        return;
    }
    let Some(pattern) = node.child(f.name).filter(|pattern| pattern.is_one_of(&[k.object_pattern, k.array_pattern])) else { return };
    let value = node.child(f.value).and_then(|value| if value.is(k.await_expression) { value.named_child(0) } else { Some(value) });
    if !value.is_some_and(|value| value.is(k.call_expression)) {
        return;
    }
    let of_object = pattern.is(k.object_pattern);
    for part in pattern.named_children() {
        let leaf = if of_object { k.shorthand_property_identifier_pattern } else { k.identifier };
        let is_pair = of_object && part.is(k.pair_pattern);
        let name = if is_pair { part.child_of(f.value, k.identifier) } else { Some(part).filter(|part| part.is(leaf)) };
        if let Some(name) = name {
            names.insert(name.text());
        }
    }
}

/// A request by the client of a tRPC router, whose name reads like a query of a database.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.isApiCallShape@7a0d305346a0
// port: src/extractors/plugins/javascript/call-hooks.ts#TRPC_CLIENT_CALL_RE@78e7727e1bb3
pub fn is_trpc_call<'s>(name: &str, mut sources: impl Iterator<Item = &'s str>) -> bool {
    let of_trpc = |text: &str| js_regex!(r"trpc", "i").test(text);
    js_regex!(r"^(?!this\.)[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){2,}\.(?:query|mutate)$").test(name)
        && (of_trpc(name.split('.').next().unwrap_or_default()) || sources.any(of_trpc))
}

/// The type of what a call is made on, where the expression says it.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.receiverTypeOf@788f9790c12b
pub fn receiver_of<'t>(index: &Index<'t>, call: Node<'t>) -> Option<InjectedType<'t>> {
    receiver_type_of_call(index, call).or_else(|| signal_receiver_type_of_call(index, call))
}

/// Where the key comes from that chooses the object of a call, where its name has such a place.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.indexOriginOf@d51d2dd89629
pub fn index_origin_of<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> Option<Origin<'t>> {
    if name.contains("[]") {
        record_index_origin(index, call.child(fields().function).unwrap_or(call))
    } else {
        None
    }
}

/// Where the arguments of a call come from. What `call` hands on as `this` is none, and the list of `apply` is one value.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#javascriptCallHooks.argOriginsOf@cbeaab921648
pub fn argument_origins<'t>(index: &Index<'t>, call: Node<'t>) -> Vec<ArgumentOrigin<'t>> {
    let Some(through) = verb_callee(index, call) else { return arg_origins_of(index, call) };
    if through.verb == "apply" {
        return Vec::new();
    }
    let handed = arg_origins_of(index, call).into_iter().filter(|argument| argument.index > 0);
    let handed: Vec<_> = handed.map(|argument| ArgumentOrigin { index: argument.index - 1, ..argument }).collect();
    if handed.iter().any(|argument| argument.origin.kind != "literal") {
        handed
    } else {
        Vec::new()
    }
}

/// What the file exports by the name that a call has on the object of its exports.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#ownExportOf@dcd955ced77f
pub fn own_export_of<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> Option<ExportedName<'t>> {
    if !name.starts_with(['m', 'e']) {
        return None;
    }
    let parts = js_regex!(r"^(module|exports)(?:\.exports)?\.([A-Za-z_$][\w$]*)$").exec(name, 0)?;
    let (object, member) = (parts.get(1)?, parts.get(2)?);
    if (object == "module") != name.starts_with("module.exports.") {
        return None;
    }
    own_export_at(index, call, object, member)
}

/// How many arguments a call has, where that can be counted.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#typescriptCallHooks.argCountOf@9a6ef0fdcca1
pub fn argument_count<'t>(index: &Index<'t>, call: Node<'t>) -> Option<u32> {
    let (k, f) = (kinds(), fields());
    let Some(arguments) = call.child(f.arguments) else { return call.is(k.new_expression).then_some(0) };
    let through = verb_callee(index, call);
    if !arguments.is(k.arguments) || through.is_some_and(|through| through.verb == "apply") {
        return None;
    }
    let handed = argument_nodes(index, call);
    if handed.iter().any(|argument| argument.is(k.spread_element)) {
        return None;
    }
    let count = handed.len() as u32;
    Some(if through.is_some() { count.saturating_sub(1) } else { count })
}

/// The arguments of a call as they are written, where one of them says something: a member of what the function holds or a file
/// brings in, a parameter of the function, the event that a sender is handed. The others are empty, and only count.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#handedArgs@412cbcdc78af
// port: src/extractors/plugins/javascript/call-hooks.ts#SENDER@998346dde717
// port: src/extractors/plugins/javascript/call-hooks.ts#BARE_SENDER@51f00b7b58d5
// port: src/extractors/plugins/javascript/call-hooks.ts#EVENT_NAME@48291802c399
pub fn handed_arguments<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Vec<Text<'t>>> {
    let (k, f) = (kinds(), fields());
    if !call.is(k.call_expression) {
        return None;
    }
    let arguments = received_arguments(index, call)?;
    let Some(first) = arguments.first() else {
        let is_hook = call.child_of(f.function, k.identifier).is_some_and(|callee| is_hook_name(callee.text()));
        return (is_hook && call.child_of(f.arguments, k.arguments).is_some()).then(Vec::new);
    };
    if arguments.len() > 8 {
        return None;
    }
    let callee = verb_callee(index, call).map(|through: VerbCallee| through.target).or_else(|| call.child(f.function));
    let leaf = callee.and_then(leaf_of).unwrap_or_default();
    let only_first = || Some((0..arguments.len()).map(|at| if at == 0 { first.text().into() } else { Text::default() }).collect());
    let is_bare_sender = matches!(leaf, "send" | "emit" | "$emit" | "publish" | "notify" | "broadcast");
    let is_sender = !is_bare_sender && js_regex!(r"send|emit|broadcast|publish|notify", "i").test(leaf);
    if is_sender && first.is(k.string) && js_regex!(r#"^['"][\w.:-]+['"]$"#).test(first.text()) {
        return only_first();
    }
    let parameters = std::cell::OnceCell::new();
    let is_parameter = |name: &str| parameters.get_or_init(|| enclosing_parameters(index, call)).contains(name);
    let dispatches = leaf == "dispatch" || leaf == "commit" && callee.is_some_and(|callee| is_store_commit(callee.text()));
    if dispatches && !first.is(k.string) && names_constant(first.text()) && dispatch_key_of(index, call).is_none() {
        let head = first.text().split('.').next().unwrap_or_default();
        if !is_parameter(head) {
            return only_first();
        }
    }
    let callee = callee.filter(|callee| callee.is(k.identifier))?;
    let of_member_function = |node: Node<'t>| node.is(k.identifier) && owned_by_member_function(index, call, node.text());
    let is_chain = |node: Node<'t>| {
        let text = node.text();
        node.is(k.member_expression)
            && js_regex!(r"^[\w$]+(?:\.[\w$]+)+$").test(text)
            && !text.starts_with("this.")
            && !text.split('.').next().is_some_and(is_parameter)
    };
    let is_own = |node: Node<'t>| node.is(k.identifier) && is_parameter(node.text()) && !of_member_function(node);
    if is_hook_name(callee.text()) {
        let spell = |node: Node<'t>| -> Text<'t> {
            if is_chain(node) || is_own(node) || node.is(k.identifier) && node.text() != "undefined" && !of_member_function(node) {
                node.text().into()
            } else {
                handed_held(index, node).unwrap_or_else(|| callback_target(node))
            }
        };
        return Some(arguments.iter().map(|node| if node.is(k.object) { spelled_options(*node, &spell) } else { spell(*node) }).collect());
    }
    let says: Vec<bool> = arguments.iter().map(|node| is_chain(*node) || is_own(*node)).collect();
    let written = || arguments.iter().zip(&says).map(|(node, says)| if *says { node.text().into() } else { Text::default() }).collect();
    says.contains(&true).then(written)
}

/// The last name of a callee.
fn leaf_of(callee: Node<'_>) -> Option<&str> {
    if callee.is(kinds().identifier) {
        Some(callee.text())
    } else if callee.is(kinds().member_expression) {
        callee.text_of(fields().property)
    } else {
        None
    }
}

/// What reads as a constant that another file declares.
fn names_constant(text: &str) -> bool {
    js_regex!(r"^(?:[A-Za-z_$][\w$]*(?:\.[\w$]+)+|[A-Z][A-Z0-9_]*)$").test(text) && !js_regex!(r"^(?:this|props)\b").test(text)
}

/// An object that a hook is handed, by its members: `{onSubmit:=>save,onSuccess:close}`. One that no word stands for is left out.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#optionsArg@607ccfbe1b77
fn spelled_options<'t>(object: Node<'t>, spell: &dyn Fn(Node<'t>) -> Text<'t>) -> Text<'t> {
    let (k, f) = (kinds(), fields());
    let mut parts: Vec<String> = Vec::new();
    for member in object.named_children() {
        let (key, value) = if member.is(k.shorthand_property_identifier) {
            (Some(member.text()), member.text().into())
        } else if member.is(k.pair) {
            let spelled = |value: Node<'t>| if value.is(k.function_expression) { method_target(value) } else { spell(value) };
            (member.text_of(f.key), member.child(f.value).map(spelled).unwrap_or_default())
        } else if member.is(k.method_definition) {
            (member.text_of(f.name), method_target(member))
        } else {
            continue;
        };
        if let Some(key) = key.filter(|key| js_regex!(r"^[\w$]+$").test(*key) && !value.is_empty() && !value.contains([',', '{'])) {
            parts.push(format!("{key}:{value}"));
        }
    }
    if parts.is_empty() {
        Text::default()
    } else {
        format!("{{{}}}", parts.join(",")).into()
    }
}

/// The name of a function that is handed to a hook and read as one of its own.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#handedHeld@dc6b56348279
fn handed_held<'t>(index: &Index<'t>, argument: Node<'t>) -> Option<Text<'t>> {
    held_function(index, argument).filter(|name| js_regex!(r":arg\d+@\d+>$").test(&**name))
}

/// The one call that a function with a body in braces consists of: `=>save`.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#methodTarget@ae85677862b6
fn method_target(function: Node<'_>) -> Text<'_> {
    let body = function.child_of(fields().body, kinds().statement_block).and_then(only_expression);
    called_by(body)
}

/// The one call that an arrow function consists of, in braces or not.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#callbackTarget@2eb663d572a8
pub fn callback_target<'t>(argument: Node<'t>) -> Text<'t> {
    let k = kinds();
    if !argument.is(k.arrow_function) {
        return Text::default();
    }
    let body = argument.child(fields().body);
    let is_block = |body: &Node| body.is(k.statement_block) && body.named_child_count() == 1;
    called_by(if body.as_ref().is_some_and(is_block) { body.and_then(only_expression) } else { body })
}

/// The expression of a block with one statement.
fn only_expression(block: Node<'_>) -> Option<Node<'_>> {
    let only = block.named_child(0).filter(|_| block.named_child_count() == 1)?;
    only.named_child(0).filter(|_| only.is_one_of(&[kinds().expression_statement, kinds().return_statement]))
}

/// The function that an expression calls by its name.
fn called_by(expression: Option<Node<'_>>) -> Text<'_> {
    let k = kinds();
    let call = expression.and_then(|node| if node.is(k.await_expression) { node.named_child(0) } else { Some(node) });
    let callee = call.filter(|call| call.is(k.call_expression)).and_then(|call| call.text_of(fields().function));
    let callee = callee.filter(|callee| js_regex!(r"^[\w$]+(?:\.[\w$]+)*$").test(*callee));
    callee.map(|callee| format!("=>{callee}").into()).unwrap_or_default()
}

/// Whether the function whose parameter a name is becomes a member of `this`.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#ownedByMemberFunction@14cc2ed42835
fn owned_by_member_function<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let mut functions = std::iter::successors(enclosing_function_node(index, site), |function| enclosing_function_node(index, *function));
    let Some(owner) = functions.find(|function| param_names(index, *function).iter().any(|parameter| parameter == name)) else {
        return false;
    };
    let parent = owner.parent().filter(|parent| parent.is(k.assignment_expression));
    let left = parent.and_then(|parent| parent.child_of(f.left, k.member_expression));
    owner.is_one_of(&[k.function_expression, k.arrow_function]) && left.is_some_and(|left| left.child_of(f.object, k.this).is_some())
}

/// The parameters of the function around a node.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#enclosingParams@4f008b7fc835
fn enclosing_parameters<'t>(index: &Index<'t>, node: Node<'t>) -> Names<'t> {
    let parameters = enclosing_function_node(index, node).map(|function| param_names(index, function)).unwrap_or_default();
    parameters.into_iter().filter(|name| !name.is_empty()).collect()
}

/// What a call dispatches by its name: an action or a mutation of a store, a job, an event.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#dispatchKeyOf@5ac142e69b3b
pub fn dispatch_key_of<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child(f.function).filter(|_| call.is(k.call_expression))?;
    let on_this = callee.child_of(f.object, k.this).is_some();
    if callee.is(k.member_expression) && on_this {
        return mapped_key(index, callee.text_of(f.property)?);
    }
    if callee.is(k.subscript_expression) {
        return mapped_key(index, mapped_action_callee(index, callee)?.strip_prefix("this.")?);
    }
    let leaf = leaf_of(callee)?;
    if matches!(leaf, "queue" | "queueAll" | "emit") {
        return job_or_event_key(call, leaf);
    }
    if leaf == "dispatch" || leaf == "commit" && is_store_commit(callee.text()) {
        return dispatch_key_of_args(index, &argument_nodes(index, call));
    }
    None
}

/// The action that a method of a component dispatches, or the mutation that it commits.
fn mapped_key<'t>(index: &Index<'t>, name: &str) -> Option<Text<'t>> {
    let mutation = || index.mapped_mutations().get(name).filter(|mutation| !mutation.is_empty());
    index.mapped_actions().get(name).cloned().or_else(|| mutation().map(|mutation| format!("{MUTATION_KEY_PREFIX}{mutation}").into()))
}

/// The method that `this['clubs/update']` means, where the file has made one of that action.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#mappedActionCallee@b73bdfc6d7e9
fn mapped_action_callee<'t>(index: &Index<'t>, callee: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if !callee.is(k.subscript_expression) || callee.child_of(f.object, k.this).is_none() {
        return None;
    }
    let name = unquoted(callee.child_of(f.index, k.string).filter(|key| key.text().len() > 2)?.text());
    index.mapped_actions().get(name).map(|_| format!("this.{name}").into())
}

/// A job that is queued or an event that is sent by its name: `job:LoadKits`, `event:KickOff`.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#jobOrEventKey@a4869afcb880
fn job_or_event_key<'t>(call: Node<'t>, leaf: &str) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    call.child_of(f.function, k.member_expression)?;
    let first = call.child(f.arguments)?.named_child(0)?;
    match leaf {
        "emit" => (first.is(k.string) && first.text().len() > 2).then(|| format!("event:{}", unquoted(first.text())).into()),
        "queue" => job_name(first).filter(|name| !name.is_empty()).map(|name| format!("job:{name}").into()),
        _ => {
            let mut names: Vec<&str> = Vec::new();
            for name in job_names_in(Some(first), call, 0) {
                if !names.contains(&name) {
                    names.push(name);
                }
            }
            let keys: Vec<String> = names.iter().map(|name| format!("job:{name}")).collect();
            (!keys.is_empty()).then(|| keys.join("|").into())
        }
    }
}

/// The name of a job: its member `name`, a string or a constant.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#jobName@a233a7fc1cee
fn job_name(job: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let job = job.under(&[k.parenthesized_expression]).filter(|job| job.is(k.object))?;
    let mut values = job.named_children().filter(|pair| pair.is(k.pair) && pair.text_of(f.key) == Some("name")).filter_map(|pair| pair.child(f.value));
    values.find_map(|value| {
        if value.is(k.string) {
            Some(unquoted(value.text()))
        } else {
            Some(value.text()).filter(|text| value.is(k.member_expression) && js_regex!(r"^[\w$]+\.[\w$]+$").test(*text))
        }
    })
}

/// The names of the jobs in a list: those written in it, those that a callback makes, and those of the list that the function
/// builds under this name.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#jobNamesIn@f3a52fdb399e
fn job_names_in<'t>(list: Option<Node<'t>>, at: Node<'t>, depth: u32) -> Vec<&'t str> {
    let (k, f) = (kinds(), fields());
    let Some(list) = list.filter(|_| depth <= 3) else { return Vec::new() };
    let below = |node: Option<Node<'t>>| job_names_in(node, at, depth + 1);
    let one = |node: Node<'t>| job_name(node).filter(|name| !name.is_empty());
    let element = |node: Node<'t>| if node.is(k.spread_element) { below(node.named_child(0)) } else { one(node).into_iter().collect() };
    if let Some(name) = one(list) {
        return vec![name];
    }
    if list.is(k.array) {
        return list.named_children().flat_map(element).collect();
    }
    if list.is(k.call_expression) {
        let callee = list.child_of(f.function, k.member_expression);
        let maps = callee.and_then(|callee| callee.text_of(f.property)).is_some_and(|name| matches!(name, "map" | "flatMap"));
        let callback = list.child(f.arguments).and_then(|arguments| arguments.named_child(0)).filter(|callback| maps && callback.is(k.arrow_function));
        let Some(body) = callback.and_then(|callback| callback.child(f.body)) else { return Vec::new() };
        if body.is(k.statement_block) {
            return body.and_below().filter(|node| node.is(k.return_statement)).flat_map(|returned| below(returned.named_child(0))).collect();
        }
        return below(Some(body));
    }
    if !list.is(k.identifier) {
        return Vec::new();
    }
    let functions = kinds_where(|name| name.contains("function") || name.contains("method_definition"));
    let Some(scope) = at.around().find(|node| node.is_one_of(&functions)) else { return Vec::new() };
    let declared = scope.and_below().filter(|node| node.is(k.variable_declarator) && node.text_of(f.name) == Some(list.text()));
    let mut found: Vec<&str> = declared.flat_map(|declarator| below(declarator.child(f.value))).collect();
    for call in scope.and_below().filter(|node| node.is(k.call_expression)) {
        let callee = call.child_of(f.function, k.member_expression);
        if callee.is_some_and(|callee| callee.text_of(f.object) == Some(list.text()) && callee.text_of(f.property) == Some("push")) {
            found.extend(call.child(f.arguments).into_iter().flat_map(|arguments| arguments.named_children()).flat_map(element));
        }
    }
    found
}

/// The actions that the methods of a component dispatch, by the names of the methods.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#mappedActions@02736972c409
pub fn mapped_actions<'t>(index: &Index<'t>) -> LookupMap<Text<'t>, Text<'t>> {
    mapped_names(index, "mapActions")
}

// port: src/extractors/plugins/javascript/call-hooks.ts#mappedMutations@e59949307c54
pub fn mapped_mutations<'t>(index: &Index<'t>) -> LookupMap<Text<'t>, Text<'t>> {
    mapped_names(index, "mapMutations")
}

// port: src/extractors/plugins/javascript/call-hooks.ts#mappedNames@31b00e4111ee
fn mapped_names<'t>(index: &Index<'t>, helper: &str) -> LookupMap<Text<'t>, Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut names = LookupMap::default();
    if !index.text.contains(helper) {
        return names;
    }
    let literal = |node: Node<'t>| (node.is(k.string) || node.is(k.template_string) && node.named_child_count() == 0).then(|| unquoted(node.text()));
    for call in index.of(k.call_expression).filter(|call| call.text_of(f.function) == Some(helper)) {
        let arguments: Vec<Node> =
            call.child(f.arguments).into_iter().flat_map(|arguments| arguments.named_children()).filter(|node| !node.is(k.comment)).collect();
        let Some(map) = arguments.last() else { continue };
        let module = if arguments.len() > 1 { literal(arguments[0]) } else { Some("") };
        let Some(module) = module else { continue };
        let keyed = |action: &'t str| if module.is_empty() { Text::Borrowed(action) } else { format!("{module}/{action}").into() };
        if map.is(k.array) {
            for action in map.named_children().filter_map(literal).filter(|action| !action.is_empty()) {
                names.insert(action.into(), keyed(action));
            }
        } else if map.is(k.object) {
            for pair in map.named_children().filter(|pair| pair.is(k.pair)) {
                let local = pair.text_of(f.key).map(|key| without_quotes(key).into());
                let action = pair.child(f.value).and_then(literal).filter(|action| !action.is_empty());
                if let (Some(local), Some(action)) = (local.filter(|local: &Text| !local.is_empty()), action) {
                    names.insert(local, keyed(action));
                }
            }
        }
    }
    names
}

/// Whether a function without a name runs as a part of the module: a plain function is handed it, itself or in an object. One
/// that a method or a test is handed is kept for later, and one with a name is its own.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#moduleCallback@bf65883a3d14
pub fn is_module_callback<'t>(index: &Index<'t>, node: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    if !node.is_one_of(&[k.arrow_function, k.function_expression]) || bound_through_wrapper(index, node) || bound_handler(index, node) {
        return false;
    }
    let arguments = node.around().find(|node| !node.is_one_of(&[k.pair, k.object, k.array])).filter(|node| node.is(k.arguments));
    let Some(call) = arguments.and_then(|arguments| arguments.parent()).filter(|call| call.is(k.call_expression)) else { return false };
    let is_plain = call.child_of(f.function, k.identifier).is_some_and(|callee| !registers_test(callee.text()));
    is_plain && !call.parent().is_some_and(|parent| parent.is(k.arguments))
}

/// Whether a program declares a name outside of all functions.
///
// port: src/extractors/plugins/javascript/call-hooks.ts#declaresAtTopLevel@f447408c9c8b
fn declares_at_top_level(program: Node, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let is_named = |node: Node| node.text_of(f.name) == Some(name);
    program.named_children().any(|statement| {
        let declaration = if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) };
        declaration.is_some_and(|declaration| {
            if declaration.is_one_of(&[k.function_declaration, k.class_declaration]) {
                is_named(declaration)
            } else {
                declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration])
                    && declaration.named_children().any(|declarator| declarator.is(k.variable_declarator) && is_named(declarator))
            }
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, with_tree};

    #[test]
    fn a_word_of_the_language_is_no_name_that_is_handed_on() {
        for (text, expected) in [("save", true), ("club.save", true), ("$save", true), ("undefined", false), ("nullable", true), ("club[0]", false)] {
            assert_eq!(is_passed_name(text), expected, "{text}");
        }
    }

    /// What the nodes of a text hand on: the name, how, and the key.
    fn extras(text: &str) -> String {
        with_tree(text, |index| {
            let mut found = Vec::new();
            index.tree.nodes().for_each(|node| extra_calls(index, node, &mut found));
            let said = |extra: &Extra| format!("{} {} {}", extra.name, extra.passed.unwrap_or("call"), extra.returned_as.as_deref().unwrap_or("-"));
            found.iter().map(said).collect::<Vec<_>>().join(", ")
        })
    }

    #[test]
    fn a_node_hands_names_on() {
        assert_eq!(extras("const page = <Club onKick={kick} size={3} open={club.open}><b/></Club>;"), "Club call -, kick attribute -, club.open attribute -");
        assert_eq!(extras("function useClub() { return { save, 'load': loadClub, size: 3 }; }"), "save return save, loadClub return load");
        assert_eq!(extras("function useClub() { return [club, 1, club.save]; }"), "club return [0], club.save return [2]");
    }

    #[test]
    fn a_call_is_handed_functions() {
        let text = "run(kick, this.save, $pass, 'a', shoot.bind(this), this.load.bind(this), club.open)";
        with_tree(text, |index| {
            let passed: Vec<_> = passed_arguments(at(index, text)).iter().map(|passed| (passed.name, passed.is_own_member)).collect();
            assert_eq!(passed, [("kick", false), ("this.save", true), ("$pass", false), ("shoot", false), ("this.load", true)]);
        });
    }

    #[test]
    fn a_receiver_is_bound_again_below_the_module() {
        let text = "const club = load(); function play(club) { club.kick(); club?.pass(); club[0].save(); } club.start();";
        with_tree(text, |index| {
            for (call, name, expected) in [
                ("club.kick()", "club.kick", true),
                ("club?.pass()", "club?.pass", true),
                ("club[0].save()", "club[0].save", false),
                ("club.start()", "club.start", false),
            ] {
                assert_eq!(is_receiver_rebound(index, at(index, call), name), expected, "{call}");
            }
        });
    }

    #[test]
    fn a_client_of_trpc_asks_for_a_route() {
        let asks = |name: &str, source: &str| is_trpc_call(name, [source].into_iter());
        assert!(asks("trpc.clubs.list.query", ""));
        assert!(asks("api.clubs.list.mutate", "@/utils/tRPC"));
        assert!(!asks("api.clubs.list.query", "./api"));
        assert!(!asks("this.trpc.clubs.query", "trpc"));
        assert!(!asks("trpc.clubs.query", "trpc"));
    }

    #[test]
    fn a_call_reaches_an_export_of_its_own_file() {
        let text = "module.exports.kick = function kickBall() {}; module.exports.kick(); exports.kick(); module.kick();";
        with_tree(text, |index| {
            let export = |call: &str, name: &str| own_export_of(index, at(index, call), name).is_some();
            assert!(export("module.exports.kick()", "module.exports.kick"));
            assert!(!export("module.kick()", "module.kick"));
            assert!(!export("module.exports.kick()", "club.kick"));
        });
    }

    fn handed(text: &str, call: &str) -> Option<String> {
        with_tree(text, |index| handed_arguments(index, at(index, call)).map(|arguments| arguments.join(";")))
    }

    #[test]
    fn a_sender_is_handed_an_event() {
        for (call, expected) in [
            ("sendMessage('club:kick', ball)", Some("'club:kick';")),
            ("sendMessage('a kick', ball)", None),
            ("send('club:kick', ball)", None),
            ("store.dispatch(CLUB_LOADED, 1)", Some("CLUB_LOADED;")),
            ("store.dispatch(Clubs.LOAD)", Some("Clubs.LOAD")),
            ("store.dispatch(props.type)", None),
            ("store.dispatch(load)", None),
        ] {
            assert_eq!(handed(call, call).as_deref(), expected, "{call}");
        }
    }

    #[test]
    fn a_function_is_handed_members_and_parameters() {
        let text = "function play(club) { kick(league.clubs, 1, club); kick(this.ball, club.name); }";
        assert_eq!(handed(text, "kick(league.clubs, 1, club)").as_deref(), Some("league.clubs;;club"));
        assert_eq!(handed(text, "kick(this.ball, club.name)"), None);
    }

    #[test]
    fn a_hook_is_handed_functions() {
        for (call, expected) in [
            ("useClub()", ""),
            ("useClub(() => save(1), league.id)", "=>save;league.id"),
            ("useClub(async () => { await club.save(); })", "=>club.save"),
            ("useClub(() => clubs[0].save())", ""),
            ("useClub({ onSave: () => { save(); }, close, 'on-end': close, size: 3 })", "{onSave:=>save,close:close}"),
        ] {
            assert_eq!(handed(call, call).as_deref(), Some(expected), "{call}");
        }
    }

    fn key(text: &str, call: &str) -> Option<String> {
        with_tree(text, |index| dispatch_key_of(index, at(index, call)).map(Text::into_owned))
    }

    #[test]
    fn jobs_and_events_have_a_key() {
        for (call, expected) in [
            ("bus.emit('KickOff')", Some("event:KickOff")),
            ("emit('KickOff')", None),
            ("jobs.queue({ name: 'LoadKits', data })", Some("job:LoadKits")),
            ("jobs.queue({ name: Jobs.LoadKits })", Some("job:Jobs.LoadKits")),
            ("jobs.queue({ name: league.jobs.LoadKits })", None),
            ("jobs.queueAll([{ name: 'A' }, ...more.map((kit) => ({ name: 'B' }))])", Some("job:A|job:B")),
        ] {
            assert_eq!(key(call, call).as_deref(), expected, "{call}");
        }
    }

    #[test]
    fn a_method_of_a_component_dispatches() {
        let text = "const page = { methods: { ...mapActions('clubs', ['load']), ...mapActions({ 'sign': 'players/sign' }), ...mapMutations(['clear']),\n\
            run() { this.load(); this.sign(); this.clear(); this['load'](); this.other(); } } };";
        assert_eq!(key(text, "this.load()").as_deref(), Some("clubs/load"));
        assert_eq!(key(text, "this.sign()").as_deref(), Some("players/sign"));
        assert_eq!(key(text, "this.clear()"), Some(format!("{MUTATION_KEY_PREFIX}clear")));
        assert_eq!(key(text, "this['load']()").as_deref(), Some("clubs/load"));
        assert_eq!(key(text, "this.other()"), None);
    }
}
