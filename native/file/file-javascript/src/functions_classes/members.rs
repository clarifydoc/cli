//! The functions that are members of an object, a store or a class.

mod angular;
mod by_field;
mod classes;
mod closures;
mod fields;
mod keyed_registry;
mod prototypes;
mod signatures;
mod steps;
mod stores;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

pub use classes::parse_js_class;
pub use closures::EnclosingTypes;
pub use signatures::type_behind;
pub use steps::{add_other_classes, add_other_functions};

use crate::functions_classes::bodies::{type_data_members, unwrap_value};
use crate::functions_classes::origins::{action_key_name, is_vue_component_options, object_key_name, pinia_store_of, PiniaStore};
use crate::functions_classes::reader::{extract_js_classes, extract_object_members, parse_js_arrow_or_expr, parse_js_function, standing, MAX_NAMESPACE_DEPTH};
use crate::index::Index;
use crate::reactive_cells::options_watchers;
use crate::records::{Class, Function, Text};
use crate::routes::convex::names_convex;
use crate::shared::node_helpers::{extract_js_decorators, unwrap_parenthesized};
use crate::syntax::{fields, kinds, Steps};
use crate::vue_macros::is_hook_name;
use crate::wrapped_functions::is_function_expression;

mod own_names {
    file_tree::kinds! {
        crate::family();
        kinds: abstract_method_signature, accessibility_modifier, class_heritage, enum_assignment, extends_clause, extends_type_clause, internal_module, intersection_type, method_signature, module, object_type, parenthesized_type, private_property_identifier, property_signature, super_word = "super";
        fields: ;
    }
}
use own_names::kinds as own;

/// The functions of a component's options: its `methods`, `computed` and `watch`, which are called as `this.save()` and so are named by
/// their keys alone, and those that Vue runs itself.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractVueOptionsMembers@6d5515148f68
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.collectVueOptionsMembers@9b3b6f04e82c
// port: src/extractors/plugins/javascript/functions-classes.ts#VUE_FUNCTION_GROUPS@d8a97d9d98f1
pub fn extract_vue_options_members<'t>(index: &Index<'t>, options: Node<'t>, functions: &mut Vec<Function<'t>>) {
    let (k, f) = (kinds(), fields());
    let start = functions.len();
    for member in options.named_children() {
        if member.is(k.method_definition) {
            let Some(name) = object_key_name(member.child(f.name)).filter(|name| is_vue_hook(name)) else { continue };
            functions.push(Function { name, ..parse_js_function(index, member, false) });
        }
        if !member.is(k.pair) {
            continue;
        }
        let (Some(key), Some(value)) = (object_key_name(member.child(f.key)), member.child(f.value)) else { continue };
        let from = functions.len();
        match &*key {
            "watch" if value.is(k.object) => {
                add_vue_watchers(index, options, functions);
                functions[from..].iter_mut().for_each(|function| run_by_framework(function, "watch"));
            }
            "methods" | "computed" if value.is(k.object) => {
                extract_object_members(index, None, value, functions, false, MAX_NAMESPACE_DEPTH, false);
                // An assignment calls the `set` of a computed that can be written.
                let read =
                    functions[from..].iter_mut().filter(|function| key == "computed" && (!function.name.contains('.') || function.name.ends_with(".get")));
                read.for_each(|function| run_by_framework(function, "computed"));
            }
            name if is_vue_hook(name) && is_function_expression(value) => functions.push(parse_js_arrow_or_expr(index, key, value, false, None)),
            _ => {}
        }
    }
    type_data_members(&mut functions[start..]);
}

/// The options that are functions by themselves.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#VUE_HOOKS@61dd8287ba7d
fn is_vue_hook(name: &str) -> bool {
    matches!(
        name,
        "data"
            | "setup"
            | "render"
            | "beforeCreate"
            | "created"
            | "beforeMount"
            | "mounted"
            | "beforeUpdate"
            | "updated"
            | "beforeDestroy"
            | "destroyed"
            | "beforeUnmount"
            | "unmounted"
            | "activated"
            | "deactivated"
            | "errorCaptured"
    )
}

