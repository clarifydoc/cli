//! Which declaration a name means at a place, by the blocks, the loops, the functions and the classes around it.
//!
//! A name is bound where a `let`, a `const` or a class of a block around the place declares it, a `var` anywhere in the function
//! does, or the head of a loop or of a `catch`. A function that is the value of a declaration is listed as a function of its
//! own, so most answers here leave it out.

use std::rc::Rc;
use std::sync::LazyLock;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::without_space;

use crate::call_verb::verb_callee;
use crate::imports_exports::local_require_binding;
use crate::index::{Index, Names};
use crate::node_utils::{is_name, key_word};
use crate::per_node::PerNode;
use crate::records::{ExportedName, Span, Text};
use crate::shared::node_helpers::{
    declarators, declared_variables, declares_variables, enclosing_function_node, is_function_declaration, is_function_expression, parameter_list, unquoted,
    untyped,
};
use crate::syntax::{fields, kinds, kinds_where, Steps};

/// Names of the text.
pub type NameSet<'t> = LookupSet<&'t str>;

/// What the scopes of a file bind, by the node of the scope. Each is read when it is asked for.
#[derive(Default)]
pub struct Scopes<'t> {
    declared_in: PerNode<NameSet<'t>>,
    function_values: PerNode<NameSet<'t>>,
    vars: PerNode<NameSet<'t>>,
    /// Those that hold a function too.
    all_vars: PerNode<NameSet<'t>>,
    bound_in_block: PerNode<NameSet<'t>>,
    every_name: PerNode<NameSet<'t>>,
    top_level: PerNode<NameSet<'t>>,
    parameters: PerNode<NameSet<'t>>,
    declared_functions: PerNode<Vec<&'t str>>,
    loaded: PerNode<Vec<Text<'t>>>,
    loaded_vars: PerNode<Vec<Text<'t>>>,
    loaded_anywhere: PerNode<Vec<Text<'t>>>,
    declarations: PerNode<LookupMap<&'t str, Option<Node<'t>>>>,
    first_declarators: PerNode<LookupMap<&'t str, Node<'t>>>,
    wrapper_exports: PerNode<Vec<&'t str>>,
}

/// Where a node stands.
///
// port: src/extractors/plugins/javascript/block-scope.ts#spanOf@3f3cb4250bbb
pub fn span_of<'t>(index: &Index<'t>, node: Node<'t>) -> Span {
    Span { line: index.line(node), end_line: index.end_line(node), column: index.column(node), end_column: index.end_column(node) }
}

/// Where the scope of a function ends: a block right below one of these is its body.
///
// port: src/extractors/plugins/javascript/block-scope.ts#FUNCTION_BOUNDARIES@9c5355ebcf29
// port: src/extractors/plugins/javascript/di.ts#FUNCTION_BOUNDARIES@9c5355ebcf29
pub fn is_boundary(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[
        k.function_declaration,
        k.generator_function_declaration,
        k.function_expression,
        k.generator_function,
        k.arrow_function,
        k.method_definition,
        k.class_body,
        k.program,
    ])
}

/// What is listed as a function of its own, with the file and the class around it. A callback in its place is not.
///
// port: src/extractors/plugins/javascript/block-scope.ts#SYMBOL_BOUNDARIES@f34bd01f6496
pub fn is_symbol_boundary(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.method_definition, k.class_body, k.program])
}

/// A block right below one of these is the body of a function or a class, and no scope beside it.
///
// port: src/extractors/plugins/javascript/block-scope.ts#BLOCK_OWNERS@5b6e39c74d6d
pub fn owns_block(node: Node) -> bool {
    let k = kinds();
    let functions = [k.function_declaration, k.generator_function_declaration, k.function_expression, k.generator_function, k.arrow_function];
    node.is_one_of(&functions) || node.is_one_of(&[k.method_definition, k.class_static_block])
}

/// A function or a class in its place.
///
// port: src/extractors/plugins/javascript/block-scope.ts#FUNCTION_VALUES@14c77054f66f
pub fn is_function_value(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function, k.class])
}

fn is_class_declaration(node: Node) -> bool {
    node.is_one_of(&[kinds().class_declaration, kinds().abstract_class_declaration])
}

fn is_block(node: Node) -> bool {
    node.is_one_of(&[kinds().statement_block, kinds().switch_body])
}

fn is_head(node: Node) -> bool {
    node.is_one_of(&[kinds().for_statement, kinds().for_in_statement, kinds().catch_clause])
}

/// A function that is the value of a variable is listed under its name.
fn is_declared_value(function: Node) -> bool {
    function.parent().is_some_and(|parent| parent.is(kinds().variable_declarator))
}

/// Whether the calls in a function are listed under a name of its own, and not under that of the function around it.
fn is_listed(function: Node) -> bool {
    is_symbol_boundary(function) || is_declared_value(function)
}

/// The named nodes below a function without those below another function in it.
fn own_nodes<'t>(function: Node<'t>) -> impl Iterator<Item = Node<'t>> {
    let mut walk = function.and_below();
    walk.next();
    std::iter::from_fn(move || loop {
        let node = walk.next()?;
        if is_boundary(node) {
            walk.pass(node);
        } else if node.is_named() {
            return Some(node);
        }
    })
}

/// The statements of a block, with those that nodes of these kinds hold in their place.
fn statements<'t>(block: Node<'t>, holders: &[u16]) -> Vec<Node<'t>> {
    let mut statements = Vec::new();
    let mut walk = block.and_below();
    walk.next();
    while let Some(node) = walk.next() {
        if node.is_named() && !node.is_one_of(holders) {
            statements.push(node);
            walk.pass(node);
        }
    }
    statements
}

/// The statements of a block, also those in the cases of a `switch`.
fn block_statements<'t>(block: Node<'t>) -> Vec<Node<'t>> {
    statements(block, &[kinds().switch_case, kinds().switch_default])
}

/// Whether the file sets a member path to this name (`GARAGE.kit.Car = Car`) and declares a function of the name.
///
// port: src/extractors/plugins/javascript/block-scope.ts#publishes@7d75b1aa43b9
fn publishes(index: &Index, path: &str, name: &str) -> bool {
    index.published_paths().contains(&format!("{path}={name}")) && index.declared_function_names().contains(name)
}

