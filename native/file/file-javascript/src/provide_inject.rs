//! What a component gives to all below it under a key, and what one below takes: `provide('transfer', onTransfer)` and
//! `const transfer = inject('transfer')`. Vue looks the key up while the page runs, so only the key joins the two.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::reactive_cells::parts::arguments_of;
use crate::records::{ContextValue, Text};
use crate::shared::node_helpers::{literal_string, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// A function that is given and one that is taken, and the same for a value by its type.
///
// port: src/extractors/plugins/javascript/provide-inject.ts#contextValues@a9019c0cd5f6
pub fn context_values<'t>(index: &Index<'t>) -> Vec<ContextValue<'t>> {
    if !js_regex!(r"\b(?:provide|inject)\s*\(").test(index.text) {
        return Vec::new();
    }
    let is_other = ["provide", "inject"].map(|name| imported_from_elsewhere(index, name));
    let (k, f) = (kinds(), fields());
    let mut values = Vec::new();
    for call in index.of(k.call_expression) {
        let Some(gives) = call.text_of(f.function).filter(|callee| matches!(*callee, "provide" | "inject")).map(|callee| callee == "provide") else {
            continue;
        };
        let arguments: Vec<_> = arguments_of(call).collect();
        values.extend(function_by_key(index, call, gives, &arguments));
        if !is_other[usize::from(!gives)] {
            values.extend(value_by_type(index, call, gives, &arguments));
        }
    }
    if values.iter().any(|value| value.kind == "provide") {
        let taken = taken_apart(index);
        for value in values.iter_mut().filter(|value| value.kind == "provide") {
            if let Some((from, member)) = taken.get(&*value.name) {
                (value.from, value.member) = (Some((*from).into()), Some((*member).into()));
            }
        }
    }
    values
}

/// The names that a pattern takes from what a function gives, each with that function and the key: `const { sign: signPlayer } =
/// useSquad()`.
///
// port: src/extractors/plugins/javascript/provide-inject.ts#readDestructuring@76ab7495ef1f
fn taken_apart<'t>(index: &Index<'t>) -> LookupMap<&'t str, (&'t str, &'t str)> {
    let (k, f) = (kinds(), fields());
    let mut names = LookupMap::new();
    for declared in index.of(k.variable_declarator) {
        let Some(pattern) = declared.child_of(f.name, k.object_pattern) else { continue };
        let value = declared.child(f.value).and_then(|value| if value.is(k.await_expression) { value.named_child(0) } else { Some(value) });
        let Some(from) = value.filter(|value| value.is(k.call_expression)).and_then(|call| call.child_of(f.function, k.identifier)) else { continue };
        for part in pattern.named_children() {
            if part.is(k.shorthand_property_identifier_pattern) {
                names.insert(part.text(), (from.text(), part.text()));
            } else if let Some(name) = part.child_of(f.value, k.identifier).filter(|_| part.is(k.pair_pattern)) {
                names.insert(name.text(), (from.text(), part.text_of(f.key).unwrap_or_default()));
            }
        }
    }
    names
}

/// A key that is written, with the function that is given under it by its name, or the variable that takes it.
///
// port: src/extractors/plugins/javascript/provide-inject.ts#contextValueOf@3d57b013ccdb
fn function_by_key<'t>(index: &Index<'t>, call: Node<'t>, gives: bool, arguments: &[Node<'t>]) -> Option<ContextValue<'t>> {
    let (k, f) = (kinds(), fields());
    let key = written_key(index, arguments.first().copied())?;
    let line = index.line(call);
    if !gives {
        return Some(ContextValue { kind: "inject", key, name: holder_of(call)?.into(), line, ..ContextValue::default() });
    }
    let [_, value] = arguments else { return None };
    let name = if value.is(k.identifier) {
        value.text()
    } else {
        value.child_of(f.object, k.this).filter(|_| value.is(k.member_expression)).and_then(|_| value.text_of(f.property)).filter(|name| !name.is_empty())?
    };
    Some(ContextValue { kind: "provide", key, name: name.into(), line, ..ContextValue::default() })
}

/// The variable that holds the value of a node.
fn holder_of<'t>(value: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let holder = value.parent().filter(|holder| holder.is(k.variable_declarator) && holder.child(f.value) == Some(value))?;
    holder.child_of(f.name, k.identifier).map(Node::text)
}