/// The framework runs it when the state changes or is read, and no person does. Where it is said of a function that is read already,
/// its key comes behind the others.
fn run_by_framework(function: &mut Function, how: &'static str) {
    if function.reactive_getter.is_none() {
        function.order.push(("reactiveGetter", "blockScope"));
    }
    function.reactive_getter = Some(how);
}

/// The callbacks of `watch: { … }`. The readers of cells have named them.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractVueWatchers@1c5535282e6b
fn add_vue_watchers<'t>(index: &Index<'t>, options: Node<'t>, functions: &mut Vec<Function<'t>>) {
    for callback in options_watchers(index, options).into_iter().flat_map(|watch| watch.callbacks) {
        let Some(node) = callback.node else { continue };
        let name = callback.name.unwrap_or_default();
        functions.push(if node.is(kinds().method_definition) {
            Function { name, ..parse_js_function(index, node, false) }
        } else {
            parse_js_arrow_or_expr(index, name, node, false, None)
        });
    }
}

/// The function that gives a store (`useClubStore`). It returns the class of the store, and where a function sets the store up, it does
/// what that one does.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.piniaStoreFunction@a339c715ff5c
pub fn pinia_store_function<'t>(index: &Index<'t>, store: &PiniaStore<'t>, declarator: Node<'t>, is_exported: bool) -> Function<'t> {
    let return_type = Some(store.class_name.clone());
    if let Some(setup) = store.setup {
        return Function { return_type, ..parse_js_arrow_or_expr(index, store.binding.into(), setup, is_exported, None) };
    }
    Function { name: store.binding.into(), return_type, is_exported, ..standing(index, declarator) }
}

/// The actions and mutations of a store that a call makes: `createStore({ actions: { async load() { … } } })` has `actions.load`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractStoreCallActions@bbda8f1c1276
pub fn extract_store_call_actions<'t>(index: &Index<'t>, call: Node<'t>, functions: &mut Vec<Function<'t>>) {
    let (k, f) = (kinds(), fields());
    // The actions of a store of Pinia are methods of its class.
    if makes_pinia_store(callee_text(call)) {
        return;
    }
    let objects = call.child(f.arguments).into_iter().flat_map(Node::named_children).filter(|argument| argument.is(k.object));
    for pair in objects.flat_map(Node::named_children).filter(|pair| pair.is(k.pair)) {
        let Some(section) = object_key_name(pair.child(f.key)).filter(|name| matches!(&**name, "actions" | "mutations")) else { continue };
        let actions = pair.child(f.value).and_then(|value| if value.is(k.object) { Some(value) } else { returned_object(value) });
        for member in actions.into_iter().flat_map(Node::named_children) {
            let is_method = member.is(k.method_definition);
            if !is_method && !member.is(k.pair) {
                continue;
            }
            let Some(key) = action_key_name(member.child(if is_method { f.name } else { f.key })).filter(|key| !key.is_empty()) else { continue };
            let name: Text = [&*section, ".", &*key].concat().into();
            if is_method {
                functions.push(Function { name, ..parse_js_function(index, member, false) });
            } else if let Some(written) = member.child(f.value).filter(|value| is_function_expression(*value)) {
                functions.push(parse_js_arrow_or_expr(index, name, written, false, None));
            }
        }
    }
}

fn makes_pinia_store(callee: &str) -> bool {
    js_regex!(r"(?:^|\.)defineStore$").test(callee)
}

/// What a call or a construction names.
fn callee_text<'t>(call: Node<'t>) -> &'t str {
    call.child(fields().function).or_else(|| call.child(fields().constructor)).map_or("", Node::text)
}

