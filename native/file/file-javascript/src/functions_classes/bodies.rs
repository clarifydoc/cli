//! What a body calls and binds.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{first_units, trim_start};

use crate::arg_origins::derived_locals_of;
use crate::destructured_params::{destructured_param_types, inline_param_members};
use crate::di::{initializer_type, names_receiver_type, restates_type};
use crate::dispatch_maps::{record_index_origin, record_member_chain};
use crate::functions_classes::members::type_only_unwrapped;
use crate::functions_classes::origins::{object_key_name, type_parameter_bound};
use crate::functions_classes::reader::jsdoc_of;
use crate::index::{Index, Names, Skip};
use crate::jsdoc::js_doc_type_tag;
use crate::records::{Call, Calls, DerivedLocal, EntryOf, Flow, Function, Local, Param, Returned, Text};
use crate::shared::call_graph::call_chain_text;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};
use crate::type_aliases::top_declarations;
use crate::value_flow::value_flow_of;
use crate::wrapped_functions::{is_function_expression, wrapped_function};

mod elements;
mod scan;

use elements::{is_written_to, literal_element_type, written_names};

/// A list that a constant of the module writes out.
#[derive(Debug, Clone, PartialEq)]
pub struct LiteralCollection<'t> {
    /// The type of an element.
    pub element: Text<'t>,
    pub map: bool,
}
/// What is known of a function once its whole body is read.
#[derive(Default)]
pub struct Body<'t> {
    pub calls: Calls<'t>,
    pub local_types: Vec<Local<'t>>,
    pub returned_spreads: Vec<Text<'t>>,
    pub returned_members: Option<Vec<Returned<'t>>>,
    pub returned_listed: Option<Vec<Returned<'t>>>,
    pub returned_from: Vec<Text<'t>>,
    pub value_flow: Vec<Flow<'t>>,
    /// The type of what it returns, where the body says it.
    pub returned_entry: Option<EntryOf<'t>>,
}
/// What one walk of a body gives.
#[derive(Default)]
pub struct Scanned<'t> {
    pub extra_calls: Vec<Call<'t>>,
    pub local_types: Vec<Local<'t>>,
    pub returned_spreads: Vec<Text<'t>>,
    pub returned_from: Option<Vec<Text<'t>>>,
}
/// A name of a body, and whether the text states its type.
pub struct TypedLocal<'t> {
    pub local: Local<'t>,
    pub annotated: bool,
}

impl<'t> TypedLocal<'t> {
    /// A name whose type nothing states but what it was made from.
    fn from(name: impl Into<Text<'t>>, from: impl Into<Text<'t>>) -> Self {
        TypedLocal { local: Local { name: name.into(), from: Some(from.into()), ..Local::default() }, annotated: false }
    }
}

/// The classes that bodies of functions declare, by name, and whether each is one of the analysis. Two of a name are two
/// classes, which their lines tell apart. Where those cannot, none of the name is one: two that begin on a line, one that
/// begins on the line of its function, one that stands in a block of no function, and one that stands neither in a block nor
/// at the top of the file.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#localClassesOf@f1f570293951
// port: src/extractors/plugins/javascript/functions-classes.ts#LOCAL_CLASS_HOLDERS@defec1255826
pub fn local_classes_of<'t>(index: &Index<'t>) -> LookupMap<&'t str, bool> {
    let k = kinds();
    let mut found = LookupMap::default();
    if !index.text.contains("class ") {
        return found;
    }
    let mut names: Vec<(&str, usize)> = Vec::new();
    let mut places: LookupMap<&str, usize> = LookupMap::default();
    let mut rows: LookupSet<(&str, usize)> = LookupSet::default();
    let mut crowded: LookupSet<&str> = LookupSet::default();
    let holders =
        [k.function_declaration, k.generator_function_declaration, k.function_expression, k.generator_function, k.arrow_function, k.method_definition];
    for class in index.of_kinds(&[k.class_declaration, k.abstract_class_declaration]) {
        let Some(name) = class.text_of(fields().name).filter(|name| !name.is_empty()) else { continue };
        let around = class.parent();
        if !around.is_some_and(|around| around.is(k.statement_block)) {
            if !around.is_some_and(|around| around.is_one_of(&[k.program, k.export_statement])) {
                crowded.insert(name);
            }
            continue;
        }
        match places.get(name) {
            Some(place) => names[*place].1 += 1,
            None => {
                places.insert(name, names.len());
                names.push((name, 1));
            }
        }
        let holder = class.around().skip(1).find(|node| node.is_one_of(&holders));
        if !rows.insert((name, class.row())) || holder.is_none_or(|holder| holder.row() == class.row()) {
            crowded.insert(name);
        }
    }
    for (name, count) in names {
        found.insert(name, count == 1 || !crowded.contains(name));
    }
    found
}

