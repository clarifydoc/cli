//! What a module reads while it loads.

use file_tree::Node;
use lookup::LookupMap;

use crate::block_scope::NameSet;
use crate::index::Index;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/load-time.ts#FUNCTIONS@2646a9b36945
fn is_function(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.function_expression, k.generator_function, k.arrow_function])
}

// port: src/extractors/plugins/javascript/load-time.ts#CLASSES@0c652a44b778
fn is_class(node: Node) -> bool {
    node.is_one_of(&[kinds().class_declaration, kinds().class, kinds().abstract_class_declaration])
}

/// Whether nothing in a node is read while the module runs: it names types.
///
// port: src/extractors/plugins/javascript/load-time.ts#TYPE_ONLY@226c42f521cf
fn is_of_types(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[
        k.import_statement,
        k.type_alias_declaration,
        k.interface_declaration,
        k.type_annotation,
        k.type_arguments,
        k.type_parameters,
        k.type_query,
        k.implements_clause,
        k.ambient_declaration,
    ])
}

/// Whether a function stands where it may run at once: it is called there, or it is handed to a call. Which calls run it is not
/// told apart: a wrong "late" would hide modules that load each other.
///
// port: src/extractors/plugins/javascript/load-time.ts#runsAtOnce@70ff7cc6bb2b
fn runs_at_once(function: Node) -> bool {
    let k = kinds();
    let mut outer = function;
    while let Some(brackets) = outer.parent().filter(|parent| parent.is(k.parenthesized_expression)) {
        outer = brackets;
    }
    let Some(parent) = outer.parent() else { return false };
    (parent.is(k.call_expression) && parent.child(fields().function) == Some(outer))
        || (parent.is(k.arguments) && parent.parent().is_some_and(|call| call.is_one_of(&[k.new_expression, k.call_expression])))
}

/// The children of a node that run when the code around it does.
///
// port: src/extractors/plugins/javascript/load-time.ts#SPEC@3ce5aad54a5d
// port: src/extractors/plugins/javascript/load-time.ts#FIELDS@31f9d651b35e
fn run_with<'t>(node: Node<'t>, onto: &mut Vec<Node<'t>>) {
    let (k, f) = (kinds(), fields());
    let name = || node.child(f.name);
    if is_of_types(node) || (is_function(node) && !runs_at_once(node)) {
        // Nothing.
    } else if node.is(k.method_definition) {
        // The decorators and a computed name run with the class, the rest when the method is called.
        let computed = name().filter(|name| name.is(k.computed_property_name));
        onto.extend(node.named_children().filter(|child| child.is(k.decorator) || Some(*child) == computed));
    } else if node.is_one_of(&[k.public_field_definition, k.field_definition]) {
        // The value of a static field is made with the class, that of another one with each instance.
        let is_static = node.children().any(|child| child.is_word("static"));
        onto.extend(node.named_children().filter(|child| if is_static { !child.is(k.type_annotation) } else { child.is(k.decorator) }));
    } else if is_class(node) {
        let name = name();
        onto.extend(node.named_children().filter(|child| Some(*child) != name));
    } else if let Some(name) = name().filter(|name| node.is(k.variable_declarator) && name.is(k.identifier)) {
        onto.extend(node.named_children().filter(|child| *child != name && !child.is(k.type_annotation)));
    } else {
        onto.extend(node.named_children());
    }
}

/// The functions, the classes and the objects that a statement of the module declares. An object is a set of functions: who
/// calls one of them reads the object.
///
// port: src/extractors/plugins/javascript/load-time.ts#declaredValue@d48a65795fa4
fn declared_values<'t>(statement: Node<'t>, mut add: impl FnMut(&'t str, Node<'t>)) {
    let (k, f) = (kinds(), fields());
    let declaration = if statement.is(k.export_statement) { statement.child(f.declaration).unwrap_or(statement) } else { statement };
    if is_function(declaration) || is_class(declaration) {
        if let Some(name) = declaration.text_of(f.name) {
            add(name, declaration);
        }
    } else if declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
        for declarator in declaration.named_children().filter(|child| child.is(k.variable_declarator)) {
            let value = declarator.child(f.value).filter(|value| is_function(*value) || is_class(*value) || value.is(k.object));
            if let (Some(value), Some(name)) = (value, declarator.child_of(f.name, k.identifier)) {
                add(name.text(), value);
            }
        }
    }
}

/// The names that a module reads while it loads: those outside the bodies of its functions, and all in the body of a function
/// or a class of the module whose name is read there. A nearer declaration of a name is not looked at, so the answer may say
/// too many.
///
// port: src/extractors/plugins/javascript/load-time.ts#jsLoadTimeNames@aa3eb8227b14
// port: src/extractors/shared/load-time-reads.ts#loadTimeNames@37dcd6c37fd4
pub fn load_time_names<'t>(index: &Index<'t>) -> NameSet<'t> {
    let root = index.tree.root();
    let k = kinds();
    let mut waiting: LookupMap<&str, Vec<Node>> = LookupMap::new();
    for statement in root.named_children() {
        declared_values(statement, |name, node| waiting.entry(name).or_default().push(node));
    }
    let mut names = NameSet::new();
    let mut bodies = Vec::new();
    let mut read = |node: Node<'t>, bodies: &mut Vec<Node<'t>>| {
        let is_name = node.is_one_of(&[k.identifier, k.shorthand_property_identifier]);
        if is_name && names.insert(node.text()) {
            bodies.append(&mut waiting.remove(node.text()).unwrap_or_default());
        }
        is_name
    };
    let mut open = vec![root];
    while let Some(node) = open.pop() {
        if !read(node, &mut bodies) {
            run_with(node, &mut open);
        }
    }
    while let Some(body) = bodies.pop() {
        for node in body.and_below() {
            read(node, &mut bodies);
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_name_in_a_body_is_read_when_the_body_runs() {
        for (text, name, is_read) in [
            ("function kick() { ball; }", "ball", false),
            ("function kick() { ball; } kick();", "ball", true),
            ("export const team = { kick() { ball; } }; function play() { team; } play();", "ball", true),
            ("(function () { ball; })()", "ball", true),
            ("register(() => ball)", "ball", true),
            ("const kick = () => ball", "ball", false),
            ("class Club { @ball kick() {} }", "ball", true),
            ("class Club { [ball]() { goal; } }", "ball", true),
            ("class Club { [ball]() { goal; } }", "goal", false),
            ("class Club { kick = ball }", "ball", false),
            ("class Club { static kick = ball }", "ball", true),
            ("class Club extends Ball {}", "Ball", true),
            ("class Club extends Ball {}", "Club", false),
            ("const ball: Goal = 1; let { goal } = club;", "ball", false),
            ("const { goal = ball } = club;", "ball", true),
            ("import ball from './ball'", "ball", false),
            ("const club = { ball }", "ball", true),
        ] {
            with_tree(text, |index| assert_eq!(load_time_names(index).contains(name), is_read, "{name} in {text}"));
        }
    }
}
