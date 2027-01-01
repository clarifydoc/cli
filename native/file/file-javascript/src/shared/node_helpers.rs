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

/// A key without a quote before it and one behind it: `replace(/^['"]|['"]$/g, "")`.
pub fn without_quote_marks(key: &str) -> &str {
    let key = key.strip_prefix(['\'', '"']).unwrap_or(key);
    key.strip_suffix(['\'', '"']).unwrap_or(key)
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
fn code_of_span<'t>(index: &Index<'t>, start: usize, end: usize) -> Text<'t> {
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
// port: src/extractors/plugins/javascript/vuex-factories.ts#FUNCTION_TYPES@9780072c94b7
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

/// A function that is written as a value and has no `*`.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#FUNCTION_EXPRESSIONS@abc52f5e76ab
// port: src/extractors/plugins/javascript/reactive-cells.ts#FUNCTION_VALUES@81aeb1f71a69
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#FUNCTION_NODE_TYPES@4e385de179ba
// port: src/extractors/plugins/javascript/test-cases.ts#isFunction@791ac3538f96
pub fn is_function_expression(node: Node) -> bool {
    node.is_one_of(&[kinds().arrow_function, kinds().function_expression])
}

/// `function play() {…}`, also with a `*`.
pub fn is_function_declaration(node: Node) -> bool {
    node.is_one_of(&[kinds().function_declaration, kinds().generator_function_declaration])
}

/// A class, declared or written as a value.
///
// port: src/extractors/plugins/javascript/load-time.ts#CLASSES@0c652a44b778
pub fn is_class(node: Node) -> bool {
    node.is_one_of(&[kinds().class_declaration, kinds().class, kinds().abstract_class_declaration])
}

/// The parentheses around a node, the outermost ones, or the node itself.
pub fn with_brackets(node: Node<'_>) -> Node<'_> {
    node.around().take_while(|around| around.is(kinds().parenthesized_expression)).last().unwrap_or(node)
}

/// Whether a node is what a call calls.
pub fn is_callee(node: Node) -> bool {
    node.parent().is_some_and(|call| call.is(kinds().call_expression) && call.child(fields().function) == Some(node))
}

/// A name or a member: `kick`, `club.kick`.
pub fn is_reference(node: Node) -> bool {
    node.is_one_of(&[kinds().identifier, kinds().member_expression])
}

/// The function that a node stands in, nothing at the top of a module.
///
// port: src/extractors/shared/node-helpers.ts#enclosingFunctionNode@892057491e10
pub fn enclosing_function_node<'t>(node: Node<'t>) -> Option<Node<'t>> {
    node.around().find(|node| is_function(*node))
}

/// The parameters of a function: its list, or the one name before the arrow.
///
// port: src/extractors/plugins/javascript/angularjs.ts#paramsOf@2411c4024d31
pub fn parameter_list(function: Node<'_>) -> Option<Node<'_>> {
    function.child(fields().parameters).or_else(|| function.child(fields().parameter))
}

/// The first parameter of a function, as it is written.
pub fn first_parameter(function: Node<'_>) -> Option<Node<'_>> {
    let list = function.child(fields().parameters);
    list.and_then(|list| list.named_child(0)).or_else(|| function.child(fields().parameter))
}

/// What the parameter with this number is bound to, from 0: its name or its pattern, without its type.
pub fn nth_parameter(function: Node<'_>, number: usize) -> Option<Node<'_>> {
    let list = function.child(fields().parameters);
    let parameter = list.and_then(|list| list.named_child(number)).or_else(|| function.child(fields().parameter).filter(|_| number == 0))?;
    if parameter.is(kinds().required_parameter) {
        parameter.child(fields().pattern)
    } else {
        Some(parameter)
    }
}

/// The name in `this.name`.
pub fn own_member(node: Node<'_>) -> Option<&str> {
    node.child_of(fields().object, kinds().this).filter(|_| node.is(kinds().member_expression))?;
    node.text_of(fields().property)
}

/// The names that a function binds as parameters, in their order. One that is taken apart is empty.
///
// port: src/extractors/shared/node-helpers.ts#paramNames@49fce24bb8b7
pub fn param_names<'t>(function: Node<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    if let Some(single) = function.child(f.parameter) {
        return vec![single.text().into()];
    }
    let Some(list) = function.child(f.parameters) else { return Vec::new() };
    let patterns = parts_of(list).map(|parameter| parameter.child(f.pattern).unwrap_or(parameter));
    let names = patterns.map(|pattern| if pattern.is(k.assignment_pattern) { pattern.child(f.left) } else { Some(pattern) });
    names.map(|name| name.filter(|name| name.is(k.identifier)).map_or("", Node::text).into()).collect()
}

/// What a member of an object is written under: the key of a pair, the name of a method.
pub fn key_node(member: Node<'_>) -> Option<Node<'_>> {
    member.child(if member.is(kinds().method_definition) { fields().name } else { fields().key })
}

/// What a call calls, where that is a member with this name: `app.use` of `app.use(session)`.
pub fn called_member<'t>(call: Node<'t>, name: &str) -> Option<Node<'t>> {
    let callee = call.child_of(fields().function, kinds().member_expression);
    callee.filter(|callee| callee.text_of(fields().property) == Some(name))
}