/// The names that a declaration binds, each with its declarator.
fn bound_names<'t>(declaration: Node<'t>) -> impl Iterator<Item = (&'t str, Node<'t>)> {
    let k = kinds();
    let declarators = declaration.named_children().filter(move |declarator| declarator.is(k.variable_declarator));
    declarators.filter_map(move |declarator| Some((declarator.child_of(fields().name, k.identifier)?.text(), declarator)))
}

/// The texts that constants at the top of the file hold: `const endpoint = 'users'`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#moduleStringConstants@b89d9ba19b8e
pub fn module_string_constants<'t>(index: &Index<'t>) -> LookupMap<&'t str, Text<'t>> {
    let k = kinds();
    let mut found = LookupMap::default();
    if !index.text.contains("class ") {
        return found;
    }
    for declaration in top_declarations(index).filter(|statement| statement.is(k.lexical_declaration) && statement.text().starts_with("const")) {
        for (name, declarator) in bound_names(declaration) {
            if let Some(value) = declarator.child_of(fields().value, k.string).map(Node::text).filter(|value| first_units(value, 202).len() == value.len()) {
                found.insert(name, strip_quotes(value).into());
            }
        }
    }
    found
}

fn is_annotated(declarator: Node) -> bool {
    declarator.children().any(|child| child.is(kinds().type_annotation))
}

/// The lists that constants at the top of the file write out, by name, each with the type of its elements:
/// `const kinds = [{ kind: "league" }]`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#moduleLiteralCollections@a93f942a4ac5
pub fn module_literal_collections<'t>(index: &Index<'t>) -> LookupMap<&'t str, LiteralCollection<'t>> {
    let mut found = LookupMap::default();
    if !js_regex!(r"\[\s*\{").test(index.text) {
        return found;
    }
    let mut written = None;
    for declaration in top_declarations(index).filter(|statement| statement.is(kinds().lexical_declaration)) {
        if !declaration.child_at(0).is_some_and(|word| word.is_word("const")) {
            continue;
        }
        for (name, declarator) in bound_names(declaration).filter(|(_, declarator)| !is_annotated(*declarator)) {
            let Some(element) = declarator.child(fields().value).and_then(literal_element_type) else { continue };
            if !is_written_to(index.text, name, written.get_or_insert_with(|| written_names(index.text))) {
                found.insert(name, LiteralCollection { element: element.into(), map: false });
            }
        }
    }
    found
}

/// The names that the top of the file declares with a type of their own, or as a list.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#moduleTypedNames@034258b6b2dd
pub fn module_typed_names<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    index.module_typed_in_order().iter().copied().collect()
}

/// The same names in the order of the file, each once.
pub fn module_typed_in_order<'t>(index: &Index<'t>) -> Vec<&'t str> {
    let k = kinds();
    if !js_regex!(r"\bnew\s|\[\s*\{|:\s*[A-Z]").test(index.text) {
        return Vec::new();
    }
    let declarations = top_declarations(index).filter(|statement| statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
    let is_typed =
        |declarator: Node<'t>| is_annotated(declarator) || declarator.child(fields().value).is_some_and(|value| value.is_one_of(&[k.new_expression, k.array]));
    let mut known = LookupSet::default();
    declarations.flat_map(bound_names).filter(|(_, declarator)| is_typed(*declarator)).map(|(name, _)| name).filter(|name| known.insert(*name)).collect()
}

/// The names of the functions and variables that the file declares anywhere.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#declaredNames@4bebbe5ae6c4
pub fn declared_names<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    index.of_kinds(&[kinds().function_declaration, kinds().variable_declarator]).into_iter().filter_map(|node| node.text_of(fields().name)).collect()
}

/// The names whose type is stated.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#typedLocalNames@375b91c126ce
pub fn typed_local_names<'t>(locals: &[Local<'t>]) -> Vec<Text<'t>> {
    locals.iter().filter(|local| !local.of.is_empty()).map(|local| local.name.clone()).collect()
}