/// The functions that a namespace declares, by their path in it: `Pitch.Turf.mow`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractNamespaceFunctions@5dca712f1f08
pub fn extract_namespace_functions<'t>(index: &Index<'t>, namespace: Node<'t>, prefix: &str, functions: &mut Vec<Function<'t>>) {
    let (k, f) = (kinds(), fields());
    let (Some(name), Some(body)) = (namespace.text_of(f.name).filter(|name| !name.is_empty()), namespace.child(f.body)) else { return };
    let path = [prefix, if prefix.is_empty() { "" } else { "." }, name].concat();
    for member in body.named_children() {
        let is_exported = member.is(k.export_statement);
        let declaration =
            if is_exported { member.child(f.declaration).or_else(|| member.named_children().find(|child| !child.is(k.decorator))) } else { Some(member) };
        let Some(declaration) = declaration else { continue };
        if let Some(inner) = namespace_of(declaration) {
            extract_namespace_functions(index, inner, &path, functions);
        } else if declaration.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
            let mut function = parse_js_function(index, declaration, is_exported);
            function.name = [&*path, ".", &*function.name].concat().into();
            functions.push(function);
        } else if declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            for declarator in declaration.named_children().filter(|declarator| declarator.is(k.variable_declarator)) {
                let value = declarator.child(f.value).filter(|value| is_function_expression(*value) || value.is(k.generator_function));
                let (Some(name), Some(value)) = (declarator.child_of(f.name, k.identifier), value) else { continue };
                functions.push(parse_js_arrow_or_expr(index, [&*path, ".", name.text()].concat().into(), value, is_exported, None));
            }
        }
    }
}

/// `namespace Pitch { … }`, which stands in a statement where nothing stands before it.
pub fn namespace_of(node: Node<'_>) -> Option<Node<'_>> {
    let inner = if node.is(kinds().expression_statement) { node.named_child(0)? } else { node };
    Some(inner).filter(|inner| inner.is(own().internal_module))
}

/// The functions of an object that a call at the top of a module is given: `const useClubs = create((set) => ({ async load() { … } }))`
/// has `useClubs.load`. The name of the variable and the path of keys tell them from those of another call.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractCallArgumentMembers@3d33ad0dda26
pub fn extract_call_argument_members<'t>(index: &Index<'t>, call: Node<'t>, name: Option<&str>, functions: &mut Vec<Function<'t>>) {
    let k = kinds();
    let Some(name) = name.filter(|name| !name.is_empty()) else { return };
    let arguments = call.child(fields().arguments).into_iter().flat_map(Node::named_children);
    let objects: Vec<Node> = arguments.filter_map(|argument| if argument.is(k.object) { Some(argument) } else { returned_object(argument) }).collect();
    if objects.is_empty() {
        return;
    }
    // A function of Convex is a route, and what its handler calls belongs to that.
    if (index.text.contains("onvex") || index.text.contains("_generated")) && names_convex(index.text) {
        return;
    }
    if has_options(callee_text(call)) {
        return;
    }
    for object in objects {
        add_argument_members(index, object, name, 0, functions);
    }
}

/// Whether what a call is given are its options. Frameworks declare components and stores by such calls, and their readers know them. What
/// a hook, a macro of the compiler (all but `withDefaults` are named `define…`), a rune of Svelte or a helper for reactive values is given
/// says how it works.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#CALL_ARGUMENT_FRAMEWORK_CALLEE@82bc64b82222
// port: src/extractors/plugins/javascript/functions-classes.ts#REACTIVE_HELPER@0e8c1272591f
fn has_options(callee: &str) -> bool {
    js_regex!(r"(?:^|\.)(?:defineStore|defineComponent|extend|defineNuxtComponent)$").test(callee)
        || js_regex!(r"^(?:new\s+)?Vue$").test(callee)
        || js_regex!(r"^(?:withDefaults|computed|ref|shallowRef|reactive|toRef|customRef|watch\w*|provide|inject)$").test(callee)
        || callee.starts_with('$')
        || js_regex!(r"^define[A-Z]\w*$").test(callee)
        || is_hook_name(callee.rsplit('.').next().unwrap_or_default())
}