/// The assignments of a name to a path of members, as `path=name`.
pub fn published_paths(index: &Index) -> LookupSet<String> {
    let (k, f) = (kinds(), fields());
    let sides = index.of(k.assignment_expression).filter_map(|node| Some((node.child_of(f.left, k.member_expression)?, node.child_of(f.right, k.identifier)?)));
    sides.map(|(path, name)| format!("{}={}", without_space(path.text()), name.text())).collect()
}

/// The names of all function declarations of a file, at the top and below it.
pub fn declared_function_names<'t>(index: &Index<'t>) -> NameSet<'t> {
    index.tree.nodes().filter(|node| is_function_declaration(*node)).filter_map(|node| node.text_of(fields().name)).collect()
}

/// The names that a pattern binds. A default and the key of a renamed property are only read.
///
// port: src/extractors/plugins/javascript/block-scope.ts#patternNames@886ac9709c36
pub fn pattern_names<'t>(pattern: Option<Node<'t>>) -> Vec<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut names = Vec::new();
    let mut waiting: Vec<Node> = pattern.into_iter().collect();
    while let Some(node) = waiting.pop() {
        if node.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]) {
            names.push(node.text());
        } else if node.is(k.pair_pattern) {
            waiting.extend(node.child(f.value));
        } else if node.is_one_of(&[k.assignment_pattern, k.object_assignment_pattern]) {
            waiting.extend(node.child(f.left));
        } else if !node.is(k.type_annotation) {
            let next = waiting.len();
            waiting.extend(node.named_children());
            waiting[next..].reverse();
        }
    }
    names
}

/// The name that `var Car = GARAGE.kit.Car` declares where the file sets that path to its own function: another name of the
/// function, which a call reaches, and no value that hides it.
///
// port: src/extractors/plugins/javascript/block-scope.ts#publishedAlias@e03215006787
fn published_alias<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let value = declarator.child_of(f.value, k.member_expression)?;
    let name = declarator.child_of(f.name, k.identifier)?.text();
    (value.text_of(f.property) == Some(name) && publishes(index, &without_space(value.text()), name)).then_some(name)
}

/// The names that a declaration binds, those that hold a function only on demand.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declaratorNames@c8d0ca1d3b1d
fn declarator_names<'t>(index: &Index<'t>, declaration: Node<'t>, with_functions: bool) -> Vec<&'t str> {
    let f = fields();
    let holds_value = |declarator: &Node<'t>| with_functions || !declarator.child(f.value).is_some_and(is_function_value);
    let bound = declarators(declaration).filter(holds_value).filter(|declarator| published_alias(index, *declarator).is_none());
    bound.flat_map(|declarator| pattern_names(declarator.child(f.name))).collect()
}

/// The names of the variables and the classes of a statement, and those of its functions only on demand.
fn statement_names<'t>(index: &Index<'t>, statement: Node<'t>, with_functions: bool) -> Vec<&'t str> {
    if declares_variables(statement) {
        return declarator_names(index, statement, with_functions);
    }
    let has_name = is_class_declaration(statement) || (with_functions && is_function_declaration(statement));
    statement.text_of(fields().name).filter(|_| has_name).into_iter().collect()
}

/// The names that the statements of a block declare.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declaredIn@ab504c45416d
pub fn declared_in<'t>(index: &Index<'t>, block: Node<'t>) -> Rc<NameSet<'t>> {
    index.scopes().declared_in.of(block, || {
        let names = block_statements(block).into_iter().flat_map(|statement| statement_names(index, statement, false));
        names.collect()
    })
}

/// The names that a `let` or a `const` of a block binds to a function. The body of a function has none.
///
// port: src/extractors/plugins/javascript/block-scope.ts#functionValuesIn@be2001c913e1
fn function_values_in<'t>(index: &Index<'t>, block: Node<'t>) -> Rc<NameSet<'t>> {
    let (k, f) = (kinds(), fields());
    index.scopes().function_values.of(block, || {
        if block.parent().is_none_or(owns_block) {
            return NameSet::default();
        }
        let constants = block.named_children().filter(|statement| statement.is(k.lexical_declaration)).flat_map(declarators);
        let functions = constants.filter(|constant| constant.child(f.value).is_some_and(|value| is_function_value(value) && !value.is(k.class)));
        functions.filter_map(|constant| constant.child_of(f.name, k.identifier)).map(Node::text).collect()
    })
}

/// The nearest block around a place that binds the name to a function of its own, as the line and the column of its beginning,
/// both from 0. Only calls inside that block reach it.
///
// port: src/extractors/plugins/javascript/block-scope.ts#blockFunctionAt@82d8094c7eff
pub fn block_function_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Text<'t>> {
    let block = site.around().find(|node| node.is(kinds().statement_block) && function_values_in(index, *node).contains(name))?;
    Some(format!("{}:{}", block.row(), index.column(block)).into())
}

/// The names that a function declares with `var` anywhere in its body, those that hold a function only on demand.
///
// port: src/extractors/plugins/javascript/block-scope.ts#varsOf@5a93c2aa5563
pub fn vars_of<'t>(index: &Index<'t>, function: Node<'t>, with_functions: bool) -> Rc<NameSet<'t>> {
    let table = if with_functions { &index.scopes().all_vars } else { &index.scopes().vars };
    table.of(function, || {
        let declarations = own_nodes(function).filter(|node| node.is(kinds().variable_declaration));
        declarations.flat_map(|declaration| declarator_names(index, declaration, with_functions)).collect()
    })
}

/// The functions that the statements of a function's body declare, and the other names it gives to functions of the file. Such a
/// name is that function in the whole body, whatever a scope around it binds.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declaredFunctionNames@c0bf9c49caf6
// port: src/extractors/plugins/javascript/block-scope.ts#declaredFunctionsOnce@9b88ad8ef298
fn declared_functions<'t>(index: &Index<'t>, function: Node<'t>) -> Rc<Vec<&'t str>> {
    index.scopes().declared_functions.of(function, || {
        let Some(body) = function.child_of(fields().body, kinds().statement_block) else { return Vec::new() };
        let names = body.named_children().flat_map(|statement| -> Vec<&'t str> {
            if declares_variables(statement) {
                return declarators(statement).filter_map(|declarator| published_alias(index, declarator)).collect();
            }
            statement.text_of(fields().name).filter(|_| is_function_declaration(statement)).into_iter().collect()
        });
        names.collect()
    })
}