/// The calls of a body with those that a walk of it adds, and what else the body says: the types of its names and what the
/// function returns.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#finishBody@b3e25003766f
pub fn finish_body<'t>(
    index: &Index<'t>,
    calls: Calls<'t>,
    body: Option<Node<'t>>,
    param_names: &Names<'t>,
    params: &[Param<'t>],
    skip: Skip<'_, 't>,
) -> Body<'t> {
    let mut calls = calls;
    let mut scan = scan_body(index, body, param_names, params, skip);
    let mut add = |local: Local<'t>| {
        if !scan.local_types.iter().any(|known| known.name == local.name) {
            scan.local_types.push(local);
        }
    };
    destructured_param_types(index, params, body).into_iter().for_each(&mut add);
    inline_param_members(params, body).into_iter().for_each(&mut add);
    let flow = value_flow_of(index, body, params, skip).unwrap_or_default();
    for (name, of) in flow.typed_temps {
        add(Local { name, of, ..Local::default() });
    }
    let (members, listed) = match body.and_then(|body| returned_object_of(index, body)) {
        Some(returned) if !returned.is_open => (Some(returned.members), None),
        Some(returned) => (None, Some(returned.members).filter(|members| !members.is_empty())),
        None => (None, None),
    };
    // An arrow without braces returns its body.
    let returned_from = match body.filter(|body| !body.is(kinds().statement_block)) {
        Some(value) => {
            let mut chains = Vec::new();
            result_chains(index, Some(value), &mut chains).then_some(chains)
        }
        None => scan.returned_from,
    };
    calls.extend(scan.extra_calls);
    calls.extend(flow.extra_calls);
    Body {
        calls,
        local_types: scan.local_types,
        returned_spreads: scan.returned_spreads,
        returned_members: members,
        returned_listed: listed,
        returned_from: returned_from.unwrap_or_default(),
        value_flow: flow.facts,
        returned_entry: None,
    }
}

/// Gives the functions of a component the members of its `data()` that are made by a call: in
/// `data() { return { club: new Club() } }` that is `this.club`. A text, `null` and a name say nothing.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#typeDataMembers@952839f811e2
pub fn type_data_members<'t>(members: &mut [Function<'t>]) {
    let Some(data) = members.iter().position(|member| member.name == "data") else { return };
    let returned = members[data].returned_members.as_deref().unwrap_or_default();
    let typed: Vec<(Text, Text)> = returned
        .iter()
        .filter(|member| member.kind == "value")
        .filter_map(|member| Some((format!("this.{}", member.key).into(), member.from.clone().filter(|from| !from.is_empty())?)))
        .collect();
    for (_, member) in members.iter_mut().enumerate().filter(|(at, _)| *at != data) {
        let own = member.local_types.len();
        for (name, from) in &typed {
            if !member.local_types[..own].iter().any(|local| local.name == *name) {
                member.local_types.push(TypedLocal::from(name.clone(), from.clone()).local);
            }
        }
        // The key comes behind those that are there already.
        if own == 0 && !member.local_types.is_empty() {
            member.order.push(("localTypes", "blockScope"));
        }
    }
}

/// The names that a composable returns and that hold what follows from a parameter: only refs and what is computed.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#composableLocals@ae9ef060e2e6
pub fn composable_locals<'t>(index: &Index<'t>, function: Node<'t>, members: Option<&[Returned<'t>]>) -> Vec<DerivedLocal<'t>> {
    let values = members.unwrap_or_default().iter().filter(|member| member.kind == "value");
    let locals: Vec<Text> = values.filter_map(|member| member.local.clone().filter(|local| !local.is_empty())).collect();
    let body = function.text_of(fields().body).unwrap_or_default();
    if locals.is_empty() || !js_regex!(r"\b(?:computed|ref|shallowRef)\s*\(").test(body) {
        return Vec::new();
    }
    derived_locals_of(index, function, &locals)
}

/// Whether a member is read like a field, or written like one: `get size() {…}`, `set size(v) {…}`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#accessorOf@a7c889512924
pub fn accessor_of<'t>(member: Node<'t>) -> Option<&'static str> {
    let member = Some(member).filter(|member| member.is(kinds().method_definition))?;
    member.children().find_map(|word| ["get", "set"].into_iter().find(|known| word.is_word(known)))
}

