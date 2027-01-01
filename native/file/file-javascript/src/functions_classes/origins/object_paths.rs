//! The instances that an object of a module holds, by their paths.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Local;
use crate::server_listens::without_quotes;
use crate::syntax::{fields, kinds, Steps};
use crate::wrapped_functions::is_function_expression;

/// How many objects deep an instance is looked for.
const MOST_OBJECTS: usize = 4;

/// The instances of `const league = { clubs: { seats: new SeatPlan() } }`, and of an object that a function of the same file
/// returns for `const league = createLeague()`: `league.clubs.seats` is a `SeatPlan`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#objectPathTypes@39aaf06be399
pub fn object_path_types<'t>(index: &Index<'t>) -> Vec<Local<'t>> {
    let (k, f) = (kinds(), fields());
    let mut factories: LookupMap<&str, Node> = LookupMap::default();
    let mut values = Vec::new();
    for statement in index.tree.root().named_children() {
        let declaration = declaration_of(statement);
        if declaration.is(k.function_declaration) {
            let name = declaration.text_of(f.name).filter(|name| !name.is_empty());
            if let (Some(name), Some(object)) = (name, returned_object(declaration.child(f.body))) {
                factories.insert(name, object);
            }
        } else if declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            for declarator in declaration.named_children().filter(|child| child.is(k.variable_declarator)) {
                let (Some(name), Some(value)) = (declarator.child_of(f.name, k.identifier), declarator.child(f.value)) else { continue };
                if !is_function_expression(value) {
                    values.push((name.text(), value));
                } else if let Some(object) = returned_object(value.child(f.body)) {
                    factories.insert(name.text(), object);
                }
            }
        }
    }
    let mut found = Vec::new();
    for (name, value) in values {
        let object = if value.is(k.object) {
            Some(value)
        } else {
            value.child_of(f.function, k.identifier).filter(|_| value.is(k.call_expression)).and_then(|called| factories.get(called.text()).copied())
        };
        if let Some(object) = object {
            collect(name, object, 1, &mut found);
        }
    }
    found
}

/// What an `export` declares, or the statement itself.
fn declaration_of(statement: Node<'_>) -> Node<'_> {
    let k = kinds();
    let declared = statement.named_children().find(|child| statement.is(k.export_statement) && !child.is(k.comment));
    declared.unwrap_or(statement)
}

/// The object of a body that is one, or that has one `return` of its own with one.
fn returned_object(body: Option<Node<'_>>) -> Option<Node<'_>> {
    let k = kinds();
    let mut value = body?;
    while !value.is(k.object) {
        value = if value.is(k.parenthesized_expression) {
            value.named_child(0)?
        } else {
            let mut returns = value.named_children().filter(|child| value.is(k.statement_block) && child.is(k.return_statement));
            let first = returns.next().filter(|_| returns.next().is_none())?;
            first.named_child(0)?
        };
    }
    Some(value)
}

/// Adds the instances of an object. It calls itself for the objects in it, at most [`MOST_OBJECTS`] deep.
fn collect<'t>(path: &str, object: Node<'t>, depth: usize, found: &mut Vec<Local<'t>>) {
    let (k, f) = (kinds(), fields());
    for entry in object.named_children().filter(|entry| entry.is(k.pair)) {
        let (Some(key), Some(value)) = (entry.text_of(f.key).map(without_quotes).filter(|key| is_name(key)), entry.child(f.value)) else { continue };
        if value.is(k.new_expression) {
            let class = value.text_of(f.constructor).filter(|class| js_regex!(r"^[A-Z][\w$]*(?:\.[A-Z][\w$]*)*$").test(*class));
            found.extend(class.map(|class| Local { name: [path, ".", key].concat().into(), of: class.into(), ..Local::default() }));
        } else if value.is(k.object) && depth < MOST_OBJECTS {
            collect(&[path, ".", key].concat(), value, depth + 1, found);
        }
    }
}