/// The names that these declarators bind to a module (`const { kickOff } = require("./match")`): imports of their scope, and no
/// values it makes. A name that one of them gives another value is none.
///
// port: src/extractors/plugins/javascript/block-scope.ts#loadedBy@55704e6ef6b3
fn loaded_by<'t>(declarators: impl Iterator<Item = Node<'t>>) -> Vec<Text<'t>> {
    let (mut loaded, mut others) = (Vec::new(), NameSet::default());
    for declarator in declarators {
        if let Some(binding) = local_require_binding(declarator) {
            loaded.extend(binding.specifiers);
        } else if declarator.child(fields().value).is_some() {
            for name in pattern_names(declarator.child(fields().name)) {
                others.insert(name);
            }
        }
    }
    loaded.retain(|name| !others.contains(&**name));
    loaded
}

/// The declarators of a function's body and of the blocks in it, all or only those of a `var`.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declaratorsOf@e76d20832915
pub fn declarators_of<'t>(function: Node<'t>, only_vars: bool) -> impl Iterator<Item = Node<'t>> {
    let is_var = |declarator: Node| declarator.parent().is_some_and(|parent| parent.is(kinds().variable_declaration));
    own_nodes(function).filter(move |node| node.is(kinds().variable_declarator) && (!only_vars || is_var(*node)))
}

/// The declarators of the statements of a block, those that `declared_in` reads.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declaratorsIn@da3d9407e017
pub fn declarators_in(block: Node<'_>) -> Vec<Node<'_>> {
    block_statements(block).into_iter().flat_map(declared_variables).collect()
}

/// Whether the text loads a module by `require` anywhere.
pub fn has_require(index: &Index) -> bool {
    js_regex!(r"\brequire\s*\(").test(index.text)
}

/// Which declarators of a scope count for the names it loads.
#[derive(Clone, Copy)]
enum Loaded {
    InBlock,
    Vars,
    Anywhere,
}

// port: src/extractors/plugins/javascript/block-scope.ts#loadedOnce@8d79135bfcfa
fn loaded_once<'t>(index: &Index<'t>, which: Loaded, scope: Node<'t>) -> Rc<Vec<Text<'t>>> {
    let tables = index.scopes();
    let table = match which {
        Loaded::InBlock => &tables.loaded,
        Loaded::Vars => &tables.loaded_vars,
        Loaded::Anywhere => &tables.loaded_anywhere,
    };
    table.of(scope, || {
        if !index.has_require() {
            return Vec::new();
        }
        match which {
            Loaded::InBlock => loaded_by(declarators_in(scope).into_iter()),
            Loaded::Vars => loaded_by(declarators_of(scope, true)),
            Loaded::Anywhere => loaded_by(declarators_of(scope, false)),
        }
    })
}

/// Whether the nearest binding of a name is a module that the function loads, by that declaration.
///
// port: src/extractors/plugins/javascript/block-scope.ts#loadedAt@82a7e75e503d
fn is_loaded_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    for scope in site.around().take_while(|scope| !scope.is(kinds().program)) {
        if is_block(scope) {
            if declared_in(index, scope).contains(name) {
                return loaded_once(index, Loaded::InBlock, scope).iter().any(|loaded| loaded == name);
            }
        } else if is_head(scope) {
            if head_binds(index, scope, name) {
                return false;
            }
        } else if is_boundary(scope) {
            if vars_of(index, scope, false).contains(name) {
                return loaded_once(index, Loaded::Vars, scope).iter().any(|loaded| loaded == name);
            }
            if parameters_of(index, scope).contains(name) {
                return false;
            }
        }
    }
    false
}

/// The functions that the body of a scope declares, and the names it binds to a module it loads: a function inside calls them as
/// those. A name that a block of the scope binds to another value is left out.
///
// port: src/extractors/plugins/javascript/block-scope.ts#closureFunctionNames@5698a6377d3b
pub fn closure_function_names<'t>(index: &Index<'t>, function: Node<'t>) -> Names<'t> {
    let loaded = loaded_once(index, Loaded::Anywhere, function);
    declared_functions(index, function).iter().map(|name| Text::Borrowed(*name)).chain(loaded.iter().cloned()).collect()
}

/// Whether the head of a loop or of a `catch` binds a name for its body.
///
// port: src/extractors/plugins/javascript/block-scope.ts#headBinds@4f9c9c037e01
pub fn head_binds<'t>(index: &Index<'t>, head: Node<'t>, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let names = if head.is(k.for_statement) {
        head.child_of(f.initializer, k.lexical_declaration).map_or_else(Vec::new, |first| declarator_names(index, first, false))
    } else if head.is(k.for_in_statement) {
        pattern_names(head.child(f.left))
    } else if head.is(k.catch_clause) {
        pattern_names(head.child(f.parameter))
    } else {
        Vec::new()
    };
    names.contains(&name)
}

/// The names that the parameters of a function bind.
///
// port: src/extractors/plugins/javascript/block-scope.ts#parameterNames@77af7c865e1c
fn parameter_bindings(function: Node<'_>) -> Vec<&str> {
    match parameter_list(function) {
        None => Vec::new(),
        Some(single) if single.is(kinds().identifier) => vec![single.text()],
        Some(list) => list.named_children().flat_map(|parameter| pattern_names(parameter.child(fields().pattern).or(Some(parameter)))).collect(),
    }
}

/// The same, read once for each function.
///
// port: src/extractors/plugins/javascript/block-scope.ts#parametersOnce@0878f8116a17
pub fn parameters_of<'t>(index: &Index<'t>, function: Node<'t>) -> Rc<NameSet<'t>> {
    index.scopes().parameters.of(function, || parameter_bindings(function).into_iter().collect())
}

/// Whether a binding made in the function, and none of its parameters, holds a name at a place.
///
// port: src/extractors/plugins/javascript/block-scope.ts#boundInFunctionAt@a81bd0999c5e
pub fn bound_in_function_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    for scope in site.around().take_while(|scope| !scope.is(kinds().program)) {
        if is_block(scope) {
            if declared_in(index, scope).contains(name) {
                return true;
            }
        } else if is_head(scope) {
            if head_binds(index, scope, name) {
                return true;
            }
        } else if is_boundary(scope) {
            if vars_of(index, scope, false).contains(name) {
                return true;
            }
            // A function that this scope declares is what the name means here, though a scope around it binds a `var`.
            if declared_functions(index, scope).contains(&name) || is_listed(scope) {
                return false;
            }
        }
    }
    false
}