/// `computed` for a function whose work is to work out values: it has a `computed(…)`, and outside of what is handed to that it
/// calls nothing but what makes a cell. The framework runs it when a value is read.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#composableGetterOf@12cf43c02b7f
// port: src/extractors/plugins/javascript/functions-classes.ts#REACTIVITY_PRIMITIVES@3443984f6c9f
pub fn composable_getter_of<'t>(index: &Index<'t>, body: Option<Node<'t>>) -> Option<&'static str> {
    let (k, f) = (kinds(), fields());
    let body = body.filter(|body| body.text().contains("computed"))?;
    let calls = || index.below(body, k.call_expression);
    let computed = calls().filter(|call| call.text_of(f.function) == Some("computed"));
    let getters: Vec<Node> = computed.filter_map(|call| call.child(f.arguments)?.named_children().find(|argument| !argument.is(k.comment))).collect();
    if getters.is_empty() {
        return None;
    }
    let is_in_getter = |call: Node| getters.iter().any(|getter| call.start() >= getter.start() && call.end() <= getter.end());
    let makes_cell = |call: Node| {
        let name = call.text_of(f.function).unwrap_or_default();
        matches!(
            name,
            "computed"
                | "ref"
                | "shallowRef"
                | "reactive"
                | "shallowReactive"
                | "readonly"
                | "shallowReadonly"
                | "toRef"
                | "toRefs"
                | "toValue"
                | "unref"
                | "markRaw"
        )
    };
    calls().all(|call| is_in_getter(call) || makes_cell(call)).then_some("computed")
}

/// A value under what leaves it as it is: brackets, `as T`, `satisfies T` and `x!`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#unwrapValue@b1b2be830818
// port: src/extractors/plugins/javascript/functions-classes.ts#VALUE_WRAPPERS@84150f05f121
pub fn unwrap_value<'t>(value: Option<Node<'t>>) -> Option<Node<'t>> {
    let k = kinds();
    value?.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression])
}

/// Whether a chain of calls begins with a name: `api.clubs.list()`, `useClubApi(slug).clubs`. What begins with an expression,
/// `(await fetch(…)).json()`, has no receiver of a type.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#RESULT_CHAIN@b4d2637b75a6
fn is_result_chain(chain: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\([^()]*\))*$").test(chain)
}

/// The call that a node is, as a chain that begins with a name.
fn result_call<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    let call = node.filter(|node| node.is(kinds().call_expression))?;
    call_chain_text(index, Some(call)).filter(|chain| is_result_chain(chain))
}

/// The member that is read of the result of a call: `useClubApi(slug).clubs`.
fn member_of_call<'t>(object: Text<'t>, member: Node<'t>) -> Option<Text<'t>> {
    let property = member.child_of(fields().property, kinds().property_identifier)?;
    Some(format!("{object}.{}", property.text()).into())
}

/// A value as the linker reads what a name is made from: a call, something that is made, a member of what a call gives, and
/// with `with_names` the name of another one.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#resultChainText@231d892b0723
fn result_chain_text<'t>(index: &Index<'t>, value: Option<Node<'t>>, with_names: bool) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let value = unwrap_value(value)?;
    if value.is(k.call_expression) {
        return result_call(index, Some(value));
    }
    if value.is(k.new_expression) {
        let class = value.text_of(f.constructor)?;
        return js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(class).then(|| format!("new {class}()").into());
    }
    if value.is(k.member_expression) {
        let object = result_call(index, value.child(f.object))?;
        return member_of_call(object, value).filter(|_| !value.children().any(|sign| sign.is_word("?.")));
    }
    (with_names && value.is(k.identifier) && value.text() != "undefined").then(|| value.text().into())
}

/// Adds what each arm of a returned value is. `false` where one is nothing of that.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#resultChains@44740702d500
fn result_chains<'t>(index: &Index<'t>, value: Option<Node<'t>>, into: &mut Vec<Text<'t>>) -> bool {
    let (k, f) = (kinds(), fields());
    let mut value = value;
    loop {
        // `return await useClub()` gives what the call gives.
        let wrappers = [k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression, k.await_expression];
        let Some(arm) = value.and_then(|value| value.under(&wrappers)) else { return false };
        if arm.is(k.ternary_expression) {
            if !result_chains(index, arm.child(f.consequence), into) {
                return false;
            }
            value = arm.child(f.alternative);
            continue;
        }
        // `return this` is the receiver.
        let chain = if arm.is(k.this) { Some("this".into()) } else { result_chain_text(index, Some(arm), true) };
        // A value that an error left out has no text.
        let Some(chain) = chain.filter(|chain| !chain.is_empty()) else { return false };
        if !into.contains(&chain) {
            into.push(chain);
        }
        return true;
    }
}

