//! Functions that are local to a function which is called where it stands.

use file_tree::Node;

use crate::block_scope::NameSet;
use crate::index::Index;
use crate::per_node::PerNode;
use crate::syntax::{fields, kinds, Steps};

/// The names that the bodies of a file use as values.
#[derive(Default)]
pub struct ValueNames<'t>(PerNode<NameSet<'t>>);

/// A function as a value.
///
// port: src/extractors/plugins/javascript/iife-locals.ts#EXPRESSIONS@a8ecd0d81368
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#EXPRESSIONS@a8ecd0d81368
// port: src/extractors/plugins/javascript/value-flow.ts#FUNCTION_VALUES@df5943be671c
pub fn is_function_value(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.function_expression, k.generator_function, k.arrow_function])
}

/// What a declaration can stand in. The nearest one is its scope.
///
// port: src/extractors/plugins/javascript/iife-locals.ts#FUNCTIONS@bb8e54867d9a
// port: src/extractors/plugins/javascript/anonymous-scopes.ts#FUNCTIONS@bb8e54867d9a
fn is_callable(node: Node) -> bool {
    let k = kinds();
    is_function_value(node) || node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.method_definition, k.class_static_block])
}

/// The function without a name that a declaration stands in: that of a function, or of a variable for one.
pub fn anonymous_function(declaration: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let is_declaration = declaration.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.variable_declarator]);
    declaration.around().filter(|_| is_declaration).find(|node| is_callable(*node)).filter(|scope| is_function_value(*scope))
}

/// Whether a declared function is a local name of a function that is called where it stands: `(() => { … })()`,
/// `(function () { … }).call(this)`. Where that one uses the name for more than calls it may be a member of an object too.
///
// port: src/extractors/plugins/javascript/iife-locals.ts#iifeLocal@a28ecc22fc99
pub fn iife_local<'t>(index: &Index<'t>, declaration: Node<'t>, name: &str) -> bool {
    let body = anonymous_function(declaration).filter(|scope| invoked_in_place(index, *scope)).and_then(|scope| scope.child(fields().body));
    body.is_some_and(|body| !index.value_names().0.of(body, || value_names(body.text())).contains(name))
}

/// Whether a function is called where it stands.
///
// port: src/extractors/plugins/javascript/iife-locals.ts#invokedInPlace@d350929db712
pub fn invoked_in_place(_: &Index, function: Node) -> bool {
    let (k, f) = (kinds(), fields());
    if !is_function_value(function) {
        return false;
    }
    let mut held = function;
    while let Some(around) = held.parent().filter(|around| around.is(k.parenthesized_expression)) {
        held = around;
    }
    let is_called = |callee: Node| callee.parent().is_some_and(|call| call.is(k.call_expression) && call.child(f.function) == Some(callee));
    if is_called(held) {
        return true;
    }
    let member = held.parent().filter(|member| member.is(k.member_expression) && member.child(f.object) == Some(held));
    member.is_some_and(|member| matches!(member.text_of(f.property), Some("call" | "apply")) && is_called(member))
}

/// The end of the comment or the quoted text at an offset, where one begins there.
fn past_quoted(text: &[u8], at: usize) -> Option<usize> {
    let rest = &text[at..];
    let end = |found: Option<usize>| found.unwrap_or(text.len());
    if rest.starts_with(b"//") {
        return Some(end(rest.iter().position(|byte| *byte == b'\n').map(|found| at + found)));
    }
    if rest.starts_with(b"/*") {
        return Some(end(rest[2..].windows(2).position(|pair| pair == b"*/").map(|found| at + found + 4)));
    }
    let quote = rest.first().copied().filter(|byte| matches!(byte, b'"' | b'\''))?;
    let mut to = at + 1;
    loop {
        match text.get(to) {
            Some(byte) if *byte == quote => return Some(to + 1),
            // The mark takes the next character along, and none that ends a line.
            Some(b'\\') if !ends_line(&text[to + 1..]) => to += 2,
            None | Some(b'\\' | b'\n') => return Some(to),
            Some(_) => to += 1,
        }
    }
}