/// Whether a place would read a parameter of its function, and a declaration of a block in it hides that.
///
// port: src/extractors/plugins/javascript/block-scope.ts#parameterShadowedAt@8f6d91ccf0c9
fn is_parameter_shadowed<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    let mut is_shadowed = false;
    for scope in site.around().take_while(|scope| !scope.is(kinds().program)) {
        if scope.is(kinds().statement_block) && scope.parent().is_some_and(|parent| !is_boundary(parent)) {
            is_shadowed |= declared_in(index, scope).contains(name);
        } else if is_head(scope) {
            is_shadowed |= head_binds(index, scope, name);
        } else if is_boundary(scope) {
            if parameters_of(index, scope).contains(name) {
                return is_shadowed;
            }
            if is_listed(scope) {
                return false;
            }
        }
    }
    false
}

/// Whether a function is handed to a call beside the names of what it needs (`define("club", ["base", "kit"], function (Base,
/// Kit) {…})`, `app.run(["Kit", function (Kit) {…}])`). Its parameters are the modules of that list, and no values.
///
// port: src/extractors/plugins/javascript/block-scope.ts#injectedFactory@23a52ebaf6f2
fn is_injected(function: Node) -> bool {
    let (k, f) = (kinds(), fields());
    // A list of such names holds strings only, and the function last.
    let has_names = |list: Node| list.named_child(0).is_some() && list.named_children().all(|item| item.is(k.string) || item == function);
    let is_last = |list: Node| list.named_children().last() == Some(function);
    let Some(holder) = function.parent() else { return false };
    if holder.is(k.array) {
        return has_names(holder) && is_last(holder);
    }
    if !holder.is(k.arguments) || !is_last(holder) || !holder.named_children().any(|argument| argument.is(k.array) && has_names(argument)) {
        return false;
    }
    let Some(callee) = holder.parent().and_then(|call| call.child(f.function)) else { return false };
    let verb = if callee.is(k.member_expression) { callee.text_of(f.property) } else { Some(callee.text()) };
    verb.is_some_and(|verb| INJECTING_CALLS.contains(&verb))
}

/// The calls that hand a function what it needs by the names beside it.
///
// port: src/extractors/plugins/javascript/block-scope.ts#INJECTING_CALLS@1d2f4130c405
const INJECTING_CALLS: [&str; 13] =
    ["define", "require", "requirejs", "run", "config", "controller", "factory", "service", "directive", "provider", "component", "filter", "module"];

/// Whether a parameter of a function around a place has this name: a value that was handed in. A function that a nearer scope
/// declares under the name is what it means instead.
///
// port: src/extractors/plugins/javascript/block-scope.ts#parameterAround@e77e2545a102
pub fn parameter_around<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    for function in site.around().filter(|node| is_boundary(*node)) {
        if parameters_of(index, function).contains(name) {
            return !is_injected(function);
        }
        if declared_functions(index, function).contains(&name) {
            return false;
        }
    }
    false
}

/// Whether a parameter of a callback in its place around the call has this name: `each(["home"], function (side, referee) {
/// referee(side); })` calls a value that was handed in. A function that is listed itself is read through, as the callback around
/// it still binds the name for its calls.
///
// port: src/extractors/plugins/javascript/block-scope.ts#callbackParameterAt@7f2768b932b9
pub fn callback_parameter_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    if name.contains('.') {
        return false;
    }
    for scope in site.around() {
        // What a block between the call and the parameter declares is the nearer one, a function too.
        if scope.is(kinds().statement_block) && bound_in_block(index, scope).contains(name) {
            return false;
        }
        if !is_boundary(scope) {
            continue;
        }
        let is_var = || vars_of(index, scope, true).contains(name);
        // `then(({ kickoff }) => kickoff())` takes the export of a module, and a `var` of the name is a variable that the
        // function sets: neither is a value handed in. A renamed one (`({ chain: t }) => t()`) is.
        if parameters_of(index, scope).contains(name) {
            return !is_listed(scope) && !is_injected(scope) && !is_shorthand_parameter(scope, name) && !is_var();
        }
        if declared_functions(index, scope).contains(&name) || is_var() {
            return false;
        }
    }
    false
}

/// The names that the declarations of a block bind, those that hold a function too.
///
// port: src/extractors/plugins/javascript/block-scope.ts#boundInBlock@31d182f89f8e
fn bound_in_block<'t>(index: &Index<'t>, block: Node<'t>) -> Rc<NameSet<'t>> {
    index.scopes().bound_in_block.of(block, || {
        let declarations = block.named_children().filter(|statement| declares_variables(*statement));
        declarations.flat_map(|declaration| declarator_names(index, declaration, true)).collect()
    })
}

/// Whether a function takes a name from what it is handed by the property of that name (`{ name }`, `{ name = x }`), at any depth.
///
// port: src/extractors/plugins/javascript/block-scope.ts#shorthandParameter@1682ab91015e
fn is_shorthand_parameter(function: Node, name: &str) -> bool {
    let Some(list) = parameter_list(function).filter(|list| !list.is(kinds().identifier)) else { return false };
    own_nodes(list).any(|node| node.is(kinds().shorthand_property_identifier_pattern) && node.text() == name)
}

/// The names that the class expressions of a file give themselves (`var Club = class e {…}`). Most files have none.
///
// port: src/extractors/plugins/javascript/block-scope.ts#classExpressionNames@ea3342f995eb
pub fn class_expression_names<'t>(index: &Index<'t>) -> NameSet<'t> {
    index.of(kinds().class).filter_map(|class| class.text_of(fields().name)).collect()
}

/// Whether a name is the one that a class expression around the place gives itself. It is known in that class alone, and the class
/// is listed under the name it is bound to, so that nothing else of the file is meant.
///
// port: src/extractors/plugins/javascript/block-scope.ts#ownClassNameAt@3fa0e2ae6f5e
fn is_own_class_name<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    if !index.class_expression_names().contains(name) {
        return false;
    }
    let (k, f) = (kinds(), fields());
    for scope in site.around().take_while(|scope| !scope.is(k.program)) {
        if scope.is(k.class) {
            if scope.text_of(f.name) == Some(name) {
                return !scope.parent().is_some_and(|parent| parent.is(k.variable_declarator) && parent.text_of(f.name) == Some(name));
            }
        } else if is_block(scope) {
            if every_name_in(index, scope).contains(name) {
                return false;
            }
        } else if is_boundary(scope) && (parameters_of(index, scope).contains(name) || vars_of(index, scope, true).contains(name)) {
            return false;
        }
    }
    false
}