/// Whether the function around a declarator returns the object of this name as a member of what it gives.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#handedBack@683d302bddc1
// port: src/extractors/plugins/javascript/functions-classes.ts#returnedMembersOf@286eed04a412
pub fn handed_back<'t>(index: &Index<'t>, declarator: Node<'t>, name: &str) -> bool {
    let k = kinds();
    let declared = [k.function_declaration, k.generator_function_declaration, k.method_definition];
    let function = declarator.around().find(|node| is_function_expression(*node) || node.is_one_of(&declared));
    let returned = function.and_then(|function| function.child(fields().body)).and_then(|body| returned_object_of(index, body));
    returned.is_some_and(|returned| !returned.is_open && returned.members.iter().any(|member| member.kind == "object" && member.local.as_deref() == Some(name)))
}

/// What the object has that a function returns.
struct ReturnedObject<'t> {
    members: Vec<Returned<'t>>,
    /// It also takes over what another one has, and so has members that nobody can list.
    is_open: bool,
}

fn has_spread(object: Node) -> bool {
    object.named_children().any(|member| member.is(kinds().spread_element))
}

/// Reads the statements of a body: the declarations say what each name is, and the last `return` has the object.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#returnedObjectOf@560c7d620a3b
fn returned_object_of<'t>(index: &Index<'t>, body: Node<'t>) -> Option<ReturnedObject<'t>> {
    let (k, f) = (kinds(), fields());
    let mut held: LookupMap<&str, &'static str> = LookupMap::default();
    let mut object = None;
    if body.is(k.statement_block) {
        for statement in body.named_children() {
            if statement.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
                if let Some(name) = statement.text_of(f.name).filter(|name| !name.is_empty()) {
                    held.insert(name, "function");
                }
            } else if statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
                for (name, declarator) in bound_names(statement) {
                    held.insert(name, kind_of_value(index, declarator.child(f.value).and_then(type_only_unwrapped)));
                }
            } else if statement.is(k.return_statement) {
                let value = statement.named_child(0).and_then(type_only_unwrapped)?;
                // `return vm.proxy.$store`: another object has the value, and it is nothing of the project's.
                if value.is(k.member_expression) {
                    return Some(ReturnedObject { members: Vec::new(), is_open: false });
                }
                object = Some(value).filter(|value| value.is(k.object));
                object?;
            }
        }
    } else {
        object = type_only_unwrapped(body).filter(|value| value.is(k.object));
    }
    let object = object?;
    let members = object.named_children().filter_map(|member| returned_member(index, member, &held)).collect();
    Some(ReturnedObject { members, is_open: has_spread(object) })
}

fn kind_of_value<'t>(index: &Index<'t>, value: Option<Node<'t>>) -> &'static str {
    match value {
        Some(value) if is_function_expression(value) || wrapped_function(index, value).is_some() => "function",
        Some(value) if value.is(kinds().object) => {
            if has_spread(value) {
                "open"
            } else {
                "object"
            }
        }
        _ => "value",
    }
}

fn returned_member<'t>(index: &Index<'t>, member: Node<'t>, held: &LookupMap<&str, &'static str>) -> Option<Returned<'t>> {
    let (k, f) = (kinds(), fields());
    let named = |key: Text<'t>, name: &'t str| Returned { key, local: Some(name.into()), kind: held.get(name).copied().unwrap_or("outer"), from: None };
    let of = |key, kind, from| Some(Returned { key, local: None, kind, from });
    let key_of = |field| object_key_name(member.child(field)).filter(|key| !key.is_empty());
    if member.is(k.shorthand_property_identifier) {
        return Some(named(member.text().into(), member.text()));
    }
    if member.is(k.method_definition) {
        return of(key_of(f.name)?, "inline", None);
    }
    if !member.is(k.pair) {
        return None;
    }
    let (key, value) = (key_of(f.key)?, member.child(f.value).and_then(type_only_unwrapped)?);
    if value.is(k.identifier) {
        Some(named(key, value.text()))
    } else if value.is(k.member_expression) {
        // `signIn: auth.signIn` hands on what another object has.
        of(key, "open", None)
    } else if is_function_expression(value) {
        of(key, "inline", None)
    } else {
        of(key, "value", result_chain_text(index, Some(value), false))
    }
}

