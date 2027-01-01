//! What the names of a file hold where they are used: the values they are declared with, and what is given to them later.

use file_tree::Node;
use lookup::LookupMap;

use crate::index::Index;
use crate::mentions::mentions;
use crate::records::Text;
use crate::shared::node_helpers::{enclosing_function_node, is_function};
use crate::shared::value_resolver::{fold_value, to_app_relative_url, FoldOptions};
use crate::syntax::{fields, kinds, Steps};
use crate::value_capture::ast_to_value_expr;

use super::ResolvedUrl;
use crate::data_sources::stores::looks_like_url;

/// A name and the node that it is written in: a function, or [`MODULE`].
type Place<'t> = (&'t str, usize);

/// What stands outside of all functions.
const MODULE: usize = usize::MAX;

/// Where the names of a file are written, each list in the order of the text.
#[derive(Default)]
pub struct Written<'t> {
    /// The declarations with a value.
    values: LookupMap<Place<'t>, Vec<Node<'t>>>,
    /// Those whose value is `new URL(…)`.
    addresses: LookupMap<Place<'t>, Vec<Node<'t>>>,
    /// The declarations, loops and assignments.
    all: LookupMap<Place<'t>, Vec<Node<'t>>>,
    /// The first declaration of a name among the statements of a block or of the program.
    of_blocks: LookupMap<Place<'t>, Node<'t>>,
}

fn place_of(function: Option<Node>) -> usize {
    function.map_or(MODULE, Node::index)
}

fn is_sign(node: Node) -> bool {
    node.children().next().is_none()
}

// port: src/extractors/plugins/javascript/data-sources.ts#UrlBindings.constructor@7245c5fd5cc7
pub fn written<'t>(index: &Index<'t>) -> Written<'t> {
    let (k, f) = (kinds(), fields());
    let mut written = Written::default();
    let mut functions: Vec<Node> = Vec::new();
    for node in index.tree.nodes() {
        while functions.last().is_some_and(|function| function.end_index() <= node.index()) {
            functions.pop();
        }
        let place = place_of(functions.last().copied());
        if is_function(node) {
            functions.push(node);
        }
        let is_declared = node.is(k.variable_declarator);
        if !is_declared && !node.is_one_of(&[k.for_in_statement, k.assignment_expression, k.augmented_assignment_expression]) {
            continue;
        }
        let Some(name) = node.child(if is_declared { f.name } else { f.left }).filter(|name| is_sign(*name)) else { continue };
        written.all.entry((name.text(), place)).or_default().push(node);
        if !is_declared {
            continue;
        }
        let statement = node.parent().filter(|parent| parent.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
        if let Some(block) = statement.and_then(Node::parent).filter(|block| block.is_one_of(&[k.statement_block, k.program])) {
            written.of_blocks.entry((name.text(), block.index())).or_insert(node);
        }
        if let Some(value) = node.child(f.value).filter(|_| name.is(k.identifier)) {
            written.values.entry((name.text(), place)).or_default().push(node);
            if is_address(value) {
                written.addresses.entry((name.text(), place)).or_default().push(node);
            }
        }
    }
    written
}

/// `new URL(…)`.
pub fn is_address(node: Node) -> bool {
    node.is(kinds().new_expression) && node.text_of(fields().constructor) == Some("URL")
}

fn before<'a, 't>(list: Option<&'a Vec<Node<'t>>>, at: Node) -> &'a [Node<'t>] {
    list.map_or(&[], |list| &list[..list.partition_point(|node| node.start() < at.start())])
}

/// The functions around a node, the nearest first.
fn functions_around<'t>(at: Node<'t>) -> impl Iterator<Item = Node<'t>> {
    at.around().filter(|around| is_function(*around))
}

/// The declaration of the name that holds at a node: the last one before it in the function around it or in one further out,
/// but not past a parameter of the same name. A module has run before its functions do: there the first one counts also where
/// it stands below.
///
// port: src/extractors/plugins/javascript/data-sources.ts#UrlBindings.binding@3b6b76f1e676
fn binding<'t>(index: &Index<'t>, name: &str, at: Node<'t>) -> Option<Node<'t>> {
    let values = &index.request_facts().written(index).values;
    for function in functions_around(at) {
        if let Some(last) = before(values.get(&(name, function.index())), at).last() {
            return Some(*last);
        }
        if declares_param(function, name) {
            return None;
        }
    }
    let of_module = values.get(&(name, MODULE));
    before(of_module, at).last().or_else(|| of_module?.first()).copied()
}

/// The value that a name is declared with, where it is used.
///
// port: src/extractors/plugins/javascript/data-sources.ts#UrlBindings.valueOf@2c4ebe8a0efc
pub fn value_of<'t>(index: &Index<'t>, name: &str, at: Node<'t>) -> Option<Node<'t>> {
    binding(index, name, at)?.child(fields().value)
}

