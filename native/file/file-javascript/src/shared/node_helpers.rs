//! Readings of a node that most extractors ask for: its text without comments and quotes, and what it stands in.

use file_tree::Node;
use js_regex::js_regex;
use model::{is_space, is_word_byte, trim_end};

use crate::index::Index;
use crate::records::Text;
use crate::syntax::{fields, kinds, Steps};

/// A text without its first and its last character: `slice(1, -1)`.
pub fn unquoted(text: &str) -> &str {
    let mut inside = text.chars();
    inside.next();
    inside.next_back();
    inside.as_str()
}

/// A text without the quotes around it, of any kind.
///
// port: src/extractors/shared/node-helpers.ts#stripQuotes@ce3f76c71105
pub fn strip_quotes(text: &str) -> &str {
    if ['"', '\'', '`'].into_iter().any(|quote| text.starts_with(quote) && text.ends_with(quote)) {
        unquoted(text)
    } else {
        text
    }
}

/// Where the comments of a tree stand, in order.
///
// port: src/extractors/shared/node-helpers.ts#commentsOf@1027c514f6c6
// port: src/extractors/shared/node-helpers.ts#NOT_CODE_TYPES@664dfedac807
pub fn comments_of(index: &Index) -> Vec<(usize, usize)> {
    let mut spans: Vec<(usize, usize)> = Vec::new();
    for comment in index.of_kinds(&[kinds().comment, kinds().html_comment]) {
        if spans.last().is_none_or(|(_, end)| comment.start() >= *end) {
            spans.push((comment.start(), comment.end()));
        }
    }
    spans
}

/// Whether a child is code: a comment stands among the children wherever one is written, between the parts of a chain too.
///
// port: src/extractors/shared/node-helpers.ts#isCode@c308577a650a
pub fn is_code(node: Node) -> bool {
    !node.is_one_of(&[kinds().comment, kinds().html_comment])
}

/// The text of a node without the comments in it. A comment goes with the white space on one side of it, so that one on a line
/// of its own takes the line along, and two words that it alone kept apart stay apart.
///
// port: src/extractors/shared/node-helpers.ts#codeText@a6ad2277775d
pub fn code_text<'t>(index: &Index<'t>, node: Node<'t>) -> Text<'t> {
    code_of_span(index, node.start(), node.end())
}

/// `code_text` of a run of siblings that no one node spans.
///
// port: src/extractors/shared/node-helpers.ts#codeOfSpan@71ac2f9fd02e
// port: src/extractors/shared/node-helpers.ts#MAY_HOLD_COMMENT@de065aa5c509
pub fn code_of_span<'t>(index: &Index<'t>, start: usize, end: usize) -> Text<'t> {
    let text = &index.text[start..end];
    if !js_regex!(r"\/[/*]|#|<!--|\(\*|\{").test(text) {
        return text.into();
    }
    let bytes = text.as_bytes();
    let word_at = |at: Option<usize>| at.and_then(|at| bytes.get(at)).is_some_and(|byte| is_word_byte(*byte));
    let spans = index.comments();
    let mut code = String::new();
    let mut from = 0;
    for (comment, behind) in &spans[spans.partition_point(|(comment, _)| *comment < start)..] {
        if *behind > end {
            break;
        }
        let (mut cut, mut next) = (comment - start, behind - start);
        let before = &text[from.min(cut)..cut];
        // Code behind it on its line keeps the white space before the comment (`club\n  /* first */ .save`), else the line goes.
        let blanks = bytes[next..].iter().take_while(|byte| matches!(byte, b' ' | b'\t')).count();
        let is_followed = bytes.get(next + blanks).is_some_and(|byte| !matches!(byte, b'\n' | b'\r'));
        if before.ends_with(is_space) && is_followed {
            next += blanks;
        } else {
            cut -= before.len() - trim_end(before).len();
        }
        code.push_str(&text[from.min(cut)..cut]);
        from = next;
        if word_at(cut.checked_sub(1)) && word_at(Some(from)) {
            code.push(' ');
        }
    }
    if from == 0 {
        return text.into();
    }
    code.push_str(&text[from..]);
    code.into()
}