/// Reads a body once more for what its calls do not say: what it loads, the functions that it hands to a library, what it
/// returns, and the types of its names.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#scanBody@93148e967d83
pub fn scan_body<'t>(index: &Index<'t>, body: Option<Node<'t>>, param_names: &Names<'t>, params: &[Param<'t>], skip: Skip<'_, 't>) -> Scanned<'t> {
    body.map(|body| scan::Scan::new(index, body, param_names, params, skip).read()).unwrap_or_default()
}

/// Whether the first name of a chain is `this` or a parameter of a function around the node.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#headIsThisOrParam@eb0e131d7794
// port: src/extractors/plugins/javascript/functions-classes.ts#PARAM_HOLDERS@f9b2c9ff81d4
fn is_this_or_param(node: Node, head: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let functions =
        [k.function_declaration, k.function_expression, k.arrow_function, k.method_definition, k.generator_function_declaration, k.generator_function];
    let is_head = |name: Node| name.is(k.identifier) && name.text() == head;
    head == "this"
        || node
            .around()
            .filter(|around| around.is_one_of(&functions))
            .filter_map(|function| function.child(f.parameters).or_else(|| function.child(f.parameter)))
            .any(|params| {
                if params.is(k.identifier) {
                    return is_head(params);
                }
                params.named_children().filter_map(|param| if param.is(k.identifier) { Some(param) } else { param.child(f.pattern) }).any(is_head)
            })
}

/// A name that holds a member of `this` or of a parameter: `const r = this.deps.repo`. A `!` and a `?.` read the same member.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#memberCopyLocal@a715023f35ba
// port: src/extractors/plugins/javascript/functions-classes.ts#PLAIN_MEMBER_CHAIN@a8b59450444d
pub fn member_copy_local<'t>(value: Node<'t>, name: &str, declarator: Node<'t>) -> Option<TypedLocal<'t>> {
    let k = kinds();
    let member = value.under(&[k.non_null_expression, k.parenthesized_expression]).filter(|value| value.is(k.member_expression))?;
    let chain = member.text().replace("?.", ".").replace("!.", ".");
    let (head, _) = chain.split_once('.')?;
    if !js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$").test(chain.as_str()) || !is_this_or_param(declarator, head) {
        return None;
    }
    let mut copy = TypedLocal::from(name.to_string(), chain);
    copy.local.member = true;
    Some(copy)
}

/// The type of an annotation without its colon.
fn annotated_type(annotation: Node<'_>) -> &str {
    let text = annotation.text();
    text.strip_prefix(':').map_or(text, trim_start)
}

/// What one declarator says of its name: the annotation, or the `@type` of the comment above it, or what the value is made of.
/// The token of a lookup is said with each.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#declaredLocal@ea22290c3e0c
// port: src/extractors/plugins/javascript/functions-classes.ts#NOT_AN_ALIAS@1cab5d2a7161
fn declared_local<'t>(index: &Index<'t>, declarator: Node<'t>, children: &[Node<'t>], name: &'t str) -> Option<TypedLocal<'t>> {
    let (mut annotation, mut value): (Option<Text>, _) = (None, None);
    for (at, child) in children.iter().enumerate().skip(1) {
        if child.is(kinds().type_annotation) {
            annotation = type_parameter_bound(index, declarator, Some(annotated_type(*child)));
        } else if child.is_word("=") {
            value = children.get(at + 1).copied();
        }
    }
    if annotation.as_deref().is_none_or(str::is_empty) {
        if let Some(doc) = jsdoc_of(index, declarator.parent()) {
            annotation = js_doc_type_tag(doc);
        }
    }
    let made = value.and_then(|value| initializer_type(index, value));
    let is_annotated = annotation.is_some();
    let stated = annotation.as_deref().filter(|of| !of.is_empty());
    let qualifier =
        made.as_ref().and_then(|made| made.qualifier.clone()).filter(|token| !token.is_empty() && !stated.is_some_and(|of| restates_type(token, of)));
    let has_annotation = stated.is_some();
    let of = annotation.or(made.map(|made| made.of)).unwrap_or_default();
    let of = if names_receiver_type(&of) { of } else { Text::default() };
    if !of.is_empty() || qualifier.is_some() {
        return Some(TypedLocal { local: Local { name: name.into(), of, qualifier, ..Local::default() }, annotated: is_annotated });
    }
    let value = value.filter(|_| !has_annotation)?;
    if value.is(kinds().identifier) && value.text() != name && !matches!(value.text(), "undefined" | "NaN" | "Infinity" | "arguments") {
        return Some(TypedLocal { local: Local { name: name.into(), alias_of: Some(value.text().into()), ..Local::default() }, annotated: false });
    }
    member_copy_local(value, name, declarator).or_else(|| initializer_local(index, value, name))
}

