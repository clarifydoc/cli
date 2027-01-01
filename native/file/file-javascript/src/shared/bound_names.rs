//! The names that a function binds: its parameters, what it declares, what it assigns. One of them that is handed on is a value,
//! and never a function of the project with that name.

use std::rc::Rc;

use file_tree::Node;
use lookup::LookupSet;

use crate::block_scope::{closure_function_names, NameSet};
use crate::index::{Index, Names};
use crate::syntax::{fields, kinds, Steps};

/// Functions and classes without a name of their own.
fn is_anonymous(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function, k.class])
}

/// What opens a scope: the calls in it are not those of what stands around it.
pub fn is_nested_scope(node: Node) -> bool {
    let k = kinds();
    is_anonymous(node) || node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration])
}

/// Whether the calls in such a scope are those of the function around it all the same: nothing gives it a name.
///
// port: src/extractors/shared/call-graph.ts#isAnonymousFnExpression@ea2fda8fdf5e
pub fn runs_for_the_outer(node: Node) -> bool {
    let parent = node.parent();
    if is_anonymous(node) {
        parent.is_none_or(|parent| !parent.is(kinds().variable_declarator))
    } else {
        parent.is_some_and(is_anonymous)
    }
}

/// Whether a node has parameters.
///
// port: src/extractors/shared/call-graph.ts#isFunctionLike@4a84baf7585e
fn takes_parameters(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[
        k.arrow_function,
        k.function_expression,
        k.generator_function,
        k.function_declaration,
        k.generator_function_declaration,
        k.method_definition,
        k.catch_clause,
    ])
}

/// Whether a node can bind names.
pub fn is_binding_site(node: Node) -> bool {
    let k = kinds();
    takes_parameters(node) || node.is_one_of(&[k.variable_declarator, k.assignment_expression, k.for_in_statement])
}

/// The parts of a node that hold the names it binds.
fn binding_parts<'t>(node: Node<'t>) -> [Option<Node<'t>>; 2] {
    let (k, f) = (kinds(), fields());
    if node.is(k.variable_declarator) {
        [node.child(f.name), None]
    } else if node.is_one_of(&[k.assignment_expression, k.for_in_statement]) {
        [node.child(f.left), None]
    } else if takes_parameters(node) {
        [node.child(f.parameter), node.child(f.parameters)]
    } else {
        [None, None]
    }
}

/// Adds the names that a node binds to a value, and to `functions` those that it binds to a function.
///
// port: src/extractors/shared/call-graph.ts#collectBoundNames@c0082533d7ec
pub fn collect_bound_names<'t>(node: Node<'t>, values: &mut NameSet<'t>, functions: Option<&mut NameSet<'t>>) {
    let f = fields();
    let [first, second] = binding_parts(node);
    if first.is_none() && second.is_none() {
        return;
    }
    let holds_function = !is_nested_scope(node) && node.child(f.value).or_else(|| node.child(f.right)).is_some_and(is_nested_scope);
    let into = if holds_function { functions } else { Some(values) };
    if let Some(into) = into {
        [first, second].into_iter().flatten().for_each(|part| collect_pattern_names(part, into));
    }
}

// port: src/extractors/shared/call-graph.ts#collectPatternNames@8fe59daa6505
fn collect_pattern_names<'t>(pattern: Node<'t>, into: &mut NameSet<'t>) {
    let (k, f) = (kinds(), fields());
    if pattern.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]) {
        into.insert(pattern.text());
    } else if pattern.is_one_of(&[k.formal_parameters, k.object_pattern, k.array_pattern, k.rest_pattern]) {
        pattern.named_children().for_each(|child| collect_pattern_names(child, into));
    } else {
        let part = if pattern.is_one_of(&[k.required_parameter, k.optional_parameter]) {
            f.pattern
        } else if pattern.is(k.pair_pattern) {
            f.value
        } else if pattern.is_one_of(&[k.assignment_pattern, k.object_assignment_pattern]) {
            f.left
        } else {
            return;
        };
        if let Some(part) = pattern.child(part) {
            collect_pattern_names(part, into);
        }
    }
}

/// What a scope makes of the names that a function in it calls.
pub struct EnclosingNames<'t> {
    /// What its own body binds to values, and to functions.
    values: NameSet<'t>,
    functions: NameSet<'t>,
    /// The functions that it declares.
    declared: Names<'t>,
}

/// The scopes around a place, the nearest one first.
pub struct Enclosing<'t>(Vec<Rc<EnclosingNames<'t>>>);

impl<'t> Enclosing<'t> {
    /// Those around the function of a body. Their parameters are added to `values`.
    pub fn around(index: &Index<'t>, body: Node<'t>, values: &mut NameSet<'t>) -> Self {
        let scopes = body.around().skip(1).filter(|scope| is_nested_scope(*scope));
        let names = scopes.map(|scope| {
            collect_bound_names(scope, values, None);
            index.enclosing_names().of(scope, || enclosing_names(index, scope))
        });
        Enclosing(names.collect())
    }

    /// Whether the nearest scope that knows a name binds it to a value.
    ///
    // port: src/extractors/shared/call-graph.ts#boundByEnclosing@7ef519038cab
    pub fn binds(&self, name: &str) -> bool {
        for scope in &self.0 {
            if scope.declared.contains(name) {
                return false;
            }
            if scope.values.contains(name) {
                return true;
            }
            if scope.functions.contains(name) {
                return false;
            }
        }
        false
    }
}

// port: src/extractors/shared/call-graph.ts#enclosingNames@0a6d43aa3274
fn enclosing_names<'t>(index: &Index<'t>, scope: Node<'t>) -> EnclosingNames<'t> {
    let mut names = EnclosingNames { values: LookupSet::new(), functions: LookupSet::new(), declared: closure_function_names(index, scope) };
    if takes_parameters(scope) {
        collect_locals(scope, &mut names);
    }
    names
}

/// The names that the body of a function binds, without those of the functions and classes in it.
///
// port: src/extractors/shared/call-graph.ts#collectLocalsOf@23936d327b2c
fn collect_locals<'t>(function: Node<'t>, names: &mut EnclosingNames<'t>) {
    let (k, f) = (kinds(), fields());
    let Some(body) = function.child(f.body) else { return };
    let mut walk = body.and_below();
    while let Some(node) = walk.next() {
        if !node.is_named() && node.index() != body.index() || is_nested_scope(node) || takes_parameters(node) {
            walk.pass(node);
            continue;
        }
        // `const save = wrap(() => …)` is a function of that name, and no value.
        let call = node.child(f.value).filter(|value| value.is_one_of(&[k.call_expression, k.new_expression]));
        let hands_function = call.and_then(|call| call.child(f.arguments)).is_some_and(|arguments| arguments.named_children().any(is_nested_scope));
        if !hands_function {
            collect_bound_names(node, &mut names.values, Some(&mut names.functions));
        }
    }
}