/// Whether the body of a node runs when it is called, and not when the file loads.
///
// port: src/extractors/shared/node-helpers.ts#FUNCTION_NODE@e8260cea9b5a
pub fn is_function(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[
        k.function_declaration,
        k.function_expression,
        k.arrow_function,
        k.method_definition,
        k.generator_function_declaration,
        k.generator_function,
    ])
}

/// The function that a node stands in, nothing at the top of a module.
///
// port: src/extractors/shared/node-helpers.ts#enclosingFunctionNode@892057491e10
pub fn enclosing_function_node<'t>(_: &Index<'t>, node: Node<'t>) -> Option<Node<'t>> {
    node.around().find(|node| is_function(*node))
}

/// The names that a function binds as parameters, in their order. One that is taken apart is empty.
///
// port: src/extractors/shared/node-helpers.ts#paramNames@49fce24bb8b7
pub fn param_names<'t>(_: &Index<'t>, function: Node<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if let Some(single) = function.child(f.parameter) {
        return vec![single.text().into()];
    }
    let Some(list) = function.child(f.parameters) else { return Vec::new() };
    let parameters = list.named_children().filter(|parameter| !parameter.is(k.comment));
    let patterns = parameters.map(|parameter| parameter.child(f.pattern).unwrap_or(parameter));
    let names = patterns.map(|pattern| if pattern.is(k.assignment_pattern) { pattern.child(f.left) } else { Some(pattern) });
    names.map(|name| name.filter(|name| name.is(k.identifier)).map_or("", Node::text).into()).collect()
}

/// What a call is given, the comments between too.
///
// port: src/extractors/plugins/javascript/cdk-resources.ts#args@b1847c6ab2db
// port: src/extractors/plugins/javascript/routes/cdk.ts#args@d9a14ab40528
// port: src/extractors/plugins/javascript/entry-points.ts#args@d9a14ab40528
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#args@d9a14ab40528
pub fn given(call: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    call.child(fields().arguments).into_iter().flat_map(Node::named_children)
}

/// The expression under `x as T`, `x satisfies T`, `(x)` and `x!`.
///
// port: src/extractors/shared/node-helpers.ts#unwrapExpression@aa54fa79b568
pub fn unwrap_expression<'t>(_: &Index<'t>, node: Option<Node<'t>>) -> Option<Node<'t>> {
    let k = kinds();
    node?.under(&[k.as_expression, k.satisfies_expression, k.parenthesized_expression, k.non_null_expression])
}

/// The expression in parentheses.
///
// port: src/extractors/shared/node-helpers.ts#unwrapParenthesized@02d1d5d797e2
pub fn unwrap_parenthesized(node: Node<'_>) -> Option<Node<'_>> {
    node.under(&[kinds().parenthesized_expression])
}

/// The text of a string literal, also under `as const`, `satisfies`, parentheses and `!`. With `holes` a template that has some
/// is one too, as it is written, and with `replace` what stands under `.replace('{id}', id)`.
///
// port: src/extractors/shared/node-helpers.ts#literalString@eb1c135569ca
pub fn literal_string<'t>(index: &Index<'t>, node: Option<Node<'t>>, holes: bool, replace: bool) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut node = unwrap_expression(index, node)?;
    while replace && node.is(k.call_expression) {
        let callee = node.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("replace"));
        let Some(callee) = callee else { break };
        node = unwrap_expression(index, callee.child(f.object))?;
    }
    let is_whole = || holes || !node.named_children().any(|part| part.is(k.template_substitution));
    (node.is(k.string) || (node.is(k.template_string) && is_whole())).then(|| strip_quotes(node.text()).into())
}