/// The name of what is called, of a member its last one: `get` of `club.get()`.
pub fn callee_name(call: Node<'_>) -> Option<&str> {
    let callee = call.child(fields().function)?;
    if callee.is(kinds().member_expression) {
        callee.text_of(fields().property)
    } else {
        Some(callee.text())
    }
}

/// What a call is given, the comments between too.
///
// port: src/extractors/plugins/javascript/cdk-resources.ts#args@b1847c6ab2db
// port: src/extractors/plugins/javascript/routes/cdk.ts#args@d9a14ab40528
// port: src/extractors/plugins/javascript/entry-points.ts#args@d9a14ab40528
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#args@d9a14ab40528
// port: src/extractors/plugins/javascript/di-bindings.ts#argsOf@22bc84a9dd85
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#argsOf@d9a14ab40528
pub fn given(call: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    call.child(fields().arguments).into_iter().flat_map(Node::named_children)
}

/// The first of them.
///
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#firstArg@804e55192640
pub fn first_given(call: Node<'_>) -> Option<Node<'_>> {
    call.child(fields().arguments)?.named_child(0)
}

/// The children of a node that are no comments.
pub fn parts_of(node: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    node.named_children().filter(|part| !part.is(kinds().comment))
}

/// What a call is given, without the comments between.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#argumentsOf@acb37698c999
pub fn arguments_of(call: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    call.child(fields().arguments).into_iter().flat_map(parts_of)
}

/// The first argument of a call.
///
// port: src/extractors/plugins/javascript/held-functions.ts#firstArgument@0b01f54004a1
pub fn first_argument(call: Node<'_>) -> Option<Node<'_>> {
    arguments_of(call).next()
}

/// The expression under `x as T`, `x satisfies T`, `(x)` and `x!`.
///
// port: src/extractors/shared/node-helpers.ts#unwrapExpression@aa54fa79b568
// port: src/extractors/plugins/javascript/library-callbacks.ts#unwrap@585d4c60bbc5
// port: src/extractors/plugins/javascript/library-callbacks.ts#WRAPPERS@271bc0736f60
// port: src/extractors/plugins/javascript/member-values.ts#WRAPPERS@271bc0736f60
// port: src/extractors/plugins/javascript/functions-classes.ts#unwrapValue@b1b2be830818
// port: src/extractors/plugins/javascript/functions-classes.ts#VALUE_WRAPPERS@84150f05f121
pub fn unwrap_expression<'t>(node: Option<Node<'t>>) -> Option<Node<'t>> {
    let k = kinds();
    node?.under(&[k.as_expression, k.satisfies_expression, k.parenthesized_expression, k.non_null_expression])
}