/// A key that is written or a name, with the variable that is given under it, or the function that makes the value, or the
/// variable that takes it.
///
// port: src/extractors/plugins/javascript/provide-inject.ts#typedContextValue@fb622287b9b5
// port: src/extractors/plugins/javascript/provide-inject.ts#WRAPPERS@119ddb4ad379
fn value_by_type<'t>(index: &Index<'t>, call: Node<'t>, gives: bool, arguments: &[Node<'t>]) -> Option<ContextValue<'t>> {
    let (k, f) = (kinds(), fields());
    let first = arguments.first().copied();
    let (key, key_ref) = match written_key(index, first) {
        Some(key) => (key, false),
        None => (first.filter(|key| key.is(k.identifier) && !key.text().is_empty())?.text().into(), true),
    };
    let line = index.line(call);
    if !gives {
        let wrappers = [k.non_null_expression, k.as_expression, k.satisfies_expression, k.parenthesized_expression];
        let held = call.around().take_while(|around| around.is_one_of(&wrappers)).last().unwrap_or(call);
        return Some(ContextValue { kind: "inject-typed", key, key_ref, name: holder_of(held)?.into(), line, ..ContextValue::default() });
    }
    let [_, value] = arguments else { return None };
    let factory = !value.is(k.identifier);
    let name = if factory { value.child_of(f.function, k.identifier).filter(|_| value.is(k.call_expression))? } else { *value };
    Some(ContextValue { kind: "provide-typed", key, key_ref, name: name.text().into(), factory, line, ..ContextValue::default() })
}

/// Whether the file imports a name from a module that is not one of Vue's.
///
// port: src/extractors/plugins/javascript/provide-inject.ts#importedFromElsewhere@1fa00a6d71e9
// port: src/extractors/plugins/javascript/provide-inject.ts#VUE_SOURCE@d1529bcaf0de
fn imported_from_elsewhere(index: &Index, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    index.tree.root().named_children().filter(|statement| statement.is(k.import_statement)).any(|import| {
        let source = unquoted(import.text_of(f.source).unwrap_or_default());
        !js_regex!(r"^(?:vue|@vue\/[\w-]+|@vueuse\/[\w-]+|#imports|nuxt\/app|#app)$").test(source)
            && index.below(import, k.identifier).any(|identifier| identifier.text() == name)
    })
}

/// A key that is a string.
///
// port: src/extractors/plugins/javascript/provide-inject.ts#literalKey@cf74bba0419f
fn written_key<'t>(index: &Index<'t>, argument: Option<Node<'t>>) -> Option<Text<'t>> {
    literal_string(index, argument, false, false).filter(|key| !key.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn values(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let all = context_values(index);
            all.iter()
                .map(|value| {
                    let from = value.from.as_deref().map(|from| format!(" from {from}.{}", value.member.as_deref().unwrap_or_default())).unwrap_or_default();
                    format!(
                        "{}: {} {}{}{}{from}",
                        value.line,
                        value.kind,
                        if value.key_ref { "&" } else { "" },
                        value.key,
                        format_args!(" {}{}", value.name, if value.factory { "()" } else { "" })
                    )
                })
                .collect()
        })
    }

    #[test]
    fn a_function_is_given_and_taken_by_its_key() {
        assert_eq!(
            values("provide('sign', signPlayer);\nprovide(`sell`, this.sellPlayer);\nconst sign = inject('sign');"),
            [
                "1: provide sign signPlayer",
                "1: provide-typed sign signPlayer",
                "2: provide sell sellPlayer",
                "3: inject sign sign",
                "3: inject-typed sign sign",
            ]
        );
        assert_eq!(
            values("provide('a', () => sign()); provide('b'); provide('', sign); provide(`${a}`, sign); inject('c'); const { d } = inject('d');"),
            [""; 0]
        );
    }

    #[test]
    fn a_value_is_given_and_taken_by_its_type() {
        assert_eq!(
            values("provide(LeagueKey, /* now */ useLeague());\nconst league = (inject(LeagueKey) as League)!;\nprovide(LeagueKey, league.table());"),
            ["1: provide-typed &LeagueKey useLeague()", "2: inject-typed &LeagueKey league",]
        );
    }

    #[test]
    fn a_function_that_was_taken_apart_names_where_it_is_from() {
        assert_eq!(
            values("const { sign, sell: sellPlayer, ...rest } = await useSquad();\nprovide('a', sign);\nprovide('b', sellPlayer);\nprovide('c', rest)"),
            [
                "2: provide a sign from useSquad.sign",
                "2: provide-typed a sign",
                "3: provide b sellPlayer from useSquad.sell",
                "3: provide-typed b sellPlayer",
                "4: provide c rest",
                "4: provide-typed c rest",
            ]
        );
    }

    #[test]
    fn one_of_another_module_has_no_type() {
        assert_eq!(
            values("import { provide } from './garage';\nimport { inject } from 'vue';\nprovide('a', park);\nconst a = inject('a');"),
            ["3: provide a park", "4: inject a a", "4: inject-typed a a",]
        );
        assert_eq!(values("provide<Club>('a', club)"), [""; 0]);
    }
}