/// The word that says who may use a declaration.
///
// port: src/extractors/shared/node-helpers.ts#getVisibility@431e522dde24
pub fn get_visibility<'t>(_: &Index<'t>, node: Node<'t>) -> Option<&'static str> {
    let f = fields();
    // The word stands in the head, before the name or the body, never in a member: a public class with a private field is public.
    let end = node.child(f.name).or_else(|| node.child(f.body));
    let head = end.map_or(node.text(), |end| &node.text()[..end.start() - node.start()]);
    let mut head: Text = head.into();
    if head.contains('@') {
        head = js_regex!(r"@[\w.]+(?:\s*\((?:[^()]|\([^()]*\))*\))?", "g").replace(&*head, "").into();
    }
    let head = if end.is_some() { &*head } else { head.split(['{', '(', '=', ';']).next().unwrap_or_default() };
    let word = js_regex!(r"\b(private|protected|public)\b").first_group(head)?;
    ["private", "protected", "public"].into_iter().find(|visibility| *visibility == word)
}

/// The decorators before a node, as they are written behind the `@`. They belong to what comes right behind them: a comment
/// between two of them is part of the run, any other named node ends it.
///
// port: src/extractors/shared/node-helpers.ts#extractJsDecorators@4098695074eb
pub fn extract_js_decorators<'t>(_: &Index<'t>, node: Node<'t>) -> Vec<Text<'t>> {
    let before = std::iter::successors(node.previous_named_sibling(), |sibling| sibling.previous_named_sibling());
    let run = before.take_while(|sibling| sibling.is_one_of(&[kinds().decorator, kinds().comment])).filter(|sibling| sibling.is(kinds().decorator));
    let written = |decorator: Node<'t>| {
        let named = decorator.child_at(1).map_or_else(|| decorator.text().strip_prefix('@').unwrap_or(decorator.text()), Node::text);
        named.into()
    };
    let mut decorators: Vec<Text> = run.map(written).collect();
    decorators.reverse();
    decorators
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    #[test]
    fn the_code_of_a_node_has_no_comments() {
        with_tree("club /* home */ .kick( // hard\n ball)", |index| {
            let call = first(index, kinds().call_expression);
            let code = code_text(index, call);
            assert!(code.contains(".kick(") && !code.contains("home") && !code.contains("hard"), "{code}");
        });
    }

    #[test]
    fn a_literal_is_read_under_its_wrappers() {
        for (text, holes, replace, expected) in [
            ("('/clubs' as const)", false, false, Some("/clubs")),
            ("`/clubs`", false, false, Some("/clubs")),
            ("`/clubs/${id}`", false, false, None),
            ("`/clubs/${id}`", true, false, Some("/clubs/${id}")),
            ("'/clubs/{id}'.replace('{id}', id)", false, false, None),
            ("'/clubs/{id}'.replace('{id}', id)", false, true, Some("/clubs/{id}")),
            ("club", false, false, None),
        ] {
            with_tree(&format!("kick({text})"), |index| {
                let given = first(index, kinds().arguments).named_child(0);
                assert_eq!(literal_string(index, given, holes, replace).as_deref(), expected, "{text}");
            });
        }
    }

    #[test]
    fn a_member_says_who_may_use_it_and_how_it_is_decorated() {
        with_tree("class Club { @Input('private') public home = 1; @On('goal') // loud\n @Once() private kick() { public; } away() {} }", |index| {
            let members: Vec<_> = first(index, kinds().class_body)
                .named_children()
                .filter(|member| member.is_one_of(&[kinds().public_field_definition, kinds().method_definition]))
                .collect();
            assert_eq!(members.iter().map(|member| get_visibility(index, *member)).collect::<Vec<_>>(), [Some("public"), Some("private"), None]);
            assert_eq!(extract_js_decorators(index, members[1]), ["On('goal')", "Once()"]);
            assert!(extract_js_decorators(index, members[2]).is_empty());
        });
    }

    #[test]
    fn a_function_has_its_names_and_the_one_around_it() {
        with_tree("function kick(ball, { far }: Aim, hard = 1, ...rest) { return ball + 0; }", |index| {
            let function = first(index, kinds().function_declaration);
            assert_eq!(param_names(index, function)[0], "ball");
            assert!(enclosing_function_node(index, at(index, "ball + 0")) == Some(function) && enclosing_function_node(index, function).is_none());
        });
    }
}