/// Whether the function's own bindings hold the name of a call: a bare one, or the head of a chain where that hides a parameter.
/// A call through `.call` or `.apply` runs the value that any function around it was handed.
///
// port: src/extractors/plugins/javascript/block-scope.ts#boundAtSite@1ec8a3d4bb41
pub fn bound_at_site<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    if let Some((head, _)) = name.split_once('.') {
        let head = head.strip_suffix(['?', '!']).unwrap_or(head);
        return is_name(head) && is_parameter_shadowed(index, site, head);
    }
    (bound_in_function_at(index, site, name) && !is_loaded_at(index, site, name))
        || (verb_callee(site).is_some() && parameter_around(index, site, name))
        || is_own_class_name(index, site, name)
}

/// Where the nearest binding of a name is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BindingScope {
    /// Below the top of the module.
    Inner,
    /// The module's own.
    Module,
    None,
}

/// Where the nearest binding of a name is at a place. With `stop` the search ends before that node, and the module is not asked.
///
// port: src/extractors/plugins/javascript/block-scope.ts#bindingScopeAt@263557025c5f
pub fn binding_scope_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str, stop: Option<Node<'t>>) -> BindingScope {
    for scope in site.around().take_while(|scope| Some(*scope) != stop) {
        if scope.is(kinds().program) {
            return if top_level_names(index, scope).contains(name) { BindingScope::Module } else { BindingScope::None };
        }
        let is_bound = if is_block(scope) {
            declared_in(index, scope).contains(name)
        } else if is_head(scope) {
            head_binds(index, scope, name)
        } else {
            is_boundary(scope) && (vars_of(index, scope, false).contains(name) || parameters_of(index, scope).contains(name))
        };
        if is_bound {
            return BindingScope::Inner;
        }
    }
    BindingScope::None
}

/// What a member of `exports` or `module.exports` (`object`) is at a place: nothing where the call is no export of the file, else
/// the local name that is exported as it, where the file says one.
///
/// Where nothing binds `object` it is the file's own. Where it is a parameter of the function around a module in a bundle, it is
/// that module's, and only a function that the wrapper declares and exports under its own name is answered.
///
// port: src/extractors/plugins/javascript/block-scope.ts#ownExportAt@dcd11ea8bf1f
pub fn own_export_at<'t>(index: &Index<'t>, site: Node<'t>, object: &str, member: &str) -> Option<ExportedName<'t>> {
    let export = |local: Option<&'t str>| ExportedName { name: member.to_string().into(), local: local.map(Text::Borrowed) };
    for scope in site.around() {
        if scope.is(kinds().program) {
            if top_level_names(index, scope).contains(object) {
                return None;
            }
            return Some(export(index.stated_exports().get(member).copied().flatten().filter(|local| !local.is_empty())));
        }
        let is_bound = if is_block(scope) {
            declared_in(index, scope).contains(object)
        } else if is_head(scope) {
            head_binds(index, scope, object)
        } else if is_boundary(scope) {
            if !vars_of(index, scope, false).contains(object) && parameters_of(index, scope).contains(object) {
                return wrapper_exports(index, scope).iter().find(|name| **name == member).map(|name| export(Some(*name)));
            }
            vars_of(index, scope, false).contains(object)
        } else {
            false
        };
        if is_bound {
            return None;
        }
    }
    None
}

/// The local name that each export of a CommonJS module is given by the statements of its top and their blocks. Nothing for one
/// that is given another value, or two names.
///
// port: src/extractors/plugins/javascript/block-scope.ts#statedExports@99425eb6f058
pub fn stated_exports<'t>(index: &Index<'t>) -> LookupMap<&'t str, Option<&'t str>> {
    static HOLDERS: LazyLock<Vec<u16>> =
        LazyLock::new(|| kinds_where(|name| ["_statement", "_declaration", "_block", "_clause"].into_iter().any(|end| name.ends_with(end))));
    let k = kinds();
    let mut stated = LookupMap::new();
    let mut walk = index.tree.root().and_below();
    walk.next();
    while let Some(node) = walk.next() {
        if node.is(k.assignment_expression) {
            state_exports(node, &mut stated);
        }
        let is_holder = node.is_one_of(&HOLDERS) || node.is_one_of(&[k.sequence_expression, k.variable_declarator]);
        if !is_holder || is_boundary(node) {
            walk.pass(node);
        }
    }
    stated
}

/// What one assignment exports.
fn state_exports<'t>(assignment: Node<'t>, stated: &mut LookupMap<&'t str, Option<&'t str>>) {
    let (k, f) = (kinds(), fields());
    let mut state = |name: &'t str, value: Option<Node<'t>>| {
        // `exports.kickOff = void 0;` holds the place for the assignment below it.
        if value.is_some_and(|value| js_regex!(r"^(?:void\s+0|undefined|null)$").test(value.text())) {
            return;
        }
        let local = value.filter(|value| value.is_one_of(&[k.identifier, k.shorthand_property_identifier])).map(Node::text);
        let known = stated.get(name).copied();
        stated.insert(name, if known.is_none_or(|known| known == local) { local } else { None });
    };
    let mut targets = Vec::new();
    let mut value = Some(assignment);
    while let Some(link) = value.filter(|value| value.is(k.assignment_expression)) {
        targets.push(link.child(f.left));
        value = link.child(f.right);
    }
    for target in targets.into_iter().flatten() {
        let path = without_space(target.text());
        if let Some(member) = exported_member(&path) {
            // A name has no white space in it, so it stands in the text as it is.
            state(&target.text()[target.text().len() - member.len()..], value);
        } else if path == "module.exports" {
            for part in value.filter(|value| value.is(k.object)).into_iter().flat_map(Node::named_children) {
                if part.is(k.shorthand_property_identifier) {
                    state(part.text(), Some(part));
                } else if part.is(k.pair) {
                    state(without_quotes(part.text_of(f.key).unwrap_or_default()), part.child(f.value));
                } else if part.is(k.method_definition) {
                    state(part.text_of(f.name).unwrap_or_default(), None);
                }
            }
        }
    }
}

/// `kickOff` of `exports.kickOff` and `module.exports.kickOff`, a path without white space.
pub fn exported_member(path: &str) -> Option<&str> {
    js_regex!(r"^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$").first_group(path)
}

/// A key without the quotes around it: `replace(/^(["'])(.*)\1$/s, "$2")`.
fn without_quotes(key: &str) -> &str {
    let is_quoted = key.len() > 1 && ['"', '\''].into_iter().any(|quote| key.starts_with(quote) && key.ends_with(quote));
    if is_quoted {
        unquoted(key)
    } else {
        key
    }
}