/// The address that this value comes to. What stands before the path is left out where it is a setting.
///
// port: src/extractors/plugins/javascript/data-sources.ts#UrlBindings.lookup@3e8b115ad8a1
pub fn address_of<'t>(index: &Index<'t>, name: &str, at: Node<'t>) -> Option<ResolvedUrl<'t>> {
    let declarator = binding(index, name, at)?;
    let folded = index.request_facts().folded.of(declarator, || folded(index, declarator.child(fields().value)));
    (*folded).clone()
}

// port: src/extractors/plugins/javascript/data-sources.ts#UrlBindings.fold@06f481097835
fn folded<'t>(index: &Index<'t>, value: Option<Node<'t>>) -> Option<ResolvedUrl<'t>> {
    let scope = index.request_facts().scope(index);
    let folded = fold_value(&ast_to_value_expr(index, value, true), scope, FoldOptions::default());
    let (url, base_env) = match folded.text? {
        Text::Borrowed(text) => {
            let address = to_app_relative_url(text);
            (address.url, address.base_env)
        }
        Text::Owned(text) => {
            let address = to_app_relative_url(&text);
            (address.url.into_owned().into(), address.base_env.map(|base| base.into_owned().into()))
        }
    };
    looks_like_url(&url).then(|| ResolvedUrl { base_env, ..ResolvedUrl::of(url, folded.confidence) })
}

/// What is written to a name in the function around a node, up to the node, and this function.
pub fn written_before<'t>(index: &Index<'t>, name: &str, at: Node<'t>) -> Vec<Node<'t>> {
    let function = enclosing_function_node(index, at);
    let all = &index.request_facts().written(index).all;
    before(all.get(&(name, place_of(function))), at).to_vec()
}

/// The path of the `URL` that an argument stands for: `url`, `url.href`, `url.toString()`, `String(url)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#urlObjectPath@6fc1773cb00e
// port: src/extractors/plugins/javascript/data-sources.ts#findUrlConstruction@d221faa1204f
pub fn url_object_path<'t>(index: &Index<'t>, argument: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let member = |node: Node<'t>, name: &str| (node.is(k.member_expression) && node.text_of(f.property) == Some(name)).then(|| node.child(f.object)).flatten();
    let name = if argument.is(k.call_expression) {
        let callee = argument.child(f.function)?;
        if callee.is(k.identifier) && callee.text() == "String" {
            argument.child(f.arguments)?.named_child(0)
        } else {
            member(callee, "toString")
        }
    } else if argument.is(k.identifier) {
        Some(argument)
    } else {
        member(argument, "href")
    };
    let name = name.filter(|name| name.is(k.identifier))?.text();
    let addresses = &index.request_facts().written(index).addresses;
    let around = argument.around().filter(|around| is_function(*around) || around.is(k.program));
    let mut places = around.map(|around| if around.is(k.program) { MODULE } else { around.index() });
    places.find_map(|place| before(addresses.get(&(name, place)), argument).last()?.child(f.value)?.child(f.arguments)?.named_child(0))
}

/// The value of the declaration of a name in the nearest block around it that has one before it.
///
// port: src/extractors/plugins/javascript/data-sources.ts#localInitializer@c45d1f60c3d8
pub fn local_initializer<'t>(index: &Index<'t>, at: Node<'t>) -> Option<Node<'t>> {
    let (k, name) = (kinds(), at.text());
    let of_blocks = &index.request_facts().written(index).of_blocks;
    let mut blocks = at.around().filter(|around| around.is_one_of(&[k.statement_block, k.program]));
    let starts_before = |declarator: &&Node| declarator.parent().is_some_and(|statement| statement.start() < at.start());
    blocks.find_map(|block| of_blocks.get(&(name, block.index())).filter(starts_before))?.child(fields().value)
}

/// Whether a function takes a parameter of this name, also within a pattern.
///
// port: src/extractors/plugins/javascript/data-sources.ts#declaresParam@62939361e12a
pub fn declares_param(function: Node<'_>, name: &str) -> bool {
    let f = fields();
    let Some(taken) = function.child(f.parameters).or_else(|| function.child(f.parameter)) else { return false };
    if taken.is(kinds().identifier) {
        return taken.text() == name;
    }
    name.is_empty() || mentions(taken.text(), name)
}

/// Whether a function around a node takes a parameter of this name.
///
// port: src/extractors/plugins/javascript/data-sources.ts#declaredParamInScope@b7e0d932b69f
pub fn declared_param_in_scope(name: &str, at: Node<'_>) -> bool {
    functions_around(at).any(|function| declares_param(function, name))
}

/// The nearest function around a node that takes the parameter.
pub fn function_with_param<'t>(name: &str, at: Node<'t>) -> Option<Node<'t>> {
    functions_around(at).find(|function| declares_param(*function, name))
}

/// Whether a declaration begins with `const`.
pub fn is_const(declarator: Node) -> bool {
    declarator.parent().and_then(|statement| statement.child_at(0)).is_some_and(|word| word.is_word("const"))
}