/// A member of `this` or of a name, as the linker writes the receiver of a call: `this.clubs`, `repo.clubs`. Nothing with a call,
/// an index or a `?.` in it is one.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#memberChainText@9a8d61b1db4f
pub fn member_chain_text<'t>(node: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut parts = Vec::new();
    let mut node = node;
    while node.is(k.member_expression) {
        let property = node.child_of(f.property, k.property_identifier)?;
        if node.children().any(|sign| sign.is_word("?.")) {
            return None;
        }
        parts.push(property.text());
        node = node.child(f.object)?;
    }
    if parts.is_empty() || !node.is_one_of(&[k.this, k.identifier]) {
        return None;
    }
    parts.push(node.text());
    parts.reverse();
    Some(parts.join(".").into())
}

/// The call whose result a wrapper gives: `$derived(f())`, `$state(f())`, `useMemo(() => f(), [deps])`. None where the file
/// declares the name of the wrapper itself.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#wrappedCall@51232a79e356
// port: src/extractors/plugins/javascript/functions-classes.ts#RETURN_WRAPPERS@a5d06c5ee1b8
fn wrapped_call<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let name = Some(value).filter(|value| value.is(k.call_expression))?.child_of(f.function, k.identifier)?.text();
    if !matches!(name, "$derived" | "$state" | "useMemo") {
        return None;
    }
    let is_memo = name == "useMemo";
    let mut arguments = value.child_of(f.arguments, k.arguments)?.named_children().filter(|argument| !argument.is(k.comment));
    let first = arguments.next()?;
    let has_fitting_rest = match arguments.next() {
        Some(second) => is_memo && second.is(k.array) && arguments.next().is_none(),
        None => true,
    };
    let mut target = has_fitting_rest.then_some(first)?;
    if is_memo {
        if !first.is(k.arrow_function) || first.child(f.parameters).is_some_and(|params| params.named_child(0).is_some()) {
            return None;
        }
        target = first.child(f.body)?;
    }
    let call = target.under(&[k.parenthesized_expression]).filter(|target| target.is(k.call_expression))?;
    (!index.declared_names().contains(name)).then_some(call)
}

/// A name that is made by a call that states no type: `useUserApi()`, `await repo.find(id)`, a member of what a call gives. The
/// linker reads what the call is declared to give.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#initializerLocal@247b0a2ee4ff
pub fn initializer_local<'t>(index: &Index<'t>, value: Node<'t>, name: &str) -> Option<TypedLocal<'t>> {
    let (k, f) = (kinds(), fields());
    let mut value = value;
    while let Some(inner) = wrapped_call(index, value) {
        value = inner;
    }
    let is_await = value.is(k.await_expression);
    // `await http.get<Player>(url)` has the `await` inside of the call.
    let is_awaited = is_await || (value.is(k.call_expression) && value.child_of(f.function, k.await_expression).is_some());
    let made = if is_await { value.named_child(0)? } else { value };
    if made.is(k.call_expression) {
        let mut local = TypedLocal::from(name.to_string(), call_chain_text(index, Some(made)).filter(|from| !from.is_empty())?);
        local.local.awaited = is_awaited;
        return Some(local);
    }
    if is_awaited {
        return None;
    }
    // `stores[props.kind].actions` of a table of what calls give is `stores[].actions`, whichever entry the key picks.
    if made.is(k.subscript_expression) || (made.is(k.member_expression) && made.text().contains('[')) {
        if let Some(chain) = record_member_chain(index, made).filter(|chain| !chain.is_empty()) {
            let mut local = TypedLocal::from(name.to_string(), chain);
            local.local.index_origin = record_index_origin(index, made);
            return Some(local);
        }
    }
    let object = Some(made).filter(|made| made.is(k.member_expression))?.child_of(f.object, k.call_expression)?;
    let call = call_chain_text(index, Some(object)).filter(|call| !call.is_empty())?;
    Some(TypedLocal::from(name.to_string(), member_of_call(call, made)?))
}

#[cfg(test)]
mod tests;
