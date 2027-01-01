//! Small readings of the nodes of JavaScript that several extractors share.

use std::cmp::Reverse;
use std::hash::Hash;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::is_word_byte;

use crate::records::Text;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// The key of a pair: a word, or what a string holds.
///
// port: src/extractors/plugins/javascript/node-utils.ts#keyOf@c495d3151948
// port: src/extractors/plugins/javascript/contract-calls.ts#keyOf@dc4a559a55e5
pub fn key_of<'t>(pair: Node<'t>) -> Option<Text<'t>> {
    option_key(pair.child(fields().key)).map(Text::Borrowed)
}

/// What such a key says.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#optionKey@9168f5e80529
// port: src/extractors/plugins/javascript/vuex-factories.ts#keyName@cf5393679ba3
pub fn option_key(key: Option<Node<'_>>) -> Option<&str> {
    let (key, k) = (key?, kinds());
    if key.is(k.string) {
        return Some(unquoted(key.text()));
    }
    key.is_one_of(&[k.property_identifier, k.identifier]).then(|| key.text())
}

/// What a key says: what stands in the quotes of a string, and any other one as it is written.
pub fn key_word(key: Node<'_>) -> &str {
    if key.is(kinds().string) {
        unquoted(key.text())
    } else {
        key.text()
    }
}

/// The last name of what is called: `kick` of `kick` and of `club.player.kick`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#calleeLeaf@b4e42a708499
pub fn leaf_of(callee: Node<'_>) -> Option<&str> {
    if callee.is(kinds().identifier) {
        Some(callee.text())
    } else if callee.is(kinds().member_expression) {
        callee.text_of(fields().property)
    } else {
        None
    }
}

/// The pairs of an object with their keys, in its order. Of two with one key the last counts, at the place of the first.
///
// port: src/extractors/plugins/javascript/node-utils.ts#pairsOf@004c7a57e03a
pub fn pairs_of<'t>(object: Node<'t>) -> Vec<(Text<'t>, Node<'t>)> {
    let mut pairs: Vec<(Text, Node)> = Vec::new();
    let mut places: LookupMap<&str, usize> = LookupMap::new();
    for pair in object.named_children().filter(|child| child.is(kinds().pair)) {
        if let (Some(key), Some(value)) = (option_key(pair.child(fields().key)).filter(|key| !key.is_empty()), pair.child(fields().value)) {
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
pub fn key_text<'t>(key: Option<Node<'t>>) -> Option<Text<'t>> {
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
    is_key(text) && !text.starts_with(|first: char| first.is_ascii_digit())
}

/// `/^[\w$]+$/`.
pub fn is_key(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| is_word_byte(byte) || byte == b'$')
}

/// Names with points between: `/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/`.
pub fn is_dotted(text: &str) -> bool {
    text.split('.').all(is_name)
}

/// Two such names or more: `club.stadium.name`.
pub fn is_member_path(text: &str) -> bool {
    text.contains('.') && is_dotted(text)
}

/// A member of the object itself: `/^this\.[A-Za-z_$][\w$]*$/`.
pub fn is_own_member(text: &str) -> bool {
    text.strip_prefix("this.").is_some_and(is_name)
}

/// The name of a constant, as in `HOME_GROUND`: `/^[A-Z][A-Z0-9_]*$/`.
///
// port: src/extractors/plugins/javascript/bus-events.ts#CONSTANT_NAME@25e4d8a5a416
pub fn is_constant(name: &str) -> bool {
    js_regex!(r"^[A-Z][A-Z0-9_]*$").test(name)
}

/// The name of a hook or a composable, as in `useClub`: `/^use[A-Z]/`.
pub fn is_composable(name: &str) -> bool {
    name.strip_prefix("use").is_some_and(is_capital)
}

/// Whether a text begins with a capital letter, as the name of a class or a component does: `/^[A-Z]/`.
pub fn is_capital(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_uppercase())
}

/// The first name of a chain: `club` of `club.stadium.name`.
pub fn head_of(chain: &str) -> &str {
    chain.split('.').next().unwrap_or_default()
}

/// The last one: `name`.
pub fn last_of(chain: &str) -> &str {
    chain.rsplit('.').next().unwrap_or_default()
}

/// A call, awaited or in parentheses too.
///
// port: src/extractors/plugins/javascript/node-utils.ts#awaitedCall@37dbeac6f349
pub fn awaited_call<'t>(node: Option<Node<'t>>) -> Option<Node<'t>> {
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

/// A text that was made while reading, as one that lives as long as the file.
pub fn owned<'t>(text: &str) -> Text<'t> {
    Text::Owned(text.to_string())
}

/// What is in a list, each once, in its order.
pub fn each_once<T: Clone + Eq + Hash>(all: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut seen = LookupSet::default();
    all.into_iter().filter(|one| seen.insert(one.clone())).collect()
}

/// Adds what is not there yet.
pub fn add_new<T: PartialEq>(all: &mut Vec<T>, more: impl IntoIterator<Item = T>) {
    for one in more {
        if !all.contains(&one) {
            all.push(one);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    #[test]
    fn a_key_is_read_quoted_or_not() {
        with_tree("({ club: 1, 'home team': 2, 'away': 3, 4: 5, club: 6 })", |index| {
            let object = first(index, kinds().object);
            let keys: Vec<_> = object.named_children().map(|pair| key_of(pair)).collect();
            assert_eq!(keys.iter().map(Option::as_deref).collect::<Vec<_>>(), [Some("club"), Some("home team"), Some("away"), None, Some("club")]);
            let names: Vec<_> = object.named_children().map(|pair| key_text(pair.child(fields().key))).collect();
            assert_eq!(names.iter().map(Option::as_deref).collect::<Vec<_>>(), [Some("club"), None, Some("away"), None, Some("club")]);
            let pairs: Vec<_> = pairs_of(object).into_iter().map(|(key, value)| (key, value.text())).collect();
            assert_eq!(pairs, [("club".into(), "6"), ("home team".into(), "2"), ("away".into(), "3")]);
        });
    }

    #[test]
    fn a_name_has_no_digit_first() {
        for text in [
            "club",
            "$club",
            "_1",
            "Club9",
            "9club",
            "",
            "club-kit",
            "club.kit",
            "club.kit.9",
            ".club",
            "club.",
            "Club..kit",
            "a.b.c",
            "this.club",
            "this.club.kit",
            "this.",
            "useClub",
            "used",
            "use",
            "kit\n",
            "ş",
            "9",
            "$",
        ] {
            assert_eq!(is_name(text), js_regex!(r"^[A-Za-z_$][\w$]*$").test(text), "{text}");
            assert_eq!(is_key(text), js_regex!(r"^[\w$]+$").test(text), "{text}");
            assert_eq!(is_dotted(text), js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(text), "{text}");
            assert_eq!(is_member_path(text), js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$").test(text), "{text}");
            assert_eq!(is_own_member(text), js_regex!(r"^this\.[A-Za-z_$][\w$]*$").test(text), "{text}");
            assert_eq!(is_composable(text), js_regex!(r"^use[A-Z]").test(text), "{text}");
            assert_eq!(is_capital(text), js_regex!(r"^[A-Z]").test(text), "{text}");
        }
    }

    #[test]
    fn a_call_is_awaited_or_in_parentheses() {
        with_tree("(await (kick())); (goal);", |index| {
            let read = |text| awaited_call(Some(at(index, text))).map(Node::text);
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
