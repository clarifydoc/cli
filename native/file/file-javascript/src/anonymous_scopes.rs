//! Functions that only the body of a function without a name knows.

use std::cell::RefCell;

use file_tree::Node;
use lookup::LookupMap;

use crate::block_scope::{binding_scope_at, parameters_of, span_of, BindingScope};
use crate::iife_locals::anonymous_function;
use crate::index::Index;
use crate::per_node::PerNode;
use crate::records::Span;
use crate::syntax::{fields, kinds, Steps};

/// What the bodies of the functions without a name read as values, and which of these names they hand on.
#[derive(Default)]
pub struct Bodies<'t> {
    uses: PerNode<LookupMap<&'t str, Vec<Node<'t>>>>,
    /// By the body and the name. A bundle declares one name dozens of times.
    handed: RefCell<LookupMap<(usize, String), bool>>,
}

/// The function without a name whose body declares a function, and is all that knows its name. Nothing where that body reads
/// the name as a value (`return lap`, `{ lap: lap }`, `register(lap)`), for what gets it may be reached from outside, and
/// nothing for one declared in a function with a name, in a method or at the top: its lines say where it belongs.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#anonymousHolder@678a1a2a477d
pub fn anonymous_holder<'t>(index: &Index<'t>, declaration: Node<'t>, name: &str) -> Option<Span> {
    let scope = anonymous_function(declaration)?;
    (!hands_on(index, scope.child(fields().body)?, name, wrapper(scope))).then(|| span_of(index, scope))
}

/// An arrow function that stands as an argument of a call, as a bundle wraps a module: `load((exports) => { … })`. Its
/// functions go to the rest of the file as values and never by their names, so a mention alone hands none of them on.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#wrapperOf@eafe2b99931e
fn wrapper(scope: Node<'_>) -> Option<Node<'_>> {
    let around = scope.around().find(|node| !node.is(kinds().parenthesized_expression))?;
    (scope.is(kinds().arrow_function) && around.is(kinds().arguments)).then_some(scope)
}

/// What a value goes through unchanged.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#TRANSPARENT@f4fc7abdc4b1
fn is_transparent(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.parenthesized_expression, k.object, k.array, k.spread_element, k.sequence_expression, k.as_expression, k.non_null_expression])
}

/// The first name of a chain of members, or `this`.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#headOf@022a695692a0
fn head_of(node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let mut node = node;
    while node.is_one_of(&[k.member_expression, k.subscript_expression, k.parenthesized_expression]) {
        node = node.child(fields().object).or_else(|| node.named_child(0))?;
    }
    node.is_one_of(&[k.identifier, k.this]).then_some(node)
}

/// Whether a name stands for something outside a wrapper: `this`, and what the wrapper neither declares nor has as a parameter.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#outsideWrapper@8ca504e11cd9
fn is_outside<'t>(index: &Index<'t>, head: Node<'t>, wrapper: Node<'t>) -> bool {
    head.is(kinds().this)
        || (binding_scope_at(index, head, head.text(), Some(wrapper)) != BindingScope::Inner && !parameters_of(index, wrapper).contains(head.text()))
}

/// Whether a text is a member `exports` or `default` of a name, or goes on from it: `module.exports = lap`.
fn is_module_slot(left: &str) -> bool {
    let is_part = |c: char| model::is_word(c) || c == '$';
    let rest = left.trim_start_matches(is_part);
    let member = rest.strip_prefix('?').unwrap_or(rest).strip_prefix('.').filter(|_| rest.len() < left.len());
    let behind = member.and_then(|member| member.strip_prefix("exports").or_else(|| member.strip_prefix("default")));
    behind.is_some_and(|behind| !behind.starts_with(is_part))
}

/// Whether what is read at a place leaves a wrapper by its name: it is returned, stored in something outside or in a member of
/// a parameter that the caller reads, or it stands beside such a name in the arguments of a call. What goes to the slots of a
/// module (`module.exports = lap`) and to a getter is handed on as a value, and its name is not.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#handsOut@5c1c9b60ef88
fn hands_out<'t>(index: &Index<'t>, site: Node<'t>, wrapper: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let mut node = site;
    for around in site.around().take_while(|around| *around != wrapper) {
        let is = |field| around.child(field) == Some(node);
        let goes_on = match around.kind() {
            _ if is_transparent(around) => true,
            kind if kind == k.pair => is(f.value),
            kind if kind == k.ternary_expression => !is(f.condition),
            kind if kind == k.binary_expression => matches!(around.text_of(f.operator), Some("||" | "&&" | "??")),
            kind if kind == k.arrow_function => is(f.body),
            kind if kind == k.return_statement => return true,
            kind if kind == k.assignment_expression => {
                let Some(left) = around.child(f.left).filter(|_| is(f.right)) else { return false };
                return head_of(left).is_some_and(|head| {
                    if head.is(k.identifier) && parameters_of(index, wrapper).contains(head.text()) {
                        return head.text() != "exports" && !is_module_slot(left.text());
                    }
                    is_outside(index, head, wrapper)
                });
            }
            kind if kind == k.arguments => {
                let is_call = around.parent().is_some_and(|call| call.is(k.call_expression));
                let mut beside = around.named_children().filter(|argument| *argument != node && argument.is(k.identifier));
                return is_call && beside.any(|argument| is_outside(index, argument, wrapper));
            }
            _ => false,
        };
        if !goes_on {
            return false;
        }
        node = around;
    }
    false
}