/// The functions that a wrapper at the top of a module declares and exports under their own names.
///
// port: src/extractors/plugins/javascript/block-scope.ts#wrapperExports@d144937af6e3
fn wrapper_exports<'t>(index: &Index<'t>, function: Node<'t>) -> Rc<Vec<&'t str>> {
    let (k, f) = (kinds(), fields());
    index.scopes().wrapper_exports.of(function, || {
        if !is_function_expression(function) || enclosing_function_node(function).is_some() {
            return Vec::new();
        }
        let declared = declared_functions(index, function);
        let exported = |statement: Node<'t>| {
            let set = statement.named_child(0).filter(|set| statement.is(k.expression_statement) && set.is(k.assignment_expression))?;
            let (left, right) = (set.child_of(f.left, k.member_expression)?, set.child_of(f.right, k.identifier)?);
            let is_export = matches!(left.text_of(f.object), Some("exports" | "module.exports"));
            left.text_of(f.property).filter(|name| is_export && *name == right.text() && declared.contains(name))
        };
        function.child(f.body).into_iter().flat_map(Node::named_children).filter_map(exported).collect()
    })
}

/// Whether a name is a binding of the module itself: none below the top holds it.
///
// port: src/extractors/plugins/javascript/block-scope.ts#moduleBindingAt@2b9e72e69e9f
pub fn module_binding_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    binding_scope_at(index, site, name, None) == BindingScope::Module
}

/// Whether a binding below the top hides a name: a call through it is one on that binding. A module that the function loads
/// itself is an import there, as one at the top is.
///
// port: src/extractors/plugins/javascript/block-scope.ts#reboundBelowModuleAt@03280e5e74f7
pub fn rebound_below_module_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    binding_scope_at(index, site, name, None) == BindingScope::Inner && !is_loaded_at(index, site, name)
}

/// All the names that the statements of a block bind: variables, functions and classes.
///
// port: src/extractors/plugins/javascript/block-scope.ts#everyNameIn@eaf57cf9093c
fn every_name_in<'t>(index: &Index<'t>, block: Node<'t>) -> Rc<NameSet<'t>> {
    index.scopes().every_name.of(block, || {
        let names = block_statements(block).into_iter().flat_map(|statement| statement_names(index, statement, true));
        names.collect()
    })
}

/// Whether any scope below the top binds a name, a function or one that a variable holds too: it is never the module's then.
///
// port: src/extractors/plugins/javascript/block-scope.ts#boundBelowModuleAt@0445b90fd143
pub fn bound_below_module_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    site.around().take_while(|scope| !scope.is(kinds().program)).any(|scope| {
        if is_block(scope) {
            every_name_in(index, scope).contains(name)
        } else if is_head(scope) {
            head_binds(index, scope, name)
        } else {
            is_boundary(scope) && (parameters_of(index, scope).contains(name) || vars_of(index, scope, true).contains(name))
        }
    })
}

/// The functions that blocks in a function's body declare, by that function. Few functions hold any.
///
// port: src/extractors/plugins/javascript/block-scope.ts#blockFunctionNames@ab051fedb058
pub fn block_functions<'t>(index: &Index<'t>) -> LookupMap<usize, Vec<&'t str>> {
    let mut of_function: LookupMap<usize, Vec<&'t str>> = LookupMap::new();
    for declaration in index.tree.nodes().filter(|node| is_function_declaration(*node)) {
        let (Some(name), Some(owner)) = (declaration.text_of(fields().name), declaration.around().find(|node| is_boundary(*node))) else { continue };
        let is_body = declaration.parent().is_some_and(|block| block.is(kinds().statement_block) && block.parent() == Some(owner));
        if !is_body {
            of_function.entry(owner.index()).or_default().push(name);
        }
    }
    of_function
}

/// The declaration of each name that the statements of a scope declare, or for a function its `var`s. Nothing for a name that two
/// of them do.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declarationsOf@fa37068b8949
fn declarations_of<'t>(index: &Index<'t>, scope: Node<'t>, of_function: bool) -> Rc<LookupMap<&'t str, Option<Node<'t>>>> {
    static DECLARATIONS: LazyLock<Vec<u16>> = LazyLock::new(|| kinds_where(|name| name.ends_with("_declaration")));
    let k = kinds();
    index.scopes().declarations.of(scope, || {
        let mut declarations: LookupMap<&'t str, Option<Node<'t>>> = LookupMap::new();
        let mut declare = |name: &'t str, declaration: Node<'t>| {
            let is_new = !declarations.contains_key(name);
            declarations.insert(name, is_new.then_some(declaration));
        };
        let mut unclear = Vec::new();
        let mut bind = |declarator: Node<'t>, declare: &mut dyn FnMut(&'t str, Node<'t>)| {
            // Another name for a function of the file stands for a declaration elsewhere.
            if let Some(alias) = published_alias(index, declarator) {
                unclear.push(alias);
                return;
            }
            let mut names = pattern_names(declarator.child(fields().name));
            names.sort_unstable();
            names.dedup();
            names.into_iter().for_each(|name| declare(name, declarator));
        };
        if of_function {
            declarators_of(scope, true).for_each(|declarator| bind(declarator, &mut declare));
            // Whether a function that a block declares is the block's or the whole function's depends on the kind of script.
            unclear.extend(index.block_functions().get(&scope.index()).into_iter().flatten());
        } else {
            for statement in statements(scope, &[k.export_statement, k.switch_case, k.switch_default]) {
                if declares_variables(statement) {
                    declarators(statement).for_each(|declarator| bind(declarator, &mut declare));
                } else if let Some(name) = statement.text_of(fields().name).filter(|_| statement.is_one_of(&DECLARATIONS)) {
                    declare(name, statement);
                }
            }
        }
        for name in unclear {
            declarations.insert(name, None);
        }
        declarations
    })
}

/// The one declaration that a name means at a place, of the nearest scope that binds it. Nothing where that is a parameter, the
/// head of a loop or of a `catch`, or a name that the scope declares twice.
///
// port: src/extractors/plugins/javascript/block-scope.ts#declarationAt@b6aa9274077a
pub fn declaration_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Node<'t>> {
    static DECLARATIONS: LazyLock<Vec<u16>> =
        LazyLock::new(|| kinds_where(|name| name == "class" || name.ends_with("_declaration") || name.ends_with("_declarator")));
    binding_at(index, site, name).filter(|bound| bound.is_one_of(&DECLARATIONS))
}