/// Whether a line ends here, or the text.
fn ends_line(rest: &[u8]) -> bool {
    matches!(rest, [] | [b'\n' | b'\r', ..] | [0xe2, 0x80, 0xa8 | 0xa9, ..])
}

/// The names that a body uses as values, read from its text: no member of something, no callee, none that is declared or
/// assigned there. The text between the marks of a template counts, which only leaves a function out.
///
// port: src/extractors/plugins/javascript/iife-locals.ts#valueNames@1c93ccdf38bb
// port: src/extractors/plugins/javascript/iife-locals.ts#TOKEN@ef3e1e4580d9
fn value_names(body: &str) -> NameSet<'_> {
    let text = body.as_bytes();
    let is_part = |byte: u8| model::is_word_byte(byte) || byte == b'$';
    let is_blank = |byte: &u8| matches!(byte, b' ' | b'\t' | b'\n' | b'\r');
    let mut names = NameSet::default();
    let (mut previous, mut previous_end, mut at) = ("", 0, 0);
    while at < text.len() {
        if let Some(end) = past_quoted(text, at) {
            (previous, previous_end, at) = ("", end, end);
            continue;
        }
        if !is_part(text[at]) || text[at].is_ascii_digit() {
            at += 1;
            continue;
        }
        let end = at + text[at..].iter().take_while(|byte| is_part(**byte)).count();
        let name = &body[at..end];
        // `1e5`: the end of another word.
        let is_tail = at > 0 && (is_part(text[at - 1]) || text[at - 1] == b'\\');
        let is_declared = previous == "function" && text[previous_end..at].iter().all(|byte| is_blank(byte) || *byte == b'*');
        let gap = text[previous_end..at].iter().rev().take_while(|byte| is_blank(byte)).count();
        let is_member = text[..at - gap].last() == Some(&b'.');
        let rest = &text[end..];
        let behind = &rest[rest.iter().take_while(|byte| is_blank(byte)).count()..];
        let is_assigned = matches!(behind, [b'=', rest @ ..] if !matches!(rest.first(), Some(b'=' | b'>')));
        if !is_tail && !is_declared && !is_member && !behind.starts_with(b"(") && !is_assigned {
            names.insert(name);
        }
        (previous, previous_end, at) = (name, end, end);
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// Whether the function `lap` of a text is a local one.
    fn is_local(text: &str) -> bool {
        with_tree(text, |index| {
            let declares =
                |node: &Node| node.is_one_of(&[kinds().function_declaration, kinds().variable_declarator]) && node.text_of(fields().name) == Some("lap");
            iife_local(index, index.tree.nodes().find(declares).unwrap(), "lap")
        })
    }

    #[test]
    fn a_function_is_local_to_one_that_is_called_in_place() {
        for text in ["(function () { function lap() {} lap() })()", "!function () { function lap() {} }()", "((() => { const lap = () => 1; lap\n() }))()"] {
            assert!(is_local(text), "{text}");
        }
        assert!(is_local("(function () { function lap() {} }).call(this)") && !is_local("(function () { function lap() {} }).bind(this)"));
        assert!(!is_local("run(function () { function lap() {} })") && !is_local("function race() { function lap() {} }"));
        assert!(!is_local("(function () { function race() { function lap() {} } })()"));
    }

    #[test]
    fn a_body_that_hands_it_on_leaves_it_out() {
        assert!(!is_local("(function () { function lap() {} return { lap } })()") && !is_local("(() => { function lap() {} car.on(lap) })()"));
        assert!(is_local("(() => { function lap() {} // lap\n 'lap \\' lap'; car . lap; lap = 1; /* lap */ lap () })()"));
        assert!(!is_local("(() => { function lap() {} lap == 1 })()") && !is_local("(() => { function lap() {} `${lap}` })()"));
    }

    #[test]
    fn a_quote_ends_with_its_line() {
        let ends = |text: &str| past_quoted(text.as_bytes(), 0);
        assert_eq!(
            [ends("'a\\'b'c"), ends("\"a\nb"), ends("'a\\\nb"), ends("/* a"), ends("/*/ */b"), ends("// a\nb"), ends("a")],
            [Some(6), Some(2), Some(2), Some(4), Some(6), Some(4), None]
        );
    }
}