/// Whether a body reads a name as a value where nothing in the body hides it, and for a wrapper where it leaves by its name.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#handedOn@5db631ffcba6
fn hands_on<'t>(index: &Index<'t>, body: Node<'t>, name: &str, wrapper: Option<Node<'t>>) -> bool {
    let key = (body.index(), name.to_string());
    if let Some(known) = index.bodies().handed.borrow().get(&key) {
        return *known;
    }
    let uses = index.bodies().uses.of(body, || value_reads(body));
    let is_read = |site: &Node<'t>| {
        binding_scope_at(index, *site, name, Some(body)) != BindingScope::Inner && wrapper.is_none_or(|wrapper| hands_out(index, *site, wrapper))
    };
    let answer = uses.get(name).is_some_and(|sites| sites.iter().any(is_read));
    index.bodies().handed.borrow_mut().insert(key, answer);
    answer
}

/// The names that a body reads as values, with the places.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#collectUses@ac10cea8bb55
fn value_reads<'t>(body: Node<'t>) -> LookupMap<&'t str, Vec<Node<'t>>> {
    let k = kinds();
    let mut reads: LookupMap<&str, Vec<Node>> = LookupMap::new();
    let is_read = |node: &Node| node.is(k.shorthand_property_identifier) || (node.is(k.identifier) && !is_naming(*node));
    for node in body.and_below().filter(is_read) {
        reads.entry(node.text()).or_default().push(node);
    }
    reads
}

/// Whether a name is a callee, a parameter, a label, or what is declared or assigned.
///
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#isNaming@1469aee529fb
fn is_naming(node: Node) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(parent) = node.parent() else { return true };
    let field = match parent.kind() {
        kind if kind == k.call_expression => f.function,
        kind if kind == k.arrow_function => f.parameter,
        kind if kind == k.pair_pattern => f.value,
        _ if parent.is_one_of(&[k.assignment_expression, k.augmented_assignment_expression, k.assignment_pattern, k.object_assignment_pattern]) => f.left,
        _ if parent.is_one_of(&[k.required_parameter, k.optional_parameter]) => f.pattern,
        _ if parent.is_one_of(&[
            k.variable_declarator,
            k.function_declaration,
            k.generator_function_declaration,
            k.function_expression,
            k.generator_function,
            k.class_declaration,
            k.class,
            k.method_definition,
        ]) =>
        {
            f.name
        }
        _ => {
            return parent.is_one_of(&[
                k.update_expression,
                k.formal_parameters,
                k.rest_pattern,
                k.array_pattern,
                k.object_pattern,
                k.catch_clause,
                k.labeled_statement,
                k.import_specifier,
                k.namespace_import,
                k.import_clause,
            ])
        }
    };
    parent.child(field) == Some(node)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// Whether only the function around it knows the function `lap` of a text.
    fn is_held(text: &str) -> bool {
        with_tree(text, |index| {
            let declares =
                |node: &Node| node.is_one_of(&[kinds().function_declaration, kinds().variable_declarator]) && node.text_of(fields().name) == Some("lap");
            anonymous_holder(index, index.tree.nodes().find(declares).unwrap(), "lap").is_some()
        })
    }

    #[test]
    fn a_body_that_only_calls_it_holds_it() {
        assert!(is_held("define(function () { function lap() {} lap(); car.lap; lap = 1 })") && is_held("(() => { const lap = () => 1; lap() })()"));
        assert!(!is_held("define(function () { function lap() {} return { lap } })") && !is_held("define(function () { function lap() {} car.on(lap) })"));
        assert!(!is_held("function race() { function lap() {} }") && !is_held("function lap() {}"));
        assert!(is_held("define(function () { function lap() {} each((lap) => car.on(lap)) })"));
    }

    #[test]
    fn a_wrapper_gives_it_out_by_name_only() {
        for held in ["exports.default = lap", "o(car, { a: () => lap })", "car.exports = lap", "const x = lap", "lap ? 1 : 2", "let own; own = lap"] {
            assert!(is_held(&format!("load((car, exports) => {{ function lap() {{}} {held} }})")), "{held}");
        }
        for given in ["return { lap }", "window.lap = lap", "car.on = lap || 0", "this.lap = [lap]", "on(window, lap)", "car.exported = lap"] {
            assert!(!is_held(&format!("load((car, exports) => {{ function lap() {{}} {given} }})")), "{given}");
        }
    }
}
