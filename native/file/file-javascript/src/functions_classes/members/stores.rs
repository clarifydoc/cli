//! The class that a store is.

use file_tree::Node;
use js_regex::units;
use lookup::LookupSet;

use super::by_field::ByField;
use super::classes::known_field_values;
use super::MAX_NAMESPACE_DEPTH;
use crate::functions_classes::origins::{object_key_name, pinia_state_object, PiniaStore};
use crate::functions_classes::reader::extract_object_members;
use crate::index::Index;
use crate::name_binding::declared_field;
use crate::records::{Call, Class, Function, Text};
use crate::shared::node_helpers::unwrap_parenthesized;
use crate::syntax::{fields, kinds, Steps};
use crate::url_expr::render_url_expr;
use crate::wrapped_functions::{is_function_expression, wrapped_function};

/// What the binding of a store returns, as a class. The actions and getters of its options are the methods, and the texts that its state
/// begins with are what the fields hold (`${this.url}` in a request). Of a store that a function sets up, the methods are the functions
/// that this one returns. No module exports the type by its name.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.piniaStoreClass@4938e7a7ea05
pub(super) fn pinia_store_class<'t>(index: &Index<'t>, store: &PiniaStore<'t>, declarator: Node<'t>) -> Class<'t> {
    let mut methods = Vec::new();
    let mut values = ByField::default();
    if let Some(options) = store.options {
        for member in options.named_children() {
            add_option(index, member, &mut methods, &mut values);
        }
    } else if let Some(setup) = store.setup {
        methods = returned_functions(index, setup);
    }
    Class {
        name: store.class_name.clone(),
        methods,
        line: index.line(declarator),
        end_line: index.end_line(declarator),
        field_values: known_field_values(values),
        ..Class::default()
    }
}

/// Reads the actions, the getters or the state of a store.
fn add_option<'t>(index: &Index<'t>, member: Node<'t>, methods: &mut Vec<Function<'t>>, values: &mut ByField<'t, Text<'t>>) {
    let (k, f) = (kinds(), fields());
    let key = member.child(if member.is(k.pair) { f.key } else { f.name }).filter(|_| member.is_one_of(&[k.pair, k.method_definition]));
    match object_key_name(key).as_deref() {
        Some("actions" | "getters") => {
            if let Some(object) = member.child_of(f.value, k.object) {
                extract_object_members(index, None, object, methods, false, MAX_NAMESPACE_DEPTH, false);
            }
        }
        Some("state") => {
            for entry in pinia_state_object(member).into_iter().flat_map(Node::named_children).filter(|entry| entry.is(k.pair)) {
                let Some(field) = object_key_name(entry.child(f.key)).filter(|field| !field.is_empty()) else { continue };
                if let Some(value) = render_url_expr(index, entry.child(f.value)).filter(|value| units(value) <= 300) {
                    values.put(field, value);
                }
            }
        }
        _ => {}
    }
}

/// The functions that `return { load, fetchAll: loadClubs }` hands out of a set-up, each as a method that calls it.
fn returned_functions<'t>(index: &Index<'t>, setup: Node<'t>) -> Vec<Function<'t>> {
    let (k, f) = (kinds(), fields());
    let mut declared: LookupSet<&str> = LookupSet::new();
    let mut returned = None;
    for statement in setup.child_of(f.body, k.statement_block).into_iter().flat_map(Node::named_children) {
        if statement.is(k.function_declaration) {
            if let Some(name) = statement.text_of(f.name).filter(|name| !name.is_empty()) {
                declared.insert(name);
            }
        } else if statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            for declarator in statement.named_children().filter(|declarator| declarator.is(k.variable_declarator)) {
                let value = declarator.child(f.value).filter(|value| is_function_expression(*value) || wrapped_function(index, *value).is_some());
                if let Some(name) = declarator.child_of(f.name, k.identifier).filter(|_| value.is_some()) {
                    declared.insert(name.text());
                }
            }
        } else if statement.is(k.return_statement) {
            returned = statement.named_child(0).and_then(unwrap_parenthesized);
        }
    }
    let entries = returned.filter(|returned| returned.is(k.object)).into_iter().flat_map(Node::named_children);
    let methods = entries.filter_map(|entry| {
        let (key, held) = if entry.is(k.shorthand_property_identifier) {
            (entry.text().into(), entry)
        } else {
            (object_key_name(entry.child(f.key).filter(|_| entry.is(k.pair)))?, entry.child_of(f.value, k.identifier)?)
        };
        if key.is_empty() || !declared.contains(held.text()) {
            return None;
        }
        let line = index.line(entry);
        let mut call = Call { name: held.text().into(), line, column: Some(index.column(held)), ..Call::default() };
        declared_field(index, &mut call, held, held.text());
        Some(Function { name: key, calls: vec![call].into(), line, end_line: line, ..Function::default() })
    });
    methods.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    #[test]
    fn a_store_has_the_functions_that_its_set_up_returns() {
        let text = "const useClubs = defineStore('clubs', () => {\n  const load = async () => {}, size = 4;\n  function sign() {}\n  return {\n    load, sign, size, other };\n});";
        with_tree(text, |index| {
            let setup = first(index, kinds().arrow_function);
            let store = PiniaStore { binding: "useClubs", class_name: "ClubsStore".into(), options: None, setup: Some(setup) };
            let class = pinia_store_class(index, &store, first(index, kinds().variable_declarator));
            assert_eq!((&*class.name, class.line, class.end_line), ("ClubsStore", 1, 6));
            let methods: Vec<_> =
                class.methods.iter().map(|method| (&*method.name, method.line, method.calls.iter().map(|call| &*call.name).collect::<Vec<_>>())).collect();
            assert_eq!(methods, [("load", 5, vec!["load"]), ("sign", 5, vec!["sign"])]);
        });
    }

    #[test]
    fn a_set_up_that_returns_no_object_hands_out_nothing() {
        for text in ["() => { const load = () => 1; return load; }", "() => ({ load })", "() => { const load = () => 1; }"] {
            with_tree(text, |index| assert!(returned_functions(index, first(index, kinds().arrow_function)).is_empty(), "{text}"));
        }
    }
}