/// The expression under `x as T`, `x satisfies T` and `(x)`, not under `x!`.
// port: src/extractors/plugins/javascript/functions-classes.ts#typeOnlyUnwrapped@fe88ef9c7ed5
pub fn untyped(value: Node<'_>) -> Option<Node<'_>> {
    value.under(&[kinds().as_expression, kinds().satisfies_expression, kinds().parenthesized_expression])
}

/// The expression in parentheses.
///
// port: src/extractors/shared/node-helpers.ts#unwrapParenthesized@02d1d5d797e2
// port: src/extractors/plugins/javascript/value-capture.ts#unparenthesized@1a14012aa321
pub fn unwrap_parenthesized(node: Node<'_>) -> Option<Node<'_>> {
    node.under(&[kinds().parenthesized_expression])
}

/// What stands in one pair of parentheses, or the node itself.
pub fn without_brackets(node: Node<'_>) -> Option<Node<'_>> {
    if node.is(kinds().parenthesized_expression) {
        node.named_child(0)
    } else {
        Some(node)
    }
}

/// Whether an object or a list takes in another one: `{ ...club }`.
pub fn has_spread(node: Node) -> bool {
    node.named_children().any(|member| member.is(kinds().spread_element))
}

/// What an assignment, `+=` or `++` gives a value.
pub fn written_target(node: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    if node.is(k.update_expression) {
        return node.child(f.argument);
    }
    node.child(f.left).filter(|_| node.is_one_of(&[k.assignment_expression, k.augmented_assignment_expression]))
}

/// What a statement declares, exported or not. An `export` of something else declares nothing.
pub fn declared_by(statement: Node<'_>) -> Option<Node<'_>> {
    if statement.is(kinds().export_statement) {
        statement.child(fields().declaration)
    } else {
        Some(statement)
    }
}

/// `let`, `const` or `var`.
pub fn declares_variables(node: Node) -> bool {
    node.is_one_of(&[kinds().lexical_declaration, kinds().variable_declaration])
}

/// The variables of such a statement: a name or a pattern each, with its value.
pub fn declarators(declaration: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    declaration.named_children().filter(|child| child.is(kinds().variable_declarator))
}

/// The same of any statement: one that declares no variables has none.
pub fn declared_variables(statement: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    Some(statement).filter(|statement| declares_variables(*statement)).into_iter().flat_map(declarators)
}

/// The `import` statements at the top of the file.
pub fn import_statements<'t>(index: &Index<'t>) -> impl Iterator<Item = Node<'t>> {
    index.tree.root().named_children().filter(|statement| statement.is(kinds().import_statement))
}

/// Whether a declaration is one with `const`.
pub fn declares_constants(declaration: Node) -> bool {
    declaration.is(kinds().lexical_declaration) && declaration.child_at(0).is_some_and(|word| word.is_word("const"))
}

/// What the blocks around a place and the file declare, the nearest block first.
pub fn declarations_around(site: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    let blocks = site.around().filter(|around| around.is_one_of(&[kinds().statement_block, kinds().program]));
    blocks.flat_map(Node::named_children).filter_map(declared_by)
}

/// The text of a string literal, also under `as const`, `satisfies`, parentheses and `!`. With `holes` a template that has some
/// is one too, as it is written, and with `replace` what stands under `.replace('{id}', id)`.
///
// port: src/extractors/shared/node-helpers.ts#literalString@eb1c135569ca
pub fn literal_string<'t>(node: Option<Node<'t>>, holes: bool, replace: bool) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut node = unwrap_expression(node)?;
    while replace && node.is(k.call_expression) {
        let Some(callee) = called_member(node, "replace") else { break };
        node = unwrap_expression(callee.child(f.object))?;
    }
    let is_whole = || holes || !node.named_children().any(|part| part.is(k.template_substitution));
    (node.is(k.string) || (node.is(k.template_string) && is_whole())).then(|| strip_quotes(node.text()).into())
}

/// A string, or a template without a hole.
pub fn is_whole_text(node: Node) -> bool {
    let k = kinds();
    node.is(k.string) || (node.is(k.template_string) && !node.named_children().any(|part| part.is(k.template_substitution)))
}

/// What a string holds, or a template in which no `${` is written, not even behind a `\`.
pub fn text_without_hole(node: Node<'_>) -> Option<&str> {
    let is_text = node.is(kinds().string) || (node.is(kinds().template_string) && !node.text().contains("${"));
    is_text.then(|| strip_quotes(node.text()))
}

/// The text of a string literal that has no holes.
///
// port: src/extractors/plugins/javascript/cdk-resources.ts#str@82cb30920ce3
// port: src/extractors/plugins/javascript/routes/cdk.ts#str@82cb30920ce3
// port: src/extractors/plugins/javascript/dev-proxies.ts#stringValue@290b6bb84ae8
// port: src/extractors/plugins/javascript/kubb.ts#stringOf@290b6bb84ae8
pub fn plain_string(node: Option<Node<'_>>) -> Option<Text<'_>> {
    literal_string(node, false, false)
}

/// The word that says who may use a declaration.
///
// port: src/extractors/shared/node-helpers.ts#getVisibility@431e522dde24
pub fn get_visibility<'t>(node: Node<'t>) -> Option<&'static str> {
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
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractDecorators@4a03e38652ce
pub fn extract_js_decorators<'t>(node: Node<'t>) -> Vec<Text<'t>> {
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
    fn a_key_loses_one_quote_at_each_end() {
        for text in ["'club'", "\"club\"", "club", "'club", "club\"", "''club''", "'", "''", "", "🏆'"] {
            assert_eq!(without_quote_marks(text), js_regex!(r#"^['"]|['"]$"#, "g").replace(text, ""), "{text}");
        }
    }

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
                assert_eq!(literal_string(given, holes, replace).as_deref(), expected, "{text}");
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
            assert_eq!(members.iter().map(|member| get_visibility(*member)).collect::<Vec<_>>(), [Some("public"), Some("private"), None]);
            assert_eq!(extract_js_decorators(members[1]), ["On('goal')", "Once()"]);
            assert!(extract_js_decorators(members[2]).is_empty());
        });
    }

    #[test]
    fn a_function_has_its_names_and_the_one_around_it() {
        with_tree("function kick(ball, { far }: Aim, hard = 1, ...rest) { return ball + 0; }", |index| {
            let function = first(index, kinds().function_declaration);
            assert_eq!(param_names(function)[0], "ball");
            assert!(enclosing_function_node(at(index, "ball + 0")) == Some(function) && enclosing_function_node(function).is_none());
        });
    }
}
