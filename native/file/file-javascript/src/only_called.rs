//! The inner functions that the function around them does nothing with but call.
//!
//! The linker reads a call of a parameter that is named like an inner function as that function, where it may be handed there.
//! One that is never a value is handed nowhere. Every mention of the name in the declaring function is read, and one that is
//! no plain call of its own body leaves the function unmarked: a value, a second binding, a call inside a callback.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::index::Index;
use crate::records::Function;
use crate::shared::node_helpers::is_function;
use crate::syntax::{fields, kinds, Steps};

/// The nearest function, method or static block around a node.
///
// port: src/extractors/plugins/javascript/only-called.ts#FUNCTIONS@bb8e54867d9a
// port: src/extractors/plugins/javascript/only-called.ts#functionAround@86a7eec682a2
fn function_around(node: Node<'_>) -> Option<Node<'_>> {
    node.around().find(|around| is_body(*around))
}

fn is_body(node: Node<'_>) -> bool {
    is_function(node) || node.is(kinds().class_static_block)
}

/// The function that a mention declares: that of a declaration, or an unnamed one that a declarator binds.
///
// port: src/extractors/plugins/javascript/only-called.ts#DECLARATIONS@3f8eb18e7c6a
// port: src/extractors/plugins/javascript/only-called.ts#declaredBy@b6dde4dde515
fn declared_by(mention: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let around = mention.parent().filter(|around| around.child(f.name) == Some(mention))?;
    if around.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
        return Some(around);
    }
    let value = around.child(f.value).filter(|_| around.is(k.variable_declarator))?;
    (is_body(value) && value.child(f.name).is_none()).then_some(value)
}

/// The functions that stand inside another one by their lines, and whose name a parameter of the file binds. As their places
/// in the list.
///
// port: src/extractors/plugins/javascript/only-called.ts#handedNames@c605aa40543e
fn handed_names(functions: &[Function]) -> Vec<usize> {
    let mut bound: LookupSet<&str> = LookupSet::new();
    let parameters = functions.iter().flat_map(|function| &function.params);
    for name in parameters.flat_map(|parameter| js_regex!(r"[A-Za-z_$][\w$]*", "g").match_all(&*parameter.name)) {
        bound.insert(name.as_str());
    }
    let mut sorted: Vec<(usize, &Function)> = functions.iter().enumerate().collect();
    sorted.sort_by_key(|(_, function)| (function.line, std::cmp::Reverse(function.end_line), function.column.unwrap_or_default()));
    let mut end = 0;
    sorted.retain(|(_, function)| {
        let is_inner = function.end_line <= end;
        end = end.max(function.end_line);
        is_inner && bound.contains(&*function.name)
    });
    sorted.into_iter().map(|(at, _)| at).collect()
}

/// Marks the inner functions of a file that are only ever called. None in a file that has an error in its tree.
///
// port: src/extractors/plugins/javascript/only-called.ts#markOnlyCalled@8eb08368095d
// port: src/extractors/plugins/javascript/only-called.ts#MENTIONS@b9d05fc81123
pub fn mark_only_called<'t>(index: &Index<'t>, functions: &mut [Function<'t>]) {
    let (k, f) = (kinds(), fields());
    let inner = handed_names(functions);
    if inner.is_empty() || index.tree.root().has_error() {
        return;
    }
    let mut place_of: LookupMap<&str, usize> = LookupMap::new();
    for at in &inner {
        let next = place_of.len();
        place_of.entry(&*functions[*at].name).or_insert(next);
    }
    let mut mentions: Vec<Vec<Node>> = vec![Vec::new(); place_of.len()];
    for node in index.of_kinds(&[k.identifier, k.shorthand_property_identifier, k.shorthand_property_identifier_pattern]) {
        if let Some(place) = place_of.get(node.text()) {
            mentions[*place].push(node);
        }
    }
    let mut only: LookupSet<(&str, u32, u32)> = LookupSet::new();
    for sites in mentions {
        for (at, site) in sites.iter().enumerate() {
            let Some(function) = declared_by(*site) else { continue };
            let Some(around) = function_around(function) else { continue };
            let is_called = |site: &Node| {
                let is_callee = site.parent().is_some_and(|call| call.is(k.call_expression) && call.child(f.function) == Some(*site));
                is_callee && function_around(*site).is_some_and(|by| by == around || by == function)
            };
            // The mentions stand in the order of the source, so those of the declaring function are around this one.
            let mut ahead = sites[..at].iter().rev().take_while(|site| site.start() >= around.start());
            let mut behind = sites[at + 1..].iter().take_while(|site| site.end() <= around.end());
            if ahead.all(is_called) && behind.all(is_called) {
                only.insert((site.text(), index.line(function), index.column(function)));
            }
        }
    }
    let is_only = |at: &usize| functions[*at].column.is_some_and(|column| only.contains(&(&*functions[*at].name, functions[*at].line, column)));
    let marked: Vec<usize> = inner.into_iter().filter(is_only).collect();
    for at in marked {
        functions[at].only_called = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::Param;
    use crate::testkit::with_tree;

    fn function(name: &str, line: u32, end_line: u32, column: Option<u32>) -> Function<'static> {
        Function { name: name.to_string().into(), line, end_line, column, ..Function::default() }
    }

    /// Whether `report`, the inner function of the text, is only called.
    fn is_only_called(body: &str) -> bool {
        let text = format!("function other(report) {{}}\nfunction run() {{\n{body}\n}}");
        with_tree(&text, |index| {
            let (k, f) = (kinds(), fields());
            let mut functions = vec![Function { params: vec![Param { name: "report".into(), ..Param::default() }], ..Function::default() }];
            for node in index.tree.nodes().filter(|node| is_function(*node)) {
                let name = node
                    .text_of(f.name)
                    .or_else(|| node.parent()?.text_of(f.name).filter(|_| node.parent().is_some_and(|around| around.is(k.variable_declarator))));
                functions.push(function(name.unwrap_or_default(), index.line(node), index.end_line(node), Some(index.column(node))));
            }
            mark_only_called(index, &mut functions);
            functions.iter().any(|function| function.only_called && function.name == "report")
        })
    }

    #[test]
    fn a_function_that_is_a_value_is_not_only_called() {
        assert!(is_only_called("const report = () => 1; report();"));
        assert!(is_only_called("/* é😀 */ function report() { report() } report();"));
        assert!(!is_only_called("function report() {} send(report);"));
        assert!(!is_only_called("function report() {} send({ report });"));
        assert!(!is_only_called("function report() {} send(() => report());"));
        assert!(!is_only_called("const report = function report() {}; report();"));
        assert!(!is_only_called("function report() {} report( ;"));
        assert!(!is_only_called("function report() {} { let report = 1 }"));
    }

    #[test]
    fn only_a_name_that_a_parameter_has_is_asked() {
        let functions = |parameter: &str| {
            let mut all = [function("report", 2, 3, Some(4)), function("run", 1, 9, Some(0)), function("other", 4, 5, None), function("report", 12, 13, None)];
            all[1].params.push(Param { name: parameter.to_string().into(), ..Param::default() });
            handed_names(&all)
        };
        assert_eq!(functions("{ report, at }"), [0]);
        assert_eq!(functions("at"), Vec::<usize>::new());
    }
}
