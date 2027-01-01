//! Small readings of the nodes of JavaScript that several extractors share.

use std::cmp::Reverse;

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// The key of a pair: a word, or what a string holds.
///
// port: src/extractors/plugins/javascript/node-utils.ts#keyOf@c495d3151948
pub fn key_of<'t>(_: &Index<'t>, pair: Node<'t>) -> Option<Text<'t>> {
    written_key(pair).map(Text::Borrowed)
}

fn written_key(pair: Node<'_>) -> Option<&str> {
    let key = pair.child(fields().key)?;
    if key.is(kinds().string) {
        return Some(unquoted(key.text()));
    }
    key.is_one_of(&[kinds().property_identifier, kinds().identifier]).then(|| key.text())
}

/// The pairs of an object with their keys, in its order. Of two with one key the last counts, at the place of the first.
///
// port: src/extractors/plugins/javascript/node-utils.ts#pairsOf@004c7a57e03a
pub fn pairs_of<'t>(_: &Index<'t>, object: Node<'t>) -> Vec<(Text<'t>, Node<'t>)> {
    let mut pairs: Vec<(Text, Node)> = Vec::new();
    let mut places: LookupMap<&str, usize> = LookupMap::new();
    for pair in object.named_children().filter(|child| child.is(kinds().pair)) {
        if let (Some(key), Some(value)) = (written_key(pair).filter(|key| !key.is_empty()), pair.child(fields().value)) {
            let place = *places.entry(key).or_insert(pairs.len());
            if place == pairs.len() {
                pairs.push((key.into(), value));
            }
            pairs[place].1 = value;
        }
    }
    pairs
}

/// A key that is a name, quoted or not.
///
// port: src/extractors/plugins/javascript/node-utils.ts#keyText@ee4fe8df6b5b
pub fn key_text<'t>(_: &Index<'t>, key: Option<Node<'t>>) -> Option<Text<'t>> {
    let key = key?;
    if key.is(kinds().property_identifier) {
        return Some(key.text().into());
    }
    // A quote that is never closed takes a unit of what stands last, and half a character is no part of a name.
    let is_whole = key.text().chars().next_back().is_some_and(|last| last.len_utf16() == 1);
    Some(unquoted(key.text())).filter(|text| is_whole && key.is(kinds().string) && is_name(text)).map(Text::Borrowed)
}

/// `/^[A-Za-z_$][\w$]*$/`.
pub fn is_name(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$]*$").test(text)
}

/// A call, awaited or in parentheses too.
///
// port: src/extractors/plugins/javascript/node-utils.ts#awaitedCall@37dbeac6f349
pub fn awaited_call<'t>(_: &Index<'t>, node: Option<Node<'t>>) -> Option<Node<'t>> {
    node?.under(&[kinds().parenthesized_expression, kinds().await_expression]).filter(|call| call.is(kinds().call_expression))
}

/// A function by its name and its lines.
#[derive(Debug, Clone, PartialEq)]
pub struct NamedLines<'t> {
    pub name: Text<'t>,
    pub line: u32,
    pub end_line: u32,
}

/// The innermost function that holds a line: the shortest, and of two as short the last to begin.
///
// port: src/extractors/plugins/javascript/node-utils.ts#innermost@07bf1947d8af
pub fn innermost<'a, 't>(functions: &'a [NamedLines<'t>], line: u32) -> Option<&'a NamedLines<'t>> {
    let around = functions.iter().filter(|function| function.line <= line && line <= function.end_line);
    // Of two on the same lines the first is the answer, as `min_by_key` has it.
    around.min_by_key(|function| (function.end_line - function.line, Reverse(function.line)))
}

/// The same for all lines: the answer for a line stands at its number.
///
// port: src/extractors/plugins/javascript/node-utils.ts#innermostByLine@b099e6855ffb
pub fn innermost_by_line<'a, 't>(functions: &'a [NamedLines<'t>]) -> Vec<Option<&'a NamedLines<'t>>> {
    let mut order: Vec<&NamedLines> = functions.iter().rev().filter(|function| function.line <= function.end_line).collect();
    // The last one written is the answer: the shortest, of two as short the later one, of two on the same lines the first.
    order.sort_by_key(|function| (Reverse(function.end_line - function.line), function.line));
    let mut lines = Vec::new();
    for function in order {
        let (first, last) = (function.line as usize, function.end_line as usize);
        lines.resize(lines.len().max(last + 1), None);
        lines[first..=last].fill(Some(function));
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    #[test]
    fn a_key_is_read_quoted_or_not() {
        with_tree("({ club: 1, 'home team': 2, 'away': 3, 4: 5, club: 6 })", |index| {
            let object = first(index, kinds().object);
            let keys: Vec<_> = object.named_children().map(|pair| key_of(index, pair)).collect();
            assert_eq!(keys.iter().map(Option::as_deref).collect::<Vec<_>>(), [Some("club"), Some("home team"), Some("away"), None, Some("club")]);
            let names: Vec<_> = object.named_children().map(|pair| key_text(index, pair.child(fields().key))).collect();
            assert_eq!(names.iter().map(Option::as_deref).collect::<Vec<_>>(), [Some("club"), None, Some("away"), None, Some("club")]);
            let pairs: Vec<_> = pairs_of(index, object).into_iter().map(|(key, value)| (key, value.text())).collect();
            assert_eq!(pairs, [("club".into(), "6"), ("home team".into(), "2"), ("away".into(), "3")]);
        });
    }

    #[test]
    fn a_call_is_awaited_or_in_parentheses() {
        with_tree("(await (kick())); (goal);", |index| {
            let read = |text| awaited_call(index, Some(at(index, text))).map(Node::text);
            assert_eq!((read("(await (kick()))"), read("(goal)")), (Some("kick()"), None));
        });
    }

    #[test]
    fn a_line_belongs_to_the_shortest_function_around_it() {
        let functions = [("match", 1, 9), ("goal", 3, 5), ("kick", 4, 6), ("twin", 4, 6), ("back", 8, 7)];
        let functions = functions.map(|(name, line, end_line)| NamedLines { name: name.into(), line, end_line });
        let by_line = innermost_by_line(&functions);
        for (line, name) in [(1, Some("match")), (3, Some("goal")), (4, Some("kick")), (6, Some("kick")), (9, Some("match")), (10, None)] {
            let named = |function: Option<&NamedLines>| function.map(|function| function.name.to_string());
            let expected = name.map(str::to_owned);
            assert_eq!((named(innermost(&functions, line)), named(by_line.get(line as usize).copied().flatten())), (expected.clone(), expected), "{line}");
        }
    }
}
