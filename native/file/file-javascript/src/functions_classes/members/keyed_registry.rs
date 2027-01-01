//! Handlers that are registered under a constant, and the functions that name it.

use std::cell::OnceCell;

use file_tree::Node;
use lookup::LookupSet;

use crate::functions_classes::origins::span_columns;
use crate::functions_classes::reader::parse_js_arrow_or_expr;
use crate::index::Index;
use crate::name_binding::declared_field;
use crate::records::{Call, Calls, Function, Text};
use crate::shared::call_graph::extract_calls;
use crate::syntax::{fields, kinds, Steps};

/// `handleThunks({ [SIGN_PLAYER]: createHandler('/players') })` and `const signPlayer = createThunk(SIGN_PLAYER)` have only the constant in
/// common. The handler becomes the function `[SIGN_PLAYER]`, and `signPlayer` one that calls it, so that a call of the second leads to
/// the request that the first one makes. A table can also stand in a property for another file to register, but only with constants that a
/// call of this file is given: `headers: { [SessionHeader]: token }` is none.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractKeyedRegistry@7fe7da22eb14
pub(super) fn extract_keyed_registry<'t>(index: &Index<'t>, functions: &mut Vec<Function<'t>>) {
    let (k, f) = (kinds(), fields());
    let mut keys: LookupSet<&str> = LookupSet::new();
    let creator_keys = OnceCell::new();
    for pair in index.of(k.pair) {
        let constant = pair.child_of(f.key, k.computed_property_name).and_then(|key| key.named_child(0)).filter(|constant| constant.is(k.identifier));
        let (Some(constant), Some(value)) = (constant.map(Node::text), pair.child(f.value)) else { continue };
        let Some(holder) = pair.parent().filter(|object| object.is(k.object)).and_then(Node::parent) else { continue };
        if !holder.is(k.arguments) && !(holder.is(k.pair) && creator_keys.get_or_init(|| creator_keys_of(index)).contains(constant)) {
            continue;
        }
        let name: Text = ["[", constant, "]"].concat().into();
        if value.is_one_of(&[k.arrow_function, k.function_expression]) {
            let handler = parse_js_arrow_or_expr(index, name, value, false, None);
            functions.push(Function { line: index.line(pair), column: Some(index.column(pair)), ..handler });
        } else if value.is(k.call_expression) {
            functions.push(calling(index, name, pair, false, extract_calls(index, Some(value), None)));
        } else if value.is(k.identifier) {
            let mut call = call_of(index, value.text().into(), value);
            declared_field(index, &mut call, value, value.text());
            functions.push(calling(index, name, pair, false, vec![call].into()));
        } else {
            continue;
        }
        keys.insert(constant);
    }
    if keys.is_empty() {
        return;
    }
    let named: LookupSet<Text> = functions.iter().map(|function| function.name.clone()).collect();
    for declarator in index.of(k.variable_declarator) {
        let Some(name) = declarator.child_of(f.name, k.identifier).map(Node::text).filter(|name| !named.contains(*name)) else { continue };
        let first = declarator.child_of(f.value, k.call_expression).and_then(|call| call.child(f.arguments)?.named_child(0));
        let Some(first) = first.filter(|first| first.is(k.identifier) && keys.contains(first.text())) else { continue };
        let is_exported = declarator.parent().and_then(Node::parent).is_some_and(|around| around.is(k.export_statement));
        let call = call_of(index, ["[", first.text(), "]"].concat().into(), first);
        functions.push(calling(index, name.into(), declarator, is_exported, vec![call].into()));
    }
}

/// The constants that the calls of the file are given first, where a variable holds what comes of them.
fn creator_keys_of<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let calls = index.of(k.variable_declarator).filter_map(|declarator| declarator.child_of(f.value, k.call_expression)?.child(f.arguments));
    let first = calls.filter_map(|arguments| arguments.named_children().find(|argument| !argument.is(k.comment)));
    first.filter(|first| first.is(k.identifier)).map(Node::text).collect()
}

/// A function of which only its calls are known.
fn calling<'t>(index: &Index<'t>, name: Text<'t>, node: Node<'t>, is_exported: bool, calls: Calls<'t>) -> Function<'t> {
    let (column, end_column) = span_columns(index, node);
    Function {
        name,
        is_exported,
        calls,
        line: index.line(node),
        end_line: index.end_line(node),
        column: Some(column),
        end_column: Some(end_column),
        ..Function::default()
    }
}

fn call_of<'t>(index: &Index<'t>, name: Text<'t>, at: Node<'t>) -> Call<'t> {
    Call { name, line: index.line(at), column: Some(index.column(at)), ..Call::default() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn registered(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let mut functions = vec![Function { name: "known".into(), ..Function::default() }];
            extract_keyed_registry(index, &mut functions);
            functions[1..]
                .iter()
                .map(|function| {
                    let calls: Vec<_> = function.calls.iter().map(|call| &*call.name).collect();
                    format!("{}{} > {}", if function.is_exported { "export " } else { "" }, function.name, calls.join(","))
                })
                .collect()
        })
    }

    #[test]
    fn a_handler_and_what_names_it_meet_at_the_constant() {
        assert_eq!(
            registered("handle({ [SIGN]: sign, [SELL]: 4 }); export const signPlayer = create(SIGN); const known = create(SIGN), sell = create(SELL), late = create(4, SIGN);"),
            ["[SIGN] > sign", "export signPlayer > [SIGN]"]
        );
    }

    #[test]
    fn a_table_in_a_property_needs_a_creator_with_its_constant() {
        let table = "export default { handlers: { [SIGN]: sign, [TOKEN]: token } };";
        assert_eq!(registered(table), [""; 0]);
        assert_eq!(registered(&format!("const signPlayer = create(/* key */ SIGN); {table}")), ["[SIGN] > sign"]);
        assert_eq!(registered("const table = { [SIGN]: sign }; const signPlayer = create(SIGN);"), [""; 0]);
    }
}