fn add_argument_members<'t>(index: &Index<'t>, object: Node<'t>, path: &str, depth: u32, functions: &mut Vec<Function<'t>>) {
    let (k, f) = (kinds(), fields());
    if index.claimed_literals().contains(&object.index()) || is_vue_component_options(object) {
        return;
    }
    for member in object.named_children() {
        let is_method = member.is(k.method_definition);
        if !is_method && !member.is(k.pair) {
            continue;
        }
        let Some(key) = object_key_name(member.child(if is_method { f.name } else { f.key })).filter(|key| !key.is_empty()) else { continue };
        // These sections are those of a store.
        if depth == 0 && matches!(&*key, "actions" | "mutations") {
            continue;
        }
        let name = [path, ".", &*key].concat();
        let is_known = |functions: &[Function]| functions.iter().any(|function| function.name == name);
        if is_method {
            if !is_known(functions) {
                functions.push(Function { name: name.into(), ..parse_js_function(index, member, false) });
            }
            continue;
        }
        let Some(value) = unwrap_value(member.child(f.value)) else { continue };
        let inner = if value.is(k.object) { Some(value) } else { returned_object(value) };
        if let Some(inner) = inner.filter(|_| depth < MAX_NAMESPACE_DEPTH) {
            add_argument_members(index, inner, &name, depth + 1, functions);
        } else if is_function_expression(value) && !is_known(functions) {
            functions.push(parse_js_arrow_or_expr(index, name.into(), value, false, None));
        }
    }
}

/// A class, or what counts as one: an interface, an enumeration, the type of an object, a store of Pinia, and all of those in a namespace.
/// The namespace owns what it declares.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.collectJsClassLike@8677c3c2cf91
pub fn collect_js_class_like<'t>(index: &Index<'t>, node: Node<'t>, classes: &mut Vec<Class<'t>>, is_exported: bool) {
    let (k, f) = (kinds(), fields());
    let is_module = |node: Node| node.is_one_of(&[own().internal_module, own().module]);
    if node.is(k.ambient_declaration) {
        // `declare module "league" { … }` adds to the declarations of another module, and so declares nothing here.
        for inner in node.named_children().filter(|inner| is_module(*inner) && inner.child_of(f.name, k.string).is_none()) {
            collect_js_class_like(index, inner, classes, is_exported);
        }
    } else if let Some(namespace) = namespace_of(node).or_else(|| Some(node).filter(|node| is_module(*node))) {
        let Some(body) = namespace.child(f.body) else { return };
        let first = classes.len();
        extract_js_classes(index, body, classes);
        let Some(name) = namespace.child(f.name).filter(|name| !name.is(k.string)).map(Node::text).filter(|name| !name.is_empty()) else { return };
        for class in &mut classes[first..] {
            class.owner = Some(class.owner.take().map_or(name.into(), |inner| [name, ".", &*inner].concat().into()));
        }
    } else if node.is_one_of(&[k.class_declaration, k.abstract_class_declaration]) {
        classes.push(parse_js_class(index, node, is_exported, None));
    } else if node.is(k.interface_declaration) {
        classes.push(signatures::parse_ts_interface(index, node, is_exported));
    } else if node.is(k.type_alias_declaration) {
        classes.extend(signatures::parse_ts_type_alias(index, node, is_exported));
    } else if node.is(k.enum_declaration) {
        classes.push(signatures::parse_ts_enum(index, node, is_exported));
    } else if node.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
        let has_store = index.text.contains("defineStore");
        for declarator in node.named_children().filter(|declarator| declarator.is(k.variable_declarator)) {
            if let Some(store) = has_store.then(|| pinia_store_of(index, declarator)).flatten() {
                classes.push(stores::pinia_store_class(index, &store, declarator));
                continue;
            }
            // `const Coupe = class extends models.Car { … }` is named by its variable.
            let class = declarator.child(f.value).and_then(unwrap_parenthesized).filter(|value| value.is(k.class));
            if let (Some(name), Some(class)) = (declarator.child_of(f.name, k.identifier), class) {
                classes.push(parse_js_class(index, class, is_exported, Some(name.text())));
            }
        }
    }
}

// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractDecorators@4a03e38652ce
pub fn extract_decorators<'t>(index: &Index<'t>, node: Node<'t>) -> Vec<Text<'t>> {
    extract_js_decorators(index, node)
}

/// The second argument of each `connect(…)` of React-Redux.
fn connected<'i, 't>(index: &'i Index<'t>) -> impl Iterator<Item = Node<'t>> + use<'i, 't> {
    let calls = index.text.contains("connect(").then_some(kinds().call_expression).into_iter().flat_map(|kind| index.of(kind));
    calls.filter(|call| call.text_of(fields().function) == Some("connect")).filter_map(|call| call.child(fields().arguments)?.named_child(1))
}

/// What `connect(…)` binds the props of a component to: `dispatchLoad` to `loadClubs` in `{ dispatchLoad: loadClubs }`, and `onSave` to
/// `mapDispatch.onSave` where a function returns the object. The component calls `this.props.onSave()`, a name that nothing declares.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#dispatchPropsOf@7d7fa496fae1
pub fn dispatch_props_of<'t>(index: &Index<'t>) -> LookupMap<Text<'t>, Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut props = LookupMap::default();
    let arguments: Vec<Node> = connected(index).collect();
    if arguments.is_empty() {
        return props;
    }
    // The last variable of a name counts, of those that hold an object and of those that hold a function.
    let value_of = |name: &str, holds: &dyn Fn(Node) -> bool| {
        let mut declarators =
            index.of(k.variable_declarator).rev().filter(|declarator| declarator.child_of(f.name, k.identifier).is_some_and(|of| of.text() == name));
        declarators.find_map(|declarator| declarator.child(f.value).filter(|value| holds(*value)))
    };
    for argument in arguments {
        let is_name = argument.is(k.identifier);
        let mapper = is_name.then(|| value_of(argument.text(), &is_function_expression)).flatten();
        for member in mapper.and_then(factory_object).into_iter().flat_map(Node::named_children) {
            let is_method = member.is(k.method_definition);
            let key = object_key_name(member.child(if is_method { f.name } else { f.key })).filter(|key| !key.is_empty());
            if let Some(key) = key.filter(|_| is_method || member.child(f.value).is_some_and(is_function_expression)) {
                let function = [argument.text(), ".", &*key].concat().into();
                props.insert(key, function);
            }
        }
        let object = if is_name { value_of(argument.text(), &|value| value.is(k.object)) } else { Some(argument).filter(|argument| argument.is(k.object)) };
        for entry in object.into_iter().flat_map(Node::named_children) {
            if entry.is(k.shorthand_property_identifier) {
                props.insert(entry.text().into(), entry.text().into());
            } else if let Some(value) = entry.child_of(f.value, k.identifier).filter(|_| entry.is(k.pair)) {
                if let Some(key) = object_key_name(entry.child(f.key)).filter(|key| !key.is_empty()) {
                    props.insert(key, value.text().into());
                }
            }
        }
    }
    props
}

/// The functions that `connect(…)` is given by name. The members of what they return are functions of their own.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#dispatchMappersOf@74a18d258680
pub fn dispatch_mappers_of<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    connected(index).filter(|argument| argument.is(kinds().identifier)).map(Node::text).collect()
}

/// Whether a member of an object is a function: a method, or a key with one.
fn holds_function(member: Node) -> bool {
    member.is(kinds().method_definition) || (member.is(kinds().pair) && member.child(fields().value).is_some_and(is_function_expression))
}