/// The node that binds a name at a place: as `declaration_at`, or the parameters, the head or the function with this name.
/// Nothing either for a parameter that stands for a module or for the property it is taken from, as a function of that name
/// elsewhere may be what it holds.
///
// port: src/extractors/plugins/javascript/block-scope.ts#bindingAt@396f0aaba383
pub fn binding_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Node<'t>> {
    nearest_binding(index, site, name).flatten()
}

/// The same, with nothing at all where no scope around the place binds the name: an import does, or nothing in the file.
///
// port: src/extractors/plugins/javascript/block-scope.ts#nearestBinding@7c1156372731
pub fn nearest_binding<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Option<Node<'t>>> {
    let (k, f) = (kinds(), fields());
    for scope in site.around() {
        if is_block(scope) || scope.is(k.program) {
            if let Some(found) = declarations_of(index, scope, false).get(name) {
                return Some(*found);
            }
        } else if is_head(scope) {
            if head_binds(index, scope, name) {
                let part = if scope.is(k.for_statement) {
                    f.initializer
                } else if scope.is(k.catch_clause) {
                    f.parameter
                } else {
                    f.left
                };
                return Some(scope.child(part));
            }
        } else if is_boundary(scope) {
            if let Some(found) = declarations_of(index, scope, true).get(name) {
                return Some(*found);
            }
            if parameters_of(index, scope).contains(name) {
                return Some(if is_injected(scope) || is_shorthand_parameter(scope, name) { None } else { parameter_list(scope) });
            }
            if scope.is_one_of(&[k.function_expression, k.generator_function]) && scope.text_of(f.name) == Some(name) {
                return Some(Some(scope));
            }
        } else if scope.is(k.class) && scope.text_of(f.name) == Some(name) {
            return Some(Some(scope));
        }
    }
    None
}

/// Whether an object literal has a member with this key: a pair, a method or a name alone.
///
// port: src/extractors/plugins/javascript/block-scope.ts#objectHasKey@8f93e3583879
fn has_key(value: Option<Node>, key: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let object = value.and_then(untyped).filter(|value| value.is(k.object));
    object.is_some_and(|object| {
        object.named_children().any(|member| {
            if member.is(k.shorthand_property_identifier) {
                return member.text() == key;
            }
            let written = member.child(f.key).or_else(|| member.child(f.name)).filter(|_| member.is_one_of(&[k.pair, k.method_definition]));
            written.is_some_and(|written| key_word(written) == key)
        })
    })
}

/// The first declarator of each name among the statements right in a block.
///
// port: src/extractors/plugins/javascript/block-scope.ts#firstDeclaratorsIn@74db6988f3ea
fn first_declarators_in<'t>(index: &Index<'t>, block: Node<'t>) -> Rc<LookupMap<&'t str, Node<'t>>> {
    index.scopes().first_declarators.of(block, || {
        let mut first = LookupMap::new();
        for declarator in block.named_children().filter(|statement| declares_variables(*statement)).flat_map(declarators) {
            if let Some(name) = declarator.text_of(fields().name) {
                first.entry(name).or_insert(declarator);
            }
        }
        first
    })
}

/// Whether the nearest binding of `head` below the module is a variable with an object literal that has this key: the call of it
/// is one on that object's own member.
///
// port: src/extractors/plugins/javascript/block-scope.ts#ownMemberObjectAt@d6c255a74d6f
pub fn own_member_object_at<'t>(index: &Index<'t>, site: Node<'t>, head: &str, key: &str) -> bool {
    let f = fields();
    for scope in site.around().take_while(|scope| !scope.is(kinds().program)) {
        if is_block(scope) {
            if declared_in(index, scope).contains(head) {
                return first_declarators_in(index, scope).get(head).is_some_and(|declarator| has_key(declarator.child(f.value), key));
            }
        } else if is_head(scope) {
            if head_binds(index, scope, head) {
                return false;
            }
        } else if is_boundary(scope) && (vars_of(index, scope, false).contains(head) || parameters_of(index, scope).contains(head)) {
            return false;
        }
    }
    false
}

/// The names that the top of a program declares, exports or imports.
///
// port: src/extractors/plugins/javascript/block-scope.ts#topLevelNames@1b48f640f6f4
fn top_level_names<'t>(index: &Index<'t>, program: Node<'t>) -> Rc<NameSet<'t>> {
    let (k, f) = (kinds(), fields());
    index.scopes().top_level.of(program, || {
        let names = block_statements(program).into_iter().flat_map(|statement| -> Vec<&'t str> {
            if statement.is(k.export_statement) {
                let declaration = statement.child(f.declaration).filter(|declaration| declares_variables(*declaration));
                declaration.map_or_else(Vec::new, |declaration| declarator_names(index, declaration, false))
            } else if statement.is(k.import_statement) {
                let clause = statement.named_children().find(|child| child.is(k.import_clause));
                clause.into_iter().flat_map(Node::and_below).filter(|node| node.is(k.identifier)).map(Node::text).collect()
            } else {
                statement_names(index, statement, false)
            }
        });
        names.collect()
    })
}

/// Whether a parameter of a function around the place binds a name.
///
// port: src/extractors/plugins/javascript/block-scope.ts#boundByParameterAt@d91846e1fec2
pub fn bound_by_parameter_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    let scopes = site.around().take_while(|scope| !scope.is(kinds().program));
    scopes.filter(|scope| is_boundary(*scope)).any(|function| parameters_of(index, function).contains(name))
}