/// The object that a factory returns, where at least so many of its members are functions. `mixed` says that others can stand beside them.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#functionObjectReturned@eee6cb3b2573
pub fn function_object_returned<'t>(function: Node<'t>, least: usize, mixed: bool) -> Option<Node<'t>> {
    let object = factory_object(function)?;
    let members = object.named_children().filter(|member| !member.is(kinds().comment));
    let (functions, others): (Vec<Node>, Vec<Node>) = members.partition(|member| holds_function(*member));
    (functions.len() >= least && (mixed || others.is_empty())).then_some(object)
}

/// The object that a function builds and returns: `(id) => ({ … })`, or a body that ends with `return { … }`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#factoryObject@9959549544a3
pub fn factory_object<'t>(function: Node<'t>) -> Option<Node<'t>> {
    let k = kinds();
    returned_object(function).or_else(|| {
        let body = function.child_of(fields().body, k.statement_block)?;
        let last = body.named_children().filter(|statement| !statement.is(k.comment)).last()?;
        type_only_unwrapped(last.named_child(0).filter(|_| last.is(k.return_statement))?).filter(|value| value.is(k.object))
    })
}

/// The object that a function returns as a component: it has a method, and nothing that is only named (`return { data, save }` is what a
/// hook returns).
///
// port: src/extractors/plugins/javascript/functions-classes.ts#componentFactoryObject@4c9841301d2e
pub fn component_factory_object<'t>(function: Node<'t>) -> Option<Node<'t>> {
    let k = kinds();
    let object = factory_object(function)?;
    let is_whole = object.named_children().all(|member| member.is_one_of(&[k.pair, k.method_definition, k.comment]));
    Some(object).filter(|object| is_whole && object.named_children().any(holds_function))
}

/// The arguments of `Object.assign(…)`, and none for another expression.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#objectAssignArgs@f02d8dd2fae3
pub fn object_assign_args<'t>(_: &Index<'t>, node: Option<Node<'t>>) -> Vec<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let call = node.and_then(unwrap_parenthesized).filter(|call| call.is(k.call_expression) && call.text_of(f.function) == Some("Object.assign"));
    call.and_then(|call| call.child(f.arguments)).into_iter().flat_map(Node::named_children).filter(|argument| !argument.is(k.comment)).collect()
}

/// The objects whose members another reader has made functions of: those that answer for the methods of a contract.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#claimedLiterals@79d68bbeeeba
pub fn claimed_literals<'t>(index: &Index<'t>) -> LookupSet<usize> {
    index.contract_objects().iter().map(|held| held.object.index()).collect()
}

/// The object that an arrow function has for its body.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#returnedObject@515fb7259038
pub fn returned_object<'t>(function: Node<'t>) -> Option<Node<'t>> {
    let body = function.child(fields().body).filter(|_| function.is(kinds().arrow_function))?;
    type_only_unwrapped(body).filter(|body| body.is(kinds().object))
}

/// An expression without parentheses and what only types say: `({ … }) as const`, `{ … } satisfies Kit`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#typeOnlyUnwrapped@fe88ef9c7ed5
pub fn type_only_unwrapped(node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    node.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_grammar, with_tree};
    use crate::Grammar;

    #[test]
    fn a_call_of_a_framework_is_given_options() {
        for callee in [
            "defineStore",
            "pinia.defineStore",
            "Vue.extend",
            "Vue",
            "new Vue",
            "watchEffect",
            "ref",
            "$state",
            "defineProps",
            "withDefaults",
            "league.useClubs",
        ] {
            assert!(has_options(callee), "{callee}");
        }
        for callee in ["create", "defined", "league.ref", "extended", "user", "VueClub"] {
            assert!(!has_options(callee), "{callee}");
        }
        assert_eq!(["defineStore", "pinia.defineStore", "createStore", "undefineStore"].map(makes_pinia_store), [true, true, false, false]);
    }

    #[test]
    fn a_factory_builds_the_object_that_it_returns() {
        let of = |text: &str| {
            with_tree(text, |index| {
                let function = first(index, kinds().arrow_function);
                let is_there = |object: Option<Node>| u8::from(object.is_some());
                [
                    is_there(returned_object(function)),
                    is_there(factory_object(function)),
                    is_there(component_factory_object(function)),
                    is_there(function_object_returned(function, 2, false)),
                    is_there(function_object_returned(function, 1, true)),
                ]
            })
        };
        assert_eq!(of("const kit = () => ({ wash() {}, fold: () => 1, /* ⚽ */ });"), [1, 1, 1, 1, 1]);
        assert_eq!(of("const kit = () => ({ wash() {}, size: 4 }) as const;"), [1, 1, 1, 0, 1]);
        assert_eq!(of("const kit = () => { const size = 4; return ({ wash() {}, size } satisfies Kit); /* end */ };"), [0, 1, 0, 0, 1]);
        assert_eq!(of("const kit = () => { return { size: 4 }; };"), [0, 1, 0, 0, 0]);
        assert_eq!(of("const kit = () => { if (dry) { return { wash() {} }; } };"), [0; 5]);
        assert_eq!(of("const kit = () => size;"), [0; 5]);
    }

    #[test]
    fn an_object_is_put_together_of_its_arguments() {
        with_tree("const kit = (Object.assign({}, /* the old */ base, { wash() {} })); const club = merge(kit, base);", |index| {
            let given: Vec<&str> =
                object_assign_args(index, Some(at(index, "Object.assign({}, /* the old */ base, { wash() {} })"))).into_iter().map(Node::text).collect();
            assert_eq!(given, ["{}", "base", "{ wash() {} }"]);
            assert!(object_assign_args(index, Some(at(index, "merge(kit, base)"))).is_empty());
            assert!(object_assign_args(index, None).is_empty());
        });
    }

    #[test]
    fn a_component_is_bound_to_the_creators_that_it_is_connected_to() {
        let text = "const creators = 4; const creators = { loadClubs, signPlayer }; const mapped = (dispatch) => ({}); \
                    connect(null, creators)(Clubs); connect(null, { sellPlayer })(Players); connect(null, mapped)(Cars); connect(null)(Fans);";
        with_tree(text, |index| {
            let props = dispatch_props_of(index);
            let bound = ["loadClubs", "signPlayer", "sellPlayer", "dispatch"].map(|prop| props.get(prop).map(|to| &**to));
            assert_eq!(bound, [Some("loadClubs"), Some("signPlayer"), Some("sellPlayer"), None]);
            let mappers = dispatch_mappers_of(index);
            assert_eq!(["creators", "mapped", "sellPlayer"].map(|name| mappers.contains(name)), [true, true, false]);
        });
        with_tree("league.connect(null, { loadClubs });", |index| assert!(dispatch_props_of(index).is_empty()));
    }

    /// The classes of a statement, with the names that own them.
    fn collected(text: &str) -> Vec<String> {
        with_grammar(Grammar::TypeScript, text, |index| {
            let mut classes = Vec::new();
            for statement in index.tree.root().named_children() {
                collect_js_class_like(index, statement, &mut classes, false);
            }
            classes.iter().map(|class| format!("{} {}", class.name, class.kind.unwrap_or("class"))).collect()
        })
    }

    #[test]
    fn a_statement_can_declare_what_counts_as_a_class() {
        assert_eq!(
            collected("class Club {} abstract class Cup {} interface Fan {} enum Kit {} type Car = { doors: number }; type Name = string;"),
            ["Club class", "Cup class", "Fan interface", "Kit enum", "Car interface"]
        );
        assert_eq!(collected("const Coupe = (class Sports extends Car {}), size = 4, { Van } = class {};"), ["Coupe class"]);
        assert_eq!(collected("declare class Club {}; function build() { class Local {} }"), [""; 0]);
    }
}