/// Whether a scope between the place and this one binds a name again.
///
// port: src/extractors/plugins/javascript/block-scope.ts#reboundBefore@a6c8b722af1c
pub fn rebound_before<'t>(index: &Index<'t>, site: Node<'t>, name: &str, scope: Node<'t>) -> bool {
    binding_scope_at(index, site, name, Some(scope)) == BindingScope::Inner
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    /// The nodes with this text, in their order.
    fn sites<'t>(index: &Index<'t>, name: &str) -> Vec<Node<'t>> {
        index.tree.nodes().filter(|node| node.text() == name && node.children().next().is_none()).collect()
    }

    /// Where each mention of a name has its binding.
    fn drawn(text: &str, name: &str) -> String {
        with_tree(text, |index| {
            let sign = |site| match binding_scope_at(index, site, name, None) {
                BindingScope::Inner => 'i',
                BindingScope::Module => 'm',
                BindingScope::None => '-',
            };
            sites(index, name).into_iter().map(sign).collect()
        })
    }

    #[test]
    fn the_first_declarator_of_a_name_says_what_its_object_has() {
        for (text, expected) in [
            ("function play() { const club = { win() {} }; club.win(); }", true),
            ("function play() { const club = { win() {} }; { const club = {}; club.win(); } }", false),
            ("function play() { const cup = {}, club = { win() {} }; if (cup) { club.win(); } }", true),
            ("function play() { var club = {}; var club = { win() {} }; club.win(); }", false),
            ("function play(club) { club.win(); }", false),
            ("const club = { win() {} }; club.win();", false),
        ] {
            let is_own = with_tree(text, |index| {
                let call = index.of(kinds().call_expression).next().expect("there is one");
                own_member_object_at(index, call, "club", "win")
            });
            assert_eq!(is_own, expected, "{text}");
        }
    }

    #[test]
    fn a_name_is_bound_inside_or_in_the_module() {
        for (text, expected) in [
            ("import { club } from './club'; club();", "mm"),
            ("const club = 1; function kick() { club(); }", "mm"),
            ("function kick(club) { club(); } club();", "ii-"),
            ("function kick() { { let club; club(); } club(); }", "ii-"),
            ("function kick() { if (a) { var club; } club(); }", "ii"),
            ("for (const club of clubs) { club(); } club;", "ii-"),
            ("try {} catch (club) { club(); }", "ii"),
            ("function kick() { return () => club(); let club; }", "ii"),
            ("const kick = club => club();", "ii"),
            ("function kick({ a: club, ...rest }) { club(rest.club); }", "iii"),
        ] {
            assert_eq!(drawn(text, "club"), expected, "{text}");
        }
    }

    #[test]
    fn the_nearest_declaration_of_a_name_is_found() {
        let text = "const club = 1; function kick(goal) { const club = 2; { club; } goal; ball; }";
        with_tree(text, |index| {
            let used = sites(index, "club")[2];
            assert_eq!(declaration_at(index, used, "club").map(Node::text), Some("club = 2"));
            assert_eq!(nearest_binding(index, used, "club").flatten().map(Node::text), Some("club = 2"));
            assert_eq!(binding_at(index, sites(index, "goal")[1], "goal").map(Node::text), Some("(goal)"));
            assert!(declaration_at(index, sites(index, "goal")[1], "goal").is_none() && nearest_binding(index, sites(index, "ball")[0], "ball").is_none());
            assert!(bound_in_function_at(index, used, "club") && bound_by_parameter_at(index, used, "goal") && !parameter_around(index, used, "club"));
        });
    }

    #[test]
    fn a_module_that_is_loaded_inside_a_function_is_no_other_value() {
        with_tree("function kick() { const club = require('./club'); club(); }", |index| {
            let used = sites(index, "club")[1];
            assert!(bound_in_function_at(index, used, "club") && !bound_at_site(index, used, "club") && !rebound_below_module_at(index, used, "club"));
        });
        with_tree("function kick() { const club = find(); club(); }", |index| assert!(rebound_below_module_at(index, sites(index, "club")[1], "club")));
    }

    #[test]
    fn a_member_of_the_exports_has_its_local_name() {
        let read = |text: &str, object: &str| {
            with_tree(text, |index| {
                let site = index.tree.nodes().filter(|node| node.is(kinds().member_expression)).last().expect("there is a member");
                own_export_at(index, site, object, "kick").map(|export| export.local.map(Text::into_owned))
            })
        };
        assert_eq!(read("function begin() {} exports.kick = begin; run(exports.kick);", "exports"), Some(Some("begin".into())));
        assert_eq!(read("exports.kick = void 0; exports.kick = begin; run(exports.kick);", "exports"), Some(Some("begin".into())));
        assert_eq!(read("module.exports = { kick }; run(exports.kick);", "exports"), Some(Some("kick".into())));
        assert_eq!(read("exports.kick = begin; exports.kick = end; run(exports.kick);", "exports"), Some(None));
        assert_eq!(read("const exports = {}; run(exports.kick);", "exports"), None);
        assert_eq!(
            read("define(function (require, exports) { exports.kick = kick; function kick() {} run(exports.kick); });", "exports"),
            Some(Some("kick".into()))
        );
    }

    #[test]
    fn a_class_expression_binds_its_name_inside_itself() {
        with_tree("const a = class Club { kick() { Club.kick(); } }; Club;", |index| {
            let used = sites(index, "Club");
            assert!(bound_at_site(index, used[1], "Club") && !bound_at_site(index, used[2], "Club"));
        });
    }

    #[test]
    fn patterns_and_functions_bind_their_names() {
        with_tree("const { a, b: { c }, d = 1, ...e } = x, [f, [g]] = y;", |index| {
            let names: Vec<_> =
                index.tree.nodes().filter(|node| node.is(kinds().variable_declarator)).map(|node| pattern_names(node.child(fields().name))).collect();
            assert_eq!(names, [vec!["a", "c", "d", "e"], vec!["f", "g"]]);
        });
        with_tree("function kick() { var a = 1; for (var b;;) { let c; } var d = () => { var e; }; function f() {} }", |index| {
            let function = index.tree.root().named_children().next().expect("there is a function");
            let held = |names: &NameSet| ["a", "b", "c", "d", "e", "f"].into_iter().filter(|name| names.contains(name)).collect::<String>();
            assert_eq!((held(&vars_of(index, function, false)), held(&vars_of(index, function, true))), ("ab".into(), "abd".into()));
            let functions = closure_function_names(index, function);
            assert!(functions.contains("f") && !functions.contains("d"));
        });
        let loads = |text: &str| with_tree(text, |index| closure_function_names(index, first(index, kinds().function_expression)).contains("club"));
        assert!(
            loads("run(function () { var club = require('./club'); });")
                && !loads("run(function () { var club = require('./club'); club = 1; var club = 2; });")
        );
        assert!(!loads("define('club', [], function (require) { var club = require('./club'); });"));
    }

    #[test]
    fn deep_blocks_need_no_deep_stack() {
        let text = format!("let club; {}club{}", "{".repeat(20_000), "}".repeat(20_000));
        with_tree(&text, |index| assert!(module_binding_at(index, sites(index, "club")[1], "club")));
        let text = format!("const {}club{} = 1;", "[".repeat(20_000), "]".repeat(20_000));
        assert_eq!(drawn(&text, "club"), "m");
    }
}
