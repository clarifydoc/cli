//! How values that can be called go through a body: from name to name, through members, elements, arguments and results.
//!
//! Nothing is resolved here: a step states names as they are written, and the linker joins the steps into the call that runs a
//! value in the end. A cell that no name of the text has stands in angle brackets.

use file_core::Record;
use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::Writer;

use crate::arg_origins::{first_argument, parts_of};
use crate::block_scope::{
    bound_at_site, bound_below_module_at, bound_in_function_at, callback_parameter_at, declaration_at, parameter_around, parameters_of, rebound_before,
    span_of, NameSet,
};
use crate::call_verb::received_arguments;
use crate::dispatch_maps::{dispatch_map_callee, dispatch_map_member};
use crate::held_functions::{held_function, may_be_assigned};
use crate::iife_locals::is_function_value;
use crate::index::{Index, Names, Skip};
use crate::node_utils::is_name;
use crate::records::{Call, Cell, Flow, Invoked, Param, Text};
use crate::shared::call_graph::generic_resolve_call_name;
use crate::shared::destructuring::destructured_props;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: jsx_attribute, jsx_opening_element, jsx_self_closing_element;
        fields: ;
    }
}

#[derive(Default)]
pub struct ValueFlow<'t> {
    pub facts: Vec<Flow<'t>>,
    pub extra_calls: Vec<Call<'t>>,
    /// Names that hold a value for a moment, each with its type.
    pub typed_temps: Vec<(Text<'t>, Text<'t>)>,
}

/// The names of the module's top level that hold no function, and what the file writes into them.
#[derive(Default)]
pub struct ModuleFlow<'t> {
    facts: Vec<Flow<'t>>,
    names: NameSet<'t>,
    written: Names<'t>,
}

/// A copy from it marks a name as bound to an object or a list.
///
// port: src/extractors/plugins/javascript/value-flow.ts#LITERAL@740887282dc8
const LITERAL: &str = "<literal>";

/// A copy from it says that a value is known in part only.
///
// port: src/extractors/plugins/javascript/value-flow.ts#UNREAD@d6a4339193bc
const UNREAD: &str = "<unread>";

/// How deep a path of members is followed.
///
// port: src/extractors/plugins/javascript/value-flow.ts#MAX_DEPTH@10d4ee0a00df
const MAX_DEPTH: usize = 3;

// port: src/extractors/plugins/javascript/value-flow.ts#DECLARATIONS@1f18b97a89b7
fn is_declaration(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration, k.class, k.method_definition])
}

// port: src/extractors/plugins/javascript/value-flow.ts#NOT_VALUES@dbe1cf4acb49
fn is_no_value(name: &str) -> bool {
    matches!(name, "undefined" | "NaN" | "Infinity" | "arguments")
}

// port: src/extractors/plugins/javascript/value-flow.ts#LIST_WRITERS@68c372c6bb7d
fn writes_to_list(method: &str) -> bool {
    matches!(method, "push" | "unshift" | "add" | "append" | "enqueue")
}

// port: src/extractors/plugins/javascript/value-flow.ts#ELEMENT_CALLBACKS@b613b7a009af
fn hands_each_element(method: &str) -> bool {
    matches!(method, "forEach" | "map" | "filter" | "some" | "every" | "find" | "findLast" | "flatMap")
}

// port: src/extractors/plugins/javascript/value-flow.ts#CONTAINER_CTORS@f1c875433192
fn makes_container(class: &str) -> bool {
    matches!(class, "Map" | "Set" | "WeakMap" | "WeakSet" | "Array")
}

/// A branch that may hold a function which the walk has no name for.
///
// port: src/extractors/plugins/javascript/value-flow.ts#MAY_HOLD@2f90ed74a9f9
fn may_hold(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.call_expression, k.await_expression, k.identifier, k.member_expression, k.subscript_expression])
}

/// Calls whose result stands for the first value that they are handed.
///
// port: src/extractors/plugins/javascript/value-flow.ts#VALUE_WRAPPERS@9f8d1fc75cf4
fn gives_back_its_value(name: &str) -> bool {
    matches!(name, "reactive" | "shallowReactive" | "readonly" | "shallowReadonly" | "markRaw" | "createContext" | "proxy" | "freeze")
}

/// Calls that read what a context holds.
///
// port: src/extractors/plugins/javascript/value-flow.ts#CONTEXT_READS@c1ce8bc205a1
fn reads_context(name: &str) -> bool {
    matches!(name, "useContext" | "inject")
}

/// Calls whose one type argument is the type of the first value that they are handed.
///
// port: src/extractors/plugins/javascript/value-flow.ts#TYPED_VALUE_CALLS@712b5f56002c
fn types_its_value(name: &str) -> bool {
    matches!(name, "useState" | "useRef" | "ref" | "shallowRef" | "reactive" | "signal" | "createSignal" | "createContext" | "atom" | "writable")
}

/// Whether a type is of data, never of a function.
///
// port: src/extractors/plugins/javascript/value-flow.ts#DATA_TYPE@2c4a36d430f3
fn is_data_type(of: &str) -> bool {
    js_regex!(r"^(?:string|number|boolean|bigint|symbol|null|undefined|never|void|Date|Error|RegExp|Buffer|Uint8Array|Request|Response)\b|\[\]$|^(?:Array|Record|Promise|Set|Map)<").test(of)
}

// port: src/extractors/plugins/javascript/value-flow.ts#unwrap@dc9d40fbab60
// port: src/extractors/plugins/javascript/value-flow.ts#WRAPPERS@55ceb50baf1e
fn unwrap(node: Option<Node<'_>>) -> Option<Node<'_>> {
    let k = kinds();
    node?.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression, k.type_assertion, k.await_expression])
}

/// The key of an object as a name; none for one that is worked out or that is missing.
///
// port: src/extractors/plugins/javascript/value-flow.ts#keyOf@d57964976b05
fn name_of_key(key: Option<Node<'_>>) -> Option<&str> {
    let key = key?;
    if key.is(kinds().property_identifier) {
        return Some(key.text()).filter(|name| !name.is_empty());
    }
    if !key.is(kinds().string) {
        return None;
    }
    let text = unquoted(key.text());
    is_name(text).then_some(text)
}

/// The keys that a part of an object writes, or of a tag; none where it may write any.
///
// port: src/extractors/plugins/javascript/value-flow.ts#writtenKeys@29c3cf264b7e
fn written_keys<'t>(part: Node<'t>) -> Option<Vec<&'t str>> {
    let (k, f) = (kinds(), fields());
    let kind = part.kind();
    if kind == more::kinds().jsx_attribute {
        return Some(part.named_child(0).filter(|key| key.is(k.property_identifier)).map(Node::text).into_iter().collect());
    }
    if kind == k.shorthand_property_identifier {
        return Some(vec![part.text()]);
    }
    if kind == k.pair || kind == k.method_definition {
        let key = part.child(if kind == k.pair { f.key } else { f.name });
        return (!key.is_some_and(|key| key.is(k.computed_property_name))).then(|| name_of_key(key).into_iter().collect());
    }
    if kind == k.jsx_expression {
        return part.named_child(0).filter(|inner| inner.is(k.spread_element)).map_or_else(|| Some(Vec::new()), written_keys);
    }
    if kind == k.spread_element {
        let literal = unwrap(part.named_child(0)).filter(|literal| literal.is(k.object))?;
        let mut keys = Vec::new();
        for member in literal.named_children() {
            keys.extend(written_keys(member)?);
        }
        return Some(keys);
    }
    Some(Vec::new())
}

/// What a part of an object leaves in it.
struct Left<'t> {
    /// Its keys that no later part writes again.
    keys: Vec<&'t str>,
    /// A later part may write any key.
    replaceable: bool,
}

/// The value that is written last under a key is the one that is held. Read once, from the end.
///
// port: src/extractors/plugins/javascript/value-flow.ts#lastWrites@0e1e13fd4b13
fn last_writes<'t>(parts: &[Node<'t>]) -> Vec<Left<'t>> {
    let mut later: NameSet = NameSet::default();
    let mut replaceable = false;
    let mut left: Vec<Left> = Vec::with_capacity(parts.len());
    for part in parts.iter().rev() {
        let writes = written_keys(*part);
        let keys = writes.iter().flatten().copied().filter(|key| !later.contains(*key)).collect();
        left.push(Left { keys, replaceable });
        match writes {
            None => replaceable = true,
            Some(writes) => {
                for key in writes {
                    later.insert(key);
                }
            }
        }
    }
    left.reverse();
    left
}

/// `["save"]`: `save`. Any other index means any element.
///
// port: src/extractors/plugins/javascript/value-flow.ts#indexKey@f42f23ae8b60
fn index_key(index: Option<Node<'_>>) -> Option<&str> {
    name_of_key(index.filter(|index| index.is(kinds().string)))
}

fn cell<'t>(name: impl Into<Text<'t>>) -> Cell<'t> {
    Cell { name: name.into(), member: None, module: false }
}

fn member<'t>(name: impl Into<Text<'t>>, member: impl Into<Text<'t>>) -> Cell<'t> {
    Cell { name: name.into(), member: Some(member.into()), module: false }
}

// port: src/extractors/plugins/javascript/value-flow.ts#elementOf@8c23b37637d3
fn element_of<'t>(of: &Cell<'t>) -> Cell<'t> {
    member(of.name.clone(), of.member.as_ref().map_or(Text::Borrowed("[]"), |inner| format!("{inner}[]").into()))
}

// port: src/extractors/plugins/javascript/value-flow.ts#subOf@81fd37a63a02
fn sub_of<'t>(of: &Cell<'t>, key: &'t str) -> Cell<'t> {
    member(of.name.clone(), of.member.as_ref().map_or(Text::Borrowed(key), |inner| format!("{inner}.{key}").into()))
}

fn is_literal(from: &Cell) -> bool {
    from.name == LITERAL
}

/// The names of a function's parameters, those that are plain names.
///
// port: src/extractors/plugins/javascript/value-flow.ts#parameterNames@78734fcdb67c
fn plain_parameters<'t>(function: Node<'t>) -> impl Iterator<Item = &'t str> {
    let (k, f) = (kinds(), fields());
    let list = function.child(f.parameters).or_else(|| function.child(f.parameter));
    let alone = list.filter(|list| list.is(k.identifier));
    let listed = list.filter(|_| alone.is_none()).into_iter().flat_map(Node::named_children);
    let names = listed.filter_map(move |parameter| if parameter.is(k.identifier) { Some(parameter) } else { parameter.child_of(f.pattern, k.identifier) });
    alone.into_iter().chain(names).map(Node::text)
}

/// A function that is written in place, or a call that is handed one: a binding of a function, never a plain name.
///
// port: src/extractors/plugins/javascript/value-flow.ts#isFunctionLike@add8d0385b7b
fn is_function_like(value: Option<Node>) -> bool {
    let Some(value) = unwrap(value) else { return false };
    let takes_function = || {
        value
            .child(fields().arguments)
            .is_some_and(|arguments| arguments.named_children().any(|argument| unwrap(Some(argument)).is_some_and(is_function_value)))
    };
    is_function_value(value) || value.is(kinds().call_expression) && takes_function()
}

// port: src/extractors/plugins/javascript/value-flow.ts#callOf@0ba850593005
fn call_of(node: Option<Node<'_>>) -> Option<Node<'_>> {
    unwrap(node).filter(|node| node.is(kinds().call_expression))
}

/// The function of `run.bind(…)`.
///
// port: src/extractors/plugins/javascript/value-flow.ts#bound@3356c6c3ffaa
fn bound_function(call: Node<'_>) -> Option<Node<'_>> {
    let callee = call.child_of(fields().function, kinds().member_expression)?;
    callee.child(fields().object).filter(|_| callee.text_of(fields().property) == Some("bind"))
}

/// What a call calls by its last name: the method, or the whole callee.
fn called_word(call: Node<'_>) -> Option<&str> {
    let callee = unwrap(call.child(fields().function))?;
    if callee.is(kinds().member_expression) {
        callee.text_of(fields().property)
    } else {
        Some(callee.text())
    }
}

/// The imports of a file that bind names, each with what it binds.
pub fn import_clauses<'t>(index: &Index<'t>) -> impl Iterator<Item = (Node<'t>, Node<'t>)> {
    let statements = index.tree.root().named_children().filter(|statement| statement.is(kinds().import_statement));
    statements.filter_map(|statement| Some((statement, statement.named_children().find(|child| child.is(kinds().import_clause))?)))
}

/// The names that the file can bind to a function.
///
// port: src/extractors/plugins/javascript/value-flow.ts#knownNamesOf@2198c9790758
pub fn known_names<'t>(index: &Index<'t>) -> NameSet<'t> {
    let (k, f) = (kinds(), fields());
    let mut names: Vec<&str> = Vec::new();
    for (_, clause) in import_clauses(index) {
        names.extend(index.below(clause, k.identifier).map(Node::text));
    }
    let named = |node: Node<'t>| node.child(f.name).filter(|name| name.is_one_of(&[k.identifier, k.type_identifier])).map(Node::text);
    for kind in [k.function_declaration, k.generator_function_declaration, k.class_declaration] {
        names.extend(index.of(kind).filter_map(named));
    }
    names.extend(index.of(k.variable_declarator).filter(|declarator| holds_function(*declarator)).filter_map(named));
    names.into_iter().collect()
}

fn holds_function(declarator: Node) -> bool {
    let value = unwrap(declarator.child(fields().value));
    is_function_like(value) || value.is_some_and(|value| value.is(kinds().call_expression) && value.text_of(fields().function) == Some("require"))
}

/// The names in lower case that the file imports from its own project: the objects that other modules hand it.
///
// port: src/extractors/plugins/javascript/value-flow.ts#projectImportsOf@e97bcc12421f
pub fn project_imports<'t>(index: &Index<'t>) -> NameSet<'t> {
    let is_own = |statement: Node<'t>| {
        let source = statement.text_of(fields().source).unwrap_or_default();
        js_regex!(r"^(?:\.{1,2}\/|[@~]\/)").test(source.strip_prefix(['"', '\'']).unwrap_or(source))
    };
    let clauses = import_clauses(index).filter(|(statement, _)| is_own(*statement));
    let names = clauses.flat_map(|(_, clause)| index.below(clause, kinds().identifier)).map(Node::text);
    names.filter(|name| name.starts_with(|first: char| first.is_ascii_lowercase() || first == '_' || first == '$')).collect()
}

/// What the module's own statements do with its names.
///
// port: src/extractors/plugins/javascript/value-flow.ts#moduleFlowOf@c05094a5bbc5
pub fn module_flow_of<'t>(index: &Index<'t>) -> ModuleFlow<'t> {
    let (k, f) = (kinds(), fields());
    let root = index.tree.root();
    let is_list = |node: &Node| node.is_one_of(&[k.lexical_declaration, k.variable_declaration]);
    let declared = |statement: Node<'t>| {
        if !statement.is(k.export_statement) {
            return Some(statement).filter(is_list);
        }
        statement.named_children().find(is_list)
    };
    let declarators = root.named_children().filter_map(declared).flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator));
    let plain = declarators.filter(|declarator| !is_function_like(declarator.child(f.value)));
    let listed: Vec<&str> = plain.filter_map(|declarator| declarator.child_of(f.name, k.identifier)).map(Node::text).collect();
    let mut walk = Values::new(index, root, Bound::of_module(&listed));
    let names: NameSet = listed.into_iter().collect();
    walk.declare();
    walk.visit();
    let mut written: Vec<Text> = Vec::new();
    for fact in &walk.facts {
        if let Flow::Seed { to, .. } | Flow::Copy { to, .. } | Flow::Result { to, .. } = fact {
            if to.member.is_none() {
                written.push(to.name.clone());
            }
        }
    }
    let assigned = index.of(k.assignment_expression).filter_map(|assignment| Some((assignment, assignment.child_of(f.left, k.identifier)?.text())));
    let assigned: Vec<(Node, &str)> = assigned.filter(|(_, name)| names.contains(*name)).collect();
    let declared = declarators_by_name(index, &assigned);
    written.extend(assigned.iter().filter(|(site, name)| !is_shadowed(*site, name, &declared)).map(|(_, name)| Text::Borrowed(*name)));
    // `let match; match = require("./match")`: the name is that import.
    let required = index.assigned_requires();
    let written = written.into_iter().filter(|name| !required.contains(name)).collect();
    walk.finish();
    ModuleFlow { facts: deduped(walk.facts), names, written }
}

/// The places of the declarators of the names that are assigned.
fn declarators_by_name<'t>(index: &Index<'t>, assigned: &[(Node<'t>, &'t str)]) -> LookupMap<&'t str, Vec<usize>> {
    let names: NameSet = assigned.iter().map(|(_, name)| *name).collect();
    let mut declared: LookupMap<&str, Vec<usize>> = LookupMap::default();
    if !assigned.is_empty() {
        for declarator in index.of(kinds().variable_declarator) {
            if let Some(name) = declarator.text_of(fields().name).filter(|name| names.contains(*name)) {
                declared.entry(name).or_default().push(declarator.index());
            }
        }
    }
    declared
}

/// Whether a function around a place declares the name, so that an assignment there is not to the module's.
///
// port: src/extractors/plugins/javascript/value-flow.ts#shadowed@f832b1a92b5c
fn is_shadowed<'t>(site: Node<'t>, name: &str, declared: &LookupMap<&'t str, Vec<usize>>) -> bool {
    let k = kinds();
    let places = declared.get(name).map(Vec::as_slice).unwrap_or_default();
    let declares = |function: Node| {
        let next = places.partition_point(|at| *at < function.index());
        places.get(next).is_some_and(|at| *at < function.end_index())
    };
    let is_function =
        |node: &Node| is_function_value(*node) || node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.method_definition]);
    site.around().filter(is_function).any(|function| declares(function) || plain_parameters(function).any(|parameter| parameter == name))
}

/// Each fact once, the first of those that are alike.
///
// port: src/extractors/plugins/javascript/value-flow.ts#dedupe@f1350a0cd45f
fn deduped(mut facts: Vec<Flow<'_>>) -> Vec<Flow<'_>> {
    let mut seen: LookupSet<String> = LookupSet::default();
    facts.retain(|fact| seen.insert(Writer::text_of(|out| fact.write(out))));
    facts
}

/// A function or a cell that an expression stands for, or a cell that may be a function of that name.
#[derive(Clone)]
struct Meant<'t> {
    cell: Option<Cell<'t>>,
    function: Option<Text<'t>>,
}

impl<'t> Meant<'t> {
    fn cell(cell: Cell<'t>) -> Self {
        Meant { cell: Some(cell), function: None }
    }

    fn is_unread(&self) -> bool {
        self.cell.as_ref().is_some_and(|cell| cell.name == UNREAD)
    }
}

/// The names that a walk begins with: those of its function, or those of the module.
struct Bound<'t> {
    names: Names<'t>,
    /// The function's parameters that can hold a function.
    formals: Names<'t>,
    /// The names that its parameters bind by taking an object apart.
    destructured: Names<'t>,
}

impl<'t> Bound<'t> {
    fn of_module(names: &[&'t str]) -> Self {
        Bound { names: names.iter().copied().map(Text::Borrowed).collect(), formals: Names::default(), destructured: Names::default() }
    }
}

/// Whose values are read now: those that a call hands on, or those of a tag.
#[derive(Clone, Copy, PartialEq)]
enum Handing {
    Call,
    Tag,
}

/// `club.sign(…)` on an object of the walk: a call of what the walk stores there.
struct MemberCall<'t> {
    cell: Cell<'t>,
    name: Text<'t>,
    line: u32,
    /// Where the walk over calls has no name for it.
    column: Option<u32>,
}

/// A step of the walk over the nodes.
enum Step<'t> {
    Into(Node<'t>),
    OutOf(Node<'t>),
}

/// One walk over a body, a value of a field or a module.
struct Values<'i, 't> {
    index: &'i Index<'t>,
    root: Node<'t>,
    skip: Skip<'i, 't>,
    /// What the module's names hold, where a function is walked.
    module: Option<&'i ModuleFlow<'t>>,
    known: &'i NameSet<'t>,
    facts: Vec<Flow<'t>>,
    extra_calls: Vec<Call<'t>>,
    typed_temps: Vec<(Text<'t>, Text<'t>)>,
    /// The names that are values here: parameters, locals that hold no function, parameters of callbacks.
    names: Names<'t>,
    formals: Names<'t>,
    destructured: Names<'t>,
    /// The names whose members a pattern reads.
    read_roots: Names<'t>,
    member_calls: Vec<MemberCall<'t>>,
    /// Variables of loops and parameters of callbacks for each element.
    of_elements: Names<'t>,
    /// Locals that hold what a context holds: the name of the context, and the scope in which that is so.
    contexts: LookupMap<&'t str, (&'t str, Node<'t>)>,
    /// How many functions are around, and how many of them have a `this` of their own.
    functions: usize,
    plain_functions: usize,
    /// How many cells for one use there are.
    temps: usize,
    handing: Option<Handing>,
}

impl<'i, 't> Values<'i, 't> {
    /// A walk at the module's level.
    fn new(index: &'i Index<'t>, root: Node<'t>, bound: Bound<'t>) -> Self {
        Values {
            index,
            root,
            skip: None,
            module: None,
            known: index.known_names(),
            facts: Vec::new(),
            extra_calls: Vec::new(),
            typed_temps: Vec::new(),
            names: bound.names,
            formals: bound.formals,
            destructured: bound.destructured,
            read_roots: Names::default(),
            member_calls: Vec::new(),
            of_elements: Names::default(),
            contexts: LookupMap::default(),
            functions: 0,
            plain_functions: 0,
            temps: 0,
            handing: None,
        }
    }

    fn at_module(&self) -> bool {
        self.module.is_none()
    }

    /// The locals come first: whether a word is a value or the name of a function hangs on them.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.declare@b24d6dfc738a
    fn declare(&mut self) {
        let (k, f) = (kinds(), fields());
        let mut nodes = vec![self.root];
        while let Some(node) = nodes.pop() {
            if !self.descends(node) {
                continue;
            }
            let name = if node.is(k.variable_declarator) {
                node.child_of(f.name, k.identifier).filter(|_| !is_function_like(node.child(f.value)))
            } else if node.is(k.catch_clause) {
                node.child_of(f.parameter, k.identifier)
            } else {
                None
            };
            if let Some(name) = name {
                self.names.insert(name.text().into());
            }
            nodes.extend(node.named_children());
        }
    }

    /// Whether the walk goes into a node: not into a function of its own, a class or a callback that has a name.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.descends@6dcdef16d913
    fn descends(&self, node: Node<'t>) -> bool {
        if node.index() == self.root.index() {
            return true;
        }
        let is_apart =
            || self.at_module() || node.parent().is_some_and(|parent| parent.is(kinds().variable_declarator)) || held_function(self.index, node).is_some();
        !is_declaration(node) && !(is_function_value(node) && is_apart()) && !self.skip.is_some_and(|skip| skip(node))
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.visit@276eb8209062
    fn visit(&mut self) {
        let k = kinds();
        let has_this = |node: Node| usize::from(node.is_one_of(&[k.function_expression, k.generator_function]));
        let root = self.root.index();
        let is_inner = |node: Node| usize::from(is_function_value(node) && node.index() != root);
        let mut steps = vec![Step::Into(self.root)];
        while let Some(step) = steps.pop() {
            let node = match step {
                Step::Into(node) => node,
                Step::OutOf(function) => {
                    self.plain_functions -= has_this(function);
                    self.functions -= is_inner(function);
                    continue;
                }
            };
            if !self.descends(node) {
                continue;
            }
            if is_function_value(node) {
                self.plain_functions += has_this(node);
                self.functions += is_inner(node);
                steps.push(Step::OutOf(node));
            }
            self.read(node);
            let first = steps.len();
            steps.extend(node.named_children().map(Step::Into));
            steps[first..].reverse();
        }
    }

    /// What one node states.
    fn read(&mut self, node: Node<'t>) {
        let k = kinds();
        let kind = node.kind();
        if kind == k.variable_declarator {
            self.declarator(node);
        } else if kind == k.assignment_expression || kind == k.augmented_assignment_expression {
            self.assignment(node);
        } else if kind == k.call_expression || kind == k.new_expression {
            self.call(node);
        } else if kind == k.return_statement {
            if self.functions == 0 && !self.at_module() {
                self.returns(node.named_child(0), self.index.line(node));
            }
        } else if kind == k.for_in_statement {
            self.for_of(node);
        } else if kind == more::kinds().jsx_opening_element || kind == more::kinds().jsx_self_closing_element {
            self.jsx_element(node);
        }
    }

    fn declarator(&mut self, node: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let (Some(name), Some(value)) = (node.child(f.name), node.child(f.value)) else { return };
        let line = self.index.line(node);
        if name.is(k.object_pattern) {
            self.destructure(name, value, line);
        }
        if !name.is(k.identifier) || is_function_like(Some(value)) {
            return;
        }
        let context = call_of(Some(value)).and_then(|call| self.context_argument(call));
        // The local stands for the context in the block that declares it, and nowhere else.
        let scope = node.parent().and_then(Node::parent);
        if let (Some(context), Some(scope)) = (context, scope) {
            self.contexts.insert(name.text(), (context, scope));
        }
        self.assign_to(&cell(name.text()), Some(value), line, 0);
    }

    /// The cell that an expression names: `club`, `this.club`, `club.sign`, `clubs[at]`, `this.club.sign`, `this.clubs[at]`.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.placeOf@5acc3d3a286a
    fn place_of(&self, node: Option<Node<'t>>) -> Option<Cell<'t>> {
        let (k, f) = (kinds(), fields());
        let mut node = unwrap(node)?;
        // The steps from the expression to the name that it begins with.
        let mut steps: Vec<(Node, &str)> = Vec::new();
        let mut place = loop {
            if node.is(k.identifier) {
                if is_no_value(node.text()) {
                    return None;
                }
                break cell(node.text());
            }
            let object = unwrap(node.child(f.object));
            if node.is(k.subscript_expression) {
                steps.push((node, ""));
                node = object?;
                continue;
            }
            let property = node.child_of(f.property, k.property_identifier).filter(|_| node.is(k.member_expression))?.text();
            let object = object?;
            if object.is(k.this) {
                if self.plain_functions > 0 {
                    return None;
                }
                break member("this", property);
            }
            if object.is(k.identifier) {
                break member(object.text(), property);
            }
            steps.push((node, property));
            node = object;
        };
        for (step, property) in steps.into_iter().rev() {
            place =
                if step.is(k.subscript_expression) { element_place(&place, index_key(step.child(f.index)))? } else { member_place(&place, step, property)? };
        }
        Some(place)
    }

    /// The place that a pattern reads from.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.destructureSource@eb0880fac35b
    fn destructure_source(&self, value: Node<'t>) -> Option<Cell<'t>> {
        let k = kinds();
        let value = unwrap(Some(value))?;
        if value.is(k.call_expression) {
            return self.context_argument(value).filter(|name| !is_no_value(name)).map(cell);
        }
        self.place_of(Some(value).filter(|value| value.is_one_of(&[k.identifier, k.member_expression])))
    }

    /// `useContext(ClubContext)`: `ClubContext`.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.contextArgument@0835f3f66f4a
    fn context_argument(&self, call: Node<'t>) -> Option<&'t str> {
        let k = kinds();
        unwrap(call.child(fields().function)).filter(|callee| callee.is(k.identifier) && reads_context(callee.text()))?;
        let only = unwrap(first_argument(call)).filter(|only| only.is(k.identifier))?.text();
        (self.in_scope(only) || self.known.contains(only)).then_some(only)
    }

    /// `const { onSign } = club`: each name is a copy of the member.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.destructure@dd635391b9ba
    fn destructure(&mut self, pattern: Node<'t>, value: Node<'t>, line: u32) {
        let Some(source) = self.destructure_source(value) else { return };
        let of_context = || call_of(Some(value)).is_some() && self.known.contains(&*source.name);
        if source.name != "this" && !self.in_scope(&source.name) && !of_context() {
            return;
        }
        for (key, local) in pattern_names(pattern) {
            self.names.insert(local.into());
            self.read_roots.insert(source.name.clone());
            self.facts.push(Flow::Copy { from: sub_of(&source, key), to: cell(local), line });
        }
    }

    /// A cell for one use: `<arg@12#0>`.
    fn temp(&mut self, of: &str, line: u32) -> Cell<'t> {
        let temp = format!("<{of}@{line}#{}>", self.temps);
        self.temps += 1;
        cell(temp)
    }

    /// An object that is handed on: its functions stand on a cell for one use. Nothing for one that holds only data.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.literalArg@c3f0bcf1b769
    fn literal_argument(&mut self, literal: Node<'t>, line: u32, type_name: Option<&'t str>) -> Option<Cell<'t>> {
        let (k, f) = (kinds(), fields());
        let is_value = |value: Node| value.is_one_of(&[k.identifier, k.member_expression, k.object, k.call_expression]) || is_function_value(value);
        let carries = |part: Node<'t>| {
            part.is(k.shorthand_property_identifier)
                || part.is(k.spread_element) && unwrap(part.named_child(0)).is_some_and(|spread| spread.is(k.object))
                || part.is(k.pair) && unwrap(part.child(f.value)).is_some_and(is_value)
        };
        if !literal.named_children().any(carries) {
            return None;
        }
        let temp = self.temp("arg", line);
        let mark = self.facts.len();
        self.assign_to(&temp, Some(literal), line, 0);
        if self.facts[mark..].iter().all(|fact| matches!(fact, Flow::Copy { from, to, .. } if is_literal(from) && to.member.is_none())) {
            self.facts.truncate(mark);
            return None;
        }
        if let Some(of) = type_name {
            self.typed_temps.push((temp.name.clone(), of.into()));
        }
        Some(temp)
    }

    /// `club.staff.coach(…)`: the member `coach` of the cell `club.staff`, which the declared types lead to.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.nestedPlace@c0e65cd8b587
    fn nested_place(&self, callee: Node<'t>) -> Option<Cell<'t>> {
        let (k, f) = (kinds(), fields());
        let mut parts: Vec<&str> = Vec::new();
        let mut node = unwrap(callee.child(f.object))?;
        while node.is(k.member_expression) {
            parts.push(node.child_of(f.property, k.property_identifier)?.text());
            node = unwrap(node.child(f.object))?;
        }
        let method = callee.child_of(f.property, k.property_identifier)?.text();
        let name = node.text();
        if !node.is(k.identifier) || parts.is_empty() || parts.len() >= MAX_DEPTH || is_no_value(name) || !(self.in_scope(name) || self.known.contains(name)) {
            return None;
        }
        parts.push(name);
        parts.reverse();
        Some(member(parts.join("."), method))
    }

    /// The names that hold a value where the walk is.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.inScope@debf082a79bb
    fn in_scope(&self, name: &str) -> bool {
        self.names.contains(name) || self.is_of_module(name)
    }

    /// Whether the module that the walked function stands in has a name that holds a value.
    fn is_of_module(&self, name: &str) -> bool {
        self.module.is_some_and(|module| module.names.contains(name))
    }

    /// Whether the module's name is written by the module's statements or by a function.
    fn is_written(&self, name: &str) -> bool {
        self.module.is_some_and(|module| module.written.contains(name))
    }

    /// Whether a function between the walked one and a word takes that word for a parameter.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.boundBelowRoot@9fb5b54f7aaa
    fn is_bound_below_root(&self, word: Node<'t>) -> bool {
        let below = word.around().take_while(|node| node.index() != self.root.index() && !node.is(kinds().program));
        below.filter(|node| is_function_value(*node)).any(|function| parameters_of(self.index, function).contains(word.text()))
    }

    /// The functions and the cells that an expression stands for.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.refsOf@d4a160deba96
    fn meant_by(&self, node: Option<Node<'t>>, depth: usize) -> Vec<Meant<'t>> {
        let (k, f) = (kinds(), fields());
        let Some(node) = unwrap(node).filter(|_| depth <= 2) else { return Vec::new() };
        if node.is(k.ternary_expression) {
            return self.either_of([node.child(f.consequence), node.child(f.alternative)], depth);
        }
        if node.is(k.binary_expression) {
            let chooses = matches!(node.text_of(f.operator), Some("||" | "??" | "&&"));
            return if chooses { self.either_of([node.child(f.left), node.child(f.right)], depth) } else { Vec::new() };
        }
        if let Some(function) = Some(node).filter(|node| node.is(k.call_expression)).and_then(bound_function) {
            return self.meant_by(Some(function), depth + 1);
        }
        self.meant_alone(node).into_iter().collect()
    }

    /// What an expression without branches stands for.
    fn meant_alone(&self, node: Node<'t>) -> Option<Meant<'t>> {
        let k = kinds();
        if node.is_one_of(&[k.identifier, k.shorthand_property_identifier]) {
            return self.meant_by_word(node);
        }
        if node.is(k.member_expression) {
            let place = self.place_of(Some(node))?;
            let inner = place.member.clone().unwrap_or_default();
            if place.name == "this" {
                let function = (!inner.contains('.')).then(|| format!("this.{inner}").into());
                return Some(Meant { cell: Some(place), function });
            }
            if self.names.contains(&*place.name) {
                return Some(Meant::cell(place));
            }
            let function = self.known.contains(&*place.name).then(|| format!("{}.{inner}", place.name).into())?;
            return Some(Meant { cell: Some(place), function: Some(function) });
        }
        if node.is(k.subscript_expression) {
            return self.place_of(Some(node)).map(Meant::cell);
        }
        if node.is(k.call_expression) {
            return self.context_argument(node).map(|context| Meant::cell(cell(context)));
        }
        if !is_function_value(node) {
            return None;
        }
        let held = held_function(self.index, node).filter(|_| !may_be_assigned(self.index, node))?;
        Some(Meant { cell: None, function: Some(held) })
    }

    fn meant_by_word(&self, word: Node<'t>) -> Option<Meant<'t>> {
        let name = word.text();
        if is_no_value(name) {
            return None;
        }
        if self.names.contains(name) {
            // An inner function that takes the name for a parameter reads its own value.
            let is_own = self.of_elements.contains(name) || !self.is_bound_below_root(word);
            return is_own.then(|| Meant::cell(cell(name)));
        }
        let is_known = self.known.contains(name);
        if self.handing.is_some() && self.destructured.contains(name) && !self.is_bound_below_root(word) {
            let is_namesake = self.handing == Some(Handing::Call) && is_known && !callback_parameter_at(self.index, word, name);
            return Some(Meant { cell: Some(cell(name)), function: is_namesake.then(|| name.into()) });
        }
        // What an inner function or the callback around takes for a parameter is never the module's function of that name.
        let is_function = is_known && !self.is_bound_below_root(word) && !callback_parameter_at(self.index, word, name);
        is_function.then(|| Meant { cell: Some(cell(name)), function: Some(name.into()) })
    }

    /// What a value stands for that is one of two. A branch without a reading counts only beside one that has some.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.eitherOf@3264146ddd65
    fn either_of(&self, branches: [Option<Node<'t>>; 2], depth: usize) -> Vec<Meant<'t>> {
        let mut meant = Vec::new();
        let mut is_unread = false;
        for branch in branches {
            let read = self.meant_by(branch, depth + 1);
            is_unread |= read.is_empty() && unwrap(branch).is_some_and(|value| may_hold(value) && !is_no_value(value.text()));
            meant.extend(read);
        }
        if is_unread && !meant.is_empty() && !meant.iter().any(Meant::is_unread) {
            meant.push(Meant::cell(cell(UNREAD)));
        }
        meant
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.emitRefs@3dba207d4e00
    fn state(&mut self, to: &Cell<'t>, meant: &[Meant<'t>], line: u32) {
        let before = self.facts.len();
        for of in meant {
            if let Some(function) = &of.function {
                self.facts.push(Flow::Seed { to: to.clone(), function: function.clone(), line });
            }
            let from = of.cell.as_ref().filter(|from| from.name != UNREAD && !(from.name == to.name && from.member == to.member));
            if let Some(from) = from {
                self.facts.push(Flow::Copy { from: from.clone(), to: to.clone(), line });
            }
        }
        // `cache = cache ?? load()` states nothing: a fact would bind the name.
        if self.facts.len() > before && meant.iter().any(Meant::is_unread) {
            self.facts.push(Flow::Copy { from: cell(UNREAD), to: to.clone(), line });
        }
    }

    /// Whether a parameter that takes an object apart binds the name, and no local does.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.takenApart@d20f4806ec4e
    fn is_taken_apart(&self, name: &str) -> bool {
        self.destructured.contains(name) && !self.names.contains(name)
    }

    /// The members of an object that is spread into another one, those under these keys.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.spreadLiteral@cd519f6afae9
    fn spread_literal(&mut self, to: &Cell<'t>, literal: Node<'t>, keys: &[&'t str], line: u32, depth: usize) {
        let start = self.facts.len();
        self.assign_to(to, Some(literal), line, depth);
        let keys: NameSet = keys.iter().copied().collect();
        let is_under = |inner: &str| {
            let inner = match &to.member {
                None => Some(inner),
                Some(outer) => inner.strip_prefix(&**outer).and_then(|rest| rest.strip_prefix('.')),
            };
            // `split(/[.[]/, 1)`.
            inner.and_then(|inner| inner.split(['.', '[']).next()).is_some_and(|key| keys.contains(key))
        };
        let stated = self.facts.split_off(start);
        self.facts.extend(stated.into_iter().filter(|fact| match fact {
            Flow::Copy { to: at, .. } | Flow::Seed { to: at, .. } | Flow::Result { to: at, .. } if at.name == to.name => {
                at.member.as_deref().is_some_and(is_under)
            }
            _ => true,
        }));
    }

    /// The cells that hold these for one use, and one more where a part of the value has no reading.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.cellsFor@ddb7a69bbd16
    fn cells_for(&mut self, all: Vec<Meant<'t>>, of: &str, line: u32) -> Vec<Cell<'t>> {
        let count = all.len();
        let read: Vec<Meant> = all.into_iter().filter(|meant| !meant.is_unread()).collect();
        if read.is_empty() {
            return Vec::new();
        }
        let is_whole = read.len() == count;
        let mut cells = vec![self.cell_for(read, of, line)];
        if !is_whole {
            let temp = self.temp(of, line);
            self.facts.push(Flow::Copy { from: cell(UNREAD), to: temp.clone(), line });
            cells.push(temp);
        }
        cells
    }

    /// The cell itself where the value is only that, or one for one use.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.cellFor@ae0244b5fe36
    fn cell_for(&mut self, meant: Vec<Meant<'t>>, of: &str, line: u32) -> Cell<'t> {
        if let [Meant { cell: Some(only), function: None }] = &meant[..] {
            return only.clone();
        }
        let temp = self.temp(of, line);
        self.state(&temp, &meant, line);
        temp
    }

    /// `to = value`: the result of a call, the members of an object, or what the value stands for.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.assignTo@23236e25698a
    fn assign_to(&mut self, to: &Cell<'t>, value: Option<Node<'t>>, line: u32, depth: usize) {
        let (k, f) = (kinds(), fields());
        let Some(value) = unwrap(value).filter(|_| depth <= 2) else { return };
        if value.is(k.object) {
            // On a member it would say only that the member holds something.
            if to.member.is_none() {
                self.facts.push(Flow::Copy { from: cell(LITERAL), to: to.clone(), line });
            }
            self.members_of(to, value, line, depth);
        } else if value.is(k.array) {
            self.facts.push(Flow::Copy { from: cell(LITERAL), to: to.clone(), line });
            self.elements_of(to, value);
        } else if value.is(k.new_expression) {
            if value.child_of(f.constructor, k.identifier).is_some_and(|class| makes_container(class.text())) {
                self.facts.push(Flow::Copy { from: cell(LITERAL), to: to.clone(), line });
                let first = value.child(f.arguments).and_then(|arguments| arguments.named_child(0)).filter(|first| first.is(k.array));
                self.assign_to(to, first, line, depth + 1);
            }
        } else if value.is(k.call_expression) && bound_function(value).is_none() {
            if let Some(wrapped) = wrapped_value(value) {
                self.assign_to(to, Some(wrapped), line, depth + 1);
            } else if let Some(call) = call_name(self.index, value) {
                self.facts.push(Flow::Result { call, line: self.index.line(value), to: to.clone() });
            }
        } else {
            let meant = self.meant_by(Some(value), 0);
            self.state(to, &meant, line);
        }
    }

    fn members_of(&mut self, to: &Cell<'t>, object: Node<'t>, line: u32, depth: usize) {
        let (k, f) = (kinds(), fields());
        let parts: Vec<Node> = object.named_children().collect();
        for (part, left) in parts.iter().zip(last_writes(&parts)) {
            let at = self.index.line(*part);
            if part.is(k.spread_element) {
                if let Some(literal) = unwrap(part.named_child(0)).filter(|literal| literal.is(k.object) && !left.keys.is_empty()) {
                    self.spread_literal(to, literal, &left.keys, at, depth + 1);
                }
            } else if part.is(k.shorthand_property_identifier) {
                if !left.keys.is_empty() {
                    let meant = self.meant_by(Some(*part), 0);
                    self.state(&sub_of(to, part.text()), &meant, line);
                    self.state(&element_of(to), &meant, line);
                }
            } else if part.is(k.pair) {
                let key = name_of_key(part.child(f.key));
                if key.is_some() && left.keys.is_empty() {
                    continue;
                }
                let held = part.child(f.value);
                if let (Some(key), Some(inner)) = (key, unwrap(held).filter(|inner| inner.is(k.object))) {
                    self.assign_to(&sub_of(to, key), Some(inner), at, depth + 1);
                    // `clubs[name].sign()`: an element of the object is any of its members.
                    self.assign_to(&element_of(to), Some(inner), at, depth + 1);
                }
                let meant = self.meant_by(held, 0);
                if let Some(key) = key {
                    self.state(&sub_of(to, key), &meant, at);
                }
                self.state(&element_of(to), &meant, at);
            }
        }
    }

    fn elements_of(&mut self, to: &Cell<'t>, array: Node<'t>) {
        let k = kinds();
        for element in parts_of(array) {
            let line = self.index.line(element);
            if !element.is(k.spread_element) {
                let meant = self.meant_by(Some(element), 0);
                self.state(&element_of(to), &meant, line);
                continue;
            }
            // `[...base, run]`: the list takes on the elements of the other one.
            let from = self.place_of(element.named_child(0)).filter(|from| self.is_held(from));
            if let Some(from) = from {
                self.facts.push(Flow::Copy { from: element_of(&from), to: element_of(to), line });
            }
        }
    }

    /// Whether a place is a member of something, or a name that holds a value.
    fn is_held(&self, place: &Cell<'t>) -> bool {
        place.member.is_some() || self.in_scope(&place.name)
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.assignment@0df113c25155
    fn assignment(&mut self, node: Node<'t>) {
        let f = fields();
        if !matches!(node.text_of(f.operator).unwrap_or("="), "=" | "||=" | "??=") {
            return;
        }
        let Some(left) = unwrap(node.child(f.left)) else { return };
        let (right, line) = (node.child(f.right), self.index.line(node));
        // A name of the module that no function around the place binds is the cell of the file.
        if left.is(kinds().identifier) && !self.names.contains(left.text()) && !self.at_module() {
            if self.is_of_module(left.text()) && !bound_below_module_at(self.index, node, left.text()) {
                self.assign_to(&Cell { module: true, ..cell(left.text()) }, right, line, 0);
            }
            return;
        }
        let Some(place) = self.place_of(Some(left)) else { return };
        if place.member.is_none() || place.name == "this" || self.in_scope(&place.name) {
            self.assign_to(&place, right, line, 0);
        }
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.returns@7cbc2523c138
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.conciseReturn@7a5e156b5b8f
    fn returns(&mut self, value: Option<Node<'t>>, line: u32) {
        let Some(value) = unwrap(value) else { return };
        if value.is(kinds().call_expression) && bound_function(value).is_none() {
            let Some(call) = call_name(self.index, value) else { return };
            let temp = self.temp("return", line);
            self.facts.push(Flow::Result { call, line: self.index.line(value), to: temp.clone() });
            self.facts.push(Flow::Return { from: temp, line });
            return;
        }
        let meant = self.meant_by(Some(value), 0);
        let cells = self.cells_for(meant, "return", line);
        self.facts.extend(cells.into_iter().map(|from| Flow::Return { from, line }));
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.forOf@394d79fbc0e7
    fn for_of(&mut self, node: Node<'t>) {
        let f = fields();
        let Some(left) = node.child_of(f.left, kinds().identifier).filter(|_| node.children().any(|child| child.is_word("of"))) else { return };
        let list = self.meant_by(node.child(f.right), 0).into_iter().filter_map(|meant| meant.cell).find(|cell| cell.name != UNREAD);
        if let Some(list) = list {
            self.hold_element(&list, left.text(), self.index.line(node));
        }
    }

    /// A name holds the elements of a list, one after the other.
    fn hold_element(&mut self, list: &Cell<'t>, name: &'t str, line: u32) {
        self.names.insert(name.into());
        self.of_elements.insert(name.into());
        self.facts.push(Flow::Copy { from: element_of(list), to: cell(name), line });
    }

    /// `<Table report={report} {...{ season }} />`: a call of the component that is handed one object, by key alone.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.jsxElement@543feefb86fb
    fn jsx_element(&mut self, node: Node<'t>) {
        let k = kinds();
        let Some(tag) = node.child(fields().name).filter(|tag| tag.text().starts_with(|first: char| first.is_ascii_uppercase())) else { return };
        if !is_joinable(tag.text()) {
            return;
        }
        let tag_line = self.index.line(tag);
        let temp = cell(format!("<arg@{tag_line}#{}>", self.temps));
        let mark = self.facts.len();
        let parts: Vec<Node> = node.named_children().collect();
        self.handing = Some(Handing::Tag);
        for (part, left) in parts.iter().zip(last_writes(&parts)) {
            let line = self.index.line(*part);
            if left.replaceable || left.keys.is_empty() {
                continue;
            }
            if part.is(more::kinds().jsx_attribute) {
                if let Some(value) = part.named_child(1).filter(|value| value.is(k.jsx_expression)) {
                    let meant = self.meant_by(value.named_child(0), 0);
                    self.state(&sub_of(&temp, left.keys[0]), &meant, line);
                }
            } else if let Some(literal) = part.named_child(0).and_then(|spread| unwrap(spread.named_child(0))) {
                self.spread_literal(&temp, literal, &left.keys, line, 0);
            }
        }
        self.handing = None;
        if self.facts.len() > mark {
            self.temps += 1;
            self.facts.push(Flow::Argument { call: tag.text().into(), line: tag_line, index: 0, from: temp });
        }
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.call@aa18b1e8e044
    fn call(&mut self, node: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let line = self.index.line(node);
        let callee = if node.is(k.new_expression) { node.child(f.constructor) } else { unwrap(node.child(f.function)) };
        let method = callee.filter(|callee| callee.is(k.member_expression));
        let property = method.and_then(|callee| callee.text_of(f.property));
        let receiver = self.place_of(method.and_then(|callee| callee.child(f.object)));
        if let (Some(list), Some(property), Some(arguments)) = (&receiver, property, node.child(f.arguments)) {
            if self.is_held(list) {
                // `kits.push(club)`, `kits.set(name, club)`: an element of the list or of the map.
                if writes_to_list(property) || property == "set" {
                    let written: Vec<Node> = parts_of(arguments).collect();
                    let values = if property == "set" { &written[written.len().saturating_sub(1)..] } else { &written[..] };
                    for value in values {
                        let meant = self.meant_by(Some(*value), 0);
                        self.state(&element_of(list), &meant, line);
                    }
                    return;
                }
                // `kits.forEach((kit) => kit())`: the parameter holds each element.
                let each = first_argument(node).filter(|_| hands_each_element(property));
                if let Some(first) =
                    unwrap(each).filter(|each| is_function_value(*each)).and_then(|each| plain_parameters(each).next()).filter(|first| !first.is_empty())
                {
                    self.hold_element(list, first, line);
                }
            }
        }
        if let Some(name) = call_name(self.index, node) {
            self.hand_on(node, &name, line);
        }
        if let Some(callee) = callee.filter(|_| node.is(k.call_expression)) {
            self.invoke(node, callee, receiver, line);
        }
    }

    /// What a call hands on.
    fn hand_on(&mut self, node: Node<'t>, name: &Text<'t>, line: u32) {
        let k = kinds();
        if node.child(fields().arguments).is_none() {
            return;
        }
        // The receiver of `kickOff.call(this, match)` is no argument, and the list of `apply` states none.
        let given = received_arguments(self.index, node).unwrap_or_default();
        self.handing = Some(Handing::Call);
        for (at, argument) in given.into_iter().enumerate().filter(|(_, argument)| !argument.is(k.spread_element)) {
            let cells = if let Some(literal) = unwrap(Some(argument)).filter(|literal| literal.is(k.object)) {
                let of = if at == 0 { type_argument_of(node) } else { None };
                self.literal_argument(literal, line, of).into_iter().collect()
            } else {
                let mut meant = self.meant_by(Some(argument), 0);
                // Beside another value a name that a parameter takes out of an object adds nothing.
                let adds = |of: &Meant| of.function.is_some() || !of.cell.as_ref().is_some_and(|cell| cell.member.is_none() && self.is_taken_apart(&cell.name));
                if meant.iter().any(|of| adds(of) && !of.is_unread()) {
                    meant.retain(adds);
                }
                self.cells_for(meant, "arg", line)
            };
            self.facts.extend(cells.into_iter().map(|from| Flow::Argument { call: name.clone(), line, index: at as u32, from }));
        }
        self.handing = None;
    }

    /// A call that runs a value which something holds.
    fn invoke(&mut self, node: Node<'t>, callee: Node<'t>, receiver: Option<Cell<'t>>, line: u32) {
        let k = kinds();
        if callee.is(k.identifier) {
            self.invoke_name(node, callee.text().into());
        } else if callee.is(k.subscript_expression) {
            self.invoke_element(node, callee, line);
        } else if callee.is(k.member_expression) {
            match callee.text_of(fields().property) {
                Some("call" | "apply") => self.invoke_through_verb(node, receiver, line),
                property => self.invoke_member(node, callee, property, line),
            }
        }
    }

    /// `kits[at]()`, `this.kits["home"]()`.
    fn invoke_element(&mut self, node: Node<'t>, callee: Node<'t>, line: u32) {
        let f = fields();
        if dispatch_map_callee(self.index, callee).is_some() {
            return;
        }
        let object = callee.child(f.object);
        let (Some(place), Some(of), Some(object)) = (self.place_of(Some(callee)), self.place_of(object), object) else { return };
        if of.name != "this" && !self.in_scope(&of.name) {
            return;
        }
        let object = object.text();
        let name: Text = index_key(callee.child(f.index)).map_or_else(|| format!("{object}[]"), |key| format!("{object}.{key}")).into();
        self.extra_calls.push(Call { name: name.clone(), line, column: Some(self.index.column(node)), ..Call::default() });
        // A list that a scope around the walked function binds is not the module's.
        let nearer = of.name != "this" && !self.names.contains(&*of.name) && bound_below_module_at(self.index, node, &of.name);
        self.facts.push(Flow::Invoke { cell: place, call: name, line, by: Invoked { nearer, ..Invoked::default() } });
    }

    /// `kickOff.call(this, match)`: the function that the receiver holds runs.
    fn invoke_through_verb(&mut self, node: Node<'t>, receiver: Option<Cell<'t>>, line: u32) {
        let Some(held) = receiver else { return };
        if held.name == "this" || held.member.is_some() || self.names.contains(&*held.name) {
            if let Some(call) = call_name(self.index, node) {
                self.facts.push(Flow::Invoke { cell: held, call, line, by: Invoked::default() });
            }
        } else if self.is_of_module(&held.name) && call_name(self.index, node).is_some_and(|name| name == held.name) {
            // `garage.apply()` on an object of the module is a method of its own.
            self.invoke_name(node, held.name);
        }
    }

    fn invoke_member(&mut self, node: Node<'t>, callee: Node<'t>, property: Option<&'t str>, line: u32) {
        let f = fields();
        let Some(place) = self.place_of(Some(callee)) else {
            // `club.staff?.coach()`: a member of a member. The call keeps the sign of the optional step, as its row does.
            let is_chain = |name: &Text| name.len() <= 100 && js_regex!(r"^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$").test(&**name);
            let Some(call) = generic_resolve_call_name(self.index, node).filter(is_chain) else { return };
            if let Some(nested) = self.nested_place(callee) {
                self.facts.push(Flow::Invoke { cell: nested, call, line, by: Invoked::default() });
            }
            return;
        };
        let is_direct = place.member.as_ref().is_some_and(|inner| !inner.contains('.'));
        let by_module = Invoked { held: true, ..Invoked::default() };
        // `ctx.onSign()` with `const ctx = useContext(ClubContext)`: the member that the context was made with.
        let context = self.contexts.get(&*place.name).filter(|_| is_direct);
        let context =
            context.filter(|(_, scope)| is_within(node, *scope) && !rebound_before(self.index, node, &place.name, *scope)).map(|(context, _)| *context);
        if let Some(context) = context {
            if let Some(call) = call_name(self.index, node) {
                self.facts.push(Flow::Invoke { cell: Cell { name: context.into(), ..place }, call, line, by: by_module });
            }
            return;
        }
        // `kits[name].wash()`: the member of whichever element it is, where this function has stored it.
        let picked = unwrap(callee.child(f.object)).filter(|picked| picked.is(kinds().subscript_expression));
        if let (Some(picked), Some(property)) = (picked, property) {
            let name = format!("{}[].{property}", picked.text_of(f.object).unwrap_or_default());
            if is_joinable(&name) && dispatch_map_callee(self.index, picked).is_none() {
                self.member_calls.push(MemberCall { cell: place, name: name.into(), line, column: Some(self.index.column(node)) });
            }
            return;
        }
        let Some(call) = call_name(self.index, node) else { return };
        // `state.onSign()` on an object of the module or of another one: the linker finds who stored the member.
        let is_of_other = || self.is_of_module(&place.name) || self.index.project_imports().contains(&*place.name);
        if !self.at_module() && is_direct && !self.names.contains(&*place.name) && is_of_other() {
            self.facts.push(Flow::Invoke { cell: place.clone(), call: call.clone(), line, by: by_module });
        }
        self.member_calls.push(MemberCall { cell: place, name: call, line, column: None });
    }

    /// `run()`, `run.call(club)`: a call of what the name is bound to at that place.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.invokeName@31d8a1265cd0
    fn invoke_name(&mut self, node: Node<'t>, name: Text<'t>) {
        let index = self.index;
        let is_local = self.names.contains(&*name);
        // The `const save` of a block beside this one does not hide the module's.
        let is_here = is_local && (self.formals.contains(&*name) || self.of_elements.contains(&*name) || bound_at_site(index, node, &name));
        let is_written = !is_local && self.is_written(&name);
        if !is_here && !is_written {
            return;
        }
        // Where a parameter or a local binds the name, the call runs a value that no cell holds.
        let unresolved = is_written && (parameter_around(index, node, &name) || bound_in_function_at(index, node, &name));
        let nearer = is_written && !unresolved && bound_below_module_at(index, node, &name);
        let declared = if unresolved { None } else { declaration_at(index, node, &name).map(|declared| span_of(index, declared)) };
        let by = Invoked { held: false, unresolved, nearer, declared };
        self.facts.push(Flow::Invoke { cell: cell(name.clone()), call: name, line: index.line(node), by });
    }

    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.finish@ba17448aeedf
    fn finish(&mut self) {
        self.invoke_stored_members();
        self.prune();
    }

    /// Leaves out what the linker would only drop: what reads a cell that nothing binds, and results that nothing reads.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.prune@3a6654bc26f9
    fn prune(&mut self) {
        let mut facts = std::mem::take(&mut self.facts);
        let mut bound: Vec<Text> = Vec::new();
        for fact in &facts {
            if let Flow::Seed { to, .. } | Flow::Copy { to, .. } | Flow::Result { to, .. } = fact {
                bound.push(to.name.clone());
            }
        }
        let bound: Names = bound.into_iter().collect();
        let is_readable = |cell: &Cell| {
            // `club.staff` is read through `club`.
            let name = if cell.name.starts_with('<') { &*cell.name } else { cell.name.split('.').next().unwrap_or_default() };
            let is_bound = self.read_roots.contains(name) || self.formals.contains(name) || self.destructured.contains(name) || bound.contains(name);
            name == "this" || name.starts_with('<') || is_bound || self.known.contains(name) || self.is_of_module(name)
        };
        facts.retain(|fact| match fact {
            Flow::Copy { from, .. } | Flow::Argument { from, .. } | Flow::Return { from, .. } => is_readable(from),
            Flow::Invoke { cell, .. } => is_readable(cell) || self.is_written(&cell.name),
            Flow::Seed { .. } | Flow::Result { .. } => true,
        });
        let mut read: Vec<Text> = Vec::new();
        for fact in &facts {
            match fact {
                Flow::Copy { from: cell, .. } | Flow::Argument { from: cell, .. } | Flow::Return { from: cell, .. } | Flow::Invoke { cell, .. } => {
                    if !is_literal(cell) {
                        read.push(cell.name.clone());
                    }
                }
                Flow::Seed { .. } | Flow::Result { .. } => {}
            }
            if let Flow::Seed { to, .. } | Flow::Copy { to, .. } = fact {
                if to.member.is_some() {
                    read.push(to.name.clone());
                }
            }
        }
        if self.at_module() {
            read.extend(self.called_names().map(Text::Borrowed));
        }
        let read: Names = read.into_iter().collect();
        facts.retain(|fact| match fact {
            Flow::Result { to, .. } => to.module || read.contains(&*to.name),
            Flow::Copy { from, to, .. } if is_literal(from) => read.contains(&*to.name),
            _ => true,
        });
        self.facts = facts;
    }

    /// The names that are called or taken an element of below the walked node.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.calledNames@dc0e0bf8da61
    fn called_names(&self) -> impl Iterator<Item = &'t str> + use<'i, 't> {
        let (k, f) = (kinds(), fields());
        let of = |kind, field| self.index.below(self.root, kind).filter_map(move |node| node.child_of(field, k.identifier));
        of(k.call_expression, f.function).chain(of(k.subscript_expression, f.object)).map(Node::text)
    }

    /// `club.sign(…)` where the walk itself stores `sign`: the call runs what is stored.
    ///
    // port: src/extractors/plugins/javascript/value-flow.ts#Flow.invokeStoredMembers@d224e8215313
    fn invoke_stored_members(&mut self) {
        if self.member_calls.is_empty() {
            return;
        }
        let mut stored: Vec<(Text, Text)> = Vec::new();
        for fact in &self.facts {
            if let Flow::Seed { to, .. } | Flow::Copy { to, .. } | Flow::Result { to, .. } = fact {
                stored.extend(to.member.clone().map(|inner| (to.name.clone(), inner)));
            }
        }
        let stored: LookupSet<(Text, Text)> = stored.into_iter().collect();
        for MemberCall { cell, name, line, column } in std::mem::take(&mut self.member_calls) {
            let Some(inner) = cell.member.clone().filter(|_| cell.name != "this") else { continue };
            if !stored.contains(&(cell.name.clone(), inner)) || dispatch_map_member(self.index, &name, false) {
                continue;
            }
            if column.is_some() {
                self.extra_calls.push(Call { name: name.clone(), line, column, ..Call::default() });
            }
            self.facts.push(Flow::Invoke { cell, call: name, line, by: Invoked::default() });
        }
    }
}

/// `clubs[at]`: the member of that key, or an element.
fn element_place<'t>(of: &Cell<'t>, key: Option<&'t str>) -> Option<Cell<'t>> {
    match &of.member {
        None => Some(key.map_or_else(|| element_of(of), |key| sub_of(of, key))),
        // Below `this` there are no cells by key; elsewhere one step is followed below the first member.
        Some(inner) => (of.name == "this" || key.is_none() && !inner.contains('[')).then(|| element_of(of)),
    }
}

/// `.sign` of a place that is itself a member or an element.
fn member_place<'t>(of: &Cell<'t>, step: Node<'t>, property: &'t str) -> Option<Cell<'t>> {
    let inner = of.member.as_deref()?;
    let of_picked = || {
        let is_picked = unwrap(step.child(fields().object)).is_some_and(|object| object.is(kinds().subscript_expression));
        is_picked && inner.strip_suffix("[]").is_some_and(|list| !list.contains('['))
    };
    let is_followed = if of.name == "this" { inner.split('.').count() < MAX_DEPTH } else { of_picked() };
    is_followed.then(|| sub_of(of, property))
}

/// The keys of a pattern with the plain name that each binds.
///
// port: src/extractors/plugins/javascript/value-flow.ts#Flow.patternBindings@cac50d5e88ec
fn pattern_names<'t>(pattern: Node<'t>) -> impl Iterator<Item = (&'t str, &'t str)> {
    let (k, f) = (kinds(), fields());
    pattern.named_children().filter_map(move |part| {
        if part.is(k.shorthand_property_identifier_pattern) {
            return Some((part.text(), part.text()));
        }
        let key = name_of_key(part.child(f.key).filter(|_| part.is(k.pair_pattern)))?;
        Some((key, part.child_of(f.value, k.identifier)?.text()))
    })
}

/// The one type argument of a call that types its value: `useState<Club>(…)`.
///
// port: src/extractors/plugins/javascript/value-flow.ts#Flow.typeArgumentOf@a7f3c9df125a
fn type_argument_of(call: Node<'_>) -> Option<&str> {
    let k = kinds();
    let arguments = call.child(fields().type_arguments).filter(|_| call.is(k.call_expression) && called_word(call).is_some_and(types_its_value))?;
    let mut types = arguments.named_children();
    let only = types.next().filter(|only| only.is_one_of(&[k.type_identifier, k.nested_type_identifier]))?;
    types.next().is_none().then(|| only.text())
}

/// The object or the list that a call such as `reactive(…)` is handed.
///
// port: src/extractors/plugins/javascript/value-flow.ts#Flow.wrappedValue@41f00ab240ce
fn wrapped_value(call: Node<'_>) -> Option<Node<'_>> {
    called_word(call).filter(|name| gives_back_its_value(name))?;
    unwrap(first_argument(call)).filter(|first| first.is_one_of(&[kinds().object, kinds().array]))
}

/// The name of a call where the linker can join it.
///
// port: src/extractors/plugins/javascript/value-flow.ts#Flow.callName@6473a3b19747
fn call_name<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'t>> {
    generic_resolve_call_name(index, call).filter(|name| is_joinable(name))
}

/// Whether a name is a chain of names. A call of a call, as `clubs.map(…).sort`, has no name.
///
// port: src/extractors/plugins/javascript/value-flow.ts#joinableCallName@a3226be4542b
fn is_joinable(name: &str) -> bool {
    // What is longer than a hundred bytes and still matches has as many characters.
    name.len() <= 100 && js_regex!(r"^(?:new )?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\[\](?:\.[A-Za-z_$][\w$]*)*)?$").test(name)
}

// port: src/extractors/plugins/javascript/value-flow.ts#isWithin@f77f168373ef
fn is_within<'t>(node: Node<'t>, scope: Node<'t>) -> bool {
    node.around().any(|around| around.index() == scope.index())
}

/// How values go through the body of a function with these parameters. None where there is nothing to say.
///
// port: src/extractors/plugins/javascript/value-flow.ts#valueFlowOf@699933c9c4a7
pub fn value_flow_of<'t>(index: &Index<'t>, body: Option<Node<'t>>, params: &[Param<'t>], skip: Skip<'_, 't>) -> Option<ValueFlow<'t>> {
    let body = body?;
    let named = || params.iter().filter(|param| is_name(&param.name));
    let is_data = |param: &&Param| param.of.as_deref().is_some_and(|of| is_data_type(model::trim(of)));
    let bound = Bound {
        names: named().map(|param| param.name.clone()).collect(),
        formals: named().filter(|param| !is_data(param)).map(|param| param.name.clone()).collect(),
        destructured: params.iter().flat_map(|param| destructured_props(&param.name)).filter_map(|(_, bound)| bound).collect(),
    };
    let mut walk = Values { skip, module: Some(index.module_flow()), ..Values::new(index, body, bound) };
    walk.declare();
    if !body.is(kinds().statement_block) {
        // The body of a short arrow is what it returns.
        walk.returns(Some(body), index.line(body));
    }
    walk.visit();
    walk.finish();
    let Values { facts, extra_calls, typed_temps, .. } = walk;
    (!facts.is_empty() || !extra_calls.is_empty()).then(|| ValueFlow { facts: deduped(facts), extra_calls, typed_temps })
}

/// What the first value of a field states: `onSign = this.sign.bind(this)`.
///
// port: src/extractors/plugins/javascript/value-flow.ts#fieldValueFlow@e4a05a92c429
pub fn field_value_flow<'t>(index: &Index<'t>, field: &str, value: Option<Node<'t>>) -> Vec<Flow<'t>> {
    let Some(first) = unwrap(value).filter(|first| !is_function_value(*first)) else { return Vec::new() };
    let root = value.unwrap_or(first);
    let mut walk = Values::new(index, root, Bound::of_module(&[]));
    walk.assign_to(&member("this", field.to_string()), Some(first), index.line(root), 0);
    walk.finish();
    deduped(walk.facts)
}

/// What the statements of the module state.
///
// port: src/extractors/plugins/javascript/value-flow.ts#moduleValueFlowOf@4764197b1b60
pub fn module_value_flow_of<'t>(index: &Index<'t>) -> Vec<Flow<'t>> {
    if !index.text.contains(['=', '(']) {
        return Vec::new();
    }
    index.module_flow().facts.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    fn place(cell: &Cell) -> String {
        let module = if cell.module { "module " } else { "" };
        format!("{module}{}{}", cell.name, cell.member.as_ref().map(|inner| format!(".{inner}")).unwrap_or_default())
    }

    /// `save => kits.[]`: a function; `run -> kits.home`: a copy; `! kits`: an object or a list.
    fn told(facts: &[Flow]) -> Vec<String> {
        let tell = |fact: &Flow| match fact {
            Flow::Copy { from, to, .. } if is_literal(from) => format!("! {}", place(to)),
            Flow::Copy { from, to, .. } => format!("{} -> {}", place(from), place(to)),
            Flow::Seed { to, function, .. } => format!("{function} => {}", place(to)),
            Flow::Argument { call, index, from, .. } => format!("{call}({index}) {}", place(from)),
            Flow::Result { call, to, .. } => format!("{call}() -> {}", place(to)),
            Flow::Return { from, .. } => format!("return {}", place(from)),
            Flow::Invoke { cell, call, by, .. } => {
                let marks = [(by.held, " held"), (by.unresolved, " unresolved"), (by.nearer, " nearer")];
                let marks: String = marks.into_iter().filter(|(is, _)| *is).map(|(_, mark)| mark).collect();
                format!("run {} as {call}{marks}", place(cell))
            }
        };
        facts.iter().map(tell).collect()
    }

    /// What the first function of a text states. Its parameters have the types that they are given here.
    fn function(text: &str, params: &[(&str, &str)]) -> (Vec<String>, Vec<String>) {
        with_tree(text, |index| {
            let body = index.tree.nodes().find_map(|node| node.child(fields().body)).expect("there is a body");
            let of = |of: &str| (!of.is_empty()).then(|| of.to_string().into());
            let params: Vec<Param> = params.iter().map(|(name, kind)| Param { name: name.to_string().into(), of: of(kind), ..Param::default() }).collect();
            let flow = value_flow_of(index, Some(body), &params, None).unwrap_or_default();
            (told(&flow.facts), flow.extra_calls.iter().map(|call| format!("{} {} {:?}", call.name, call.line, call.column)).collect())
        })
    }

    fn facts(text: &str, params: &[(&str, &str)]) -> Vec<String> {
        function(text, params).0
    }

    fn module(text: &str) -> Vec<String> {
        with_tree(text, |index| told(&module_value_flow_of(index)))
    }

    #[test]
    fn a_place_is_a_name_or_a_member_of_one() {
        let of = |text: &str| {
            with_tree(text, |index| {
                let root = index.tree.root();
                let value = first(index, kinds().expression_statement).named_child(0);
                Values::new(index, root, Bound::of_module(&[])).place_of(value).as_ref().map(place)
            })
        };
        for (text, expected) in [
            ("club", Some("club")),
            ("(club as Club)!", Some("club")),
            ("undefined", None),
            ("this", None),
            ("this.kits", Some("this.kits")),
            ("this.club.kits.home", Some("this.club.kits.home")),
            ("this.club.kits.home.sleeve", None),
            ("this.kits[at]['home']", Some("this.kits[][]")),
            ("this.kits[at].wash", Some("this.kits[].wash")),
            ("club.sign", Some("club.sign")),
            ("club.staff.coach", None),
            ("club['sign']", Some("club.sign")),
            ("club['home kit']", Some("club.[]")),
            ("clubs[at]", Some("clubs.[]")),
            ("clubs[at].sign", Some("clubs.[].sign")),
            ("clubs.home[at].sign", Some("clubs.home[].sign")),
            ("clubs.home['a']", None),
            ("clubs[at][to]", None),
            ("clubs[at].kits.wash", None),
            ("club.#sign", None),
            ("find().sign", None),
        ] {
            assert_eq!(of(text).as_deref(), expected, "{text}");
        }
    }

    #[test]
    fn the_last_write_under_a_key_counts() {
        let of = |text: &str| {
            with_tree(text, |index| {
                let parts: Vec<Node> = first(index, kinds().object).named_children().collect();
                last_writes(&parts)
                    .iter()
                    .map(|left| format!("{}{}", left.keys.join("+"), if left.replaceable { "?" } else { "" }))
                    .collect::<Vec<_>>()
                    .join(" ")
            })
        };
        assert_eq!(of("x = { a: 1, 'b': 2, a: 3, c, d() {} }"), " b a c d");
        assert_eq!(of("x = { a: 1, ...rest, b, [c]: 2, d }"), "a? ? b?  d");
        assert_eq!(of("x = { a: 1, b: 2, ...{ a, ...{ c: 1 } }, 7: 8 }"), " b a+c ");
    }

    #[test]
    fn values_go_from_name_to_name() {
        let text = "import { save } from './club';\n\
            function kick(run, minute) { const go = run; go(); const kits = [save, ...run.all]; let at = minute; at = at ?? run ?? load(); }";
        let expected = ["run -> go", "run go as go", "! kits", "save => kits.[]", "save -> kits.[]", "run.all[] -> kits.[]", "run -> at", "<unread> -> at"];
        assert_eq!(facts(text, &[("run", "Runner"), ("minute", " number")]), expected);
        assert_eq!(facts("function kick(run) { const go = run.bind(this); go(); { const run = 1; } }", &[("run", "")]), ["run -> go", "run go as go"]);
        assert_eq!(facts("function kick(minute) { const at = minute; }", &[("minute", "number")]), [""; 0]);
    }

    #[test]
    fn an_object_holds_its_members_and_its_elements() {
        let text = "import { save, drop } from './club';\n\
            function kick(name) { const kits = { home: save, away: { wash: drop }, ...{ home: drop, third: save }, [name]: drop }; }";
        let expected = [
            "! kits",
            "drop => kits.away.wash",
            "drop -> kits.away.wash",
            "drop => kits.[].wash",
            "drop -> kits.[].wash",
            "drop => kits.[][]",
            "drop -> kits.[][]",
            "drop => kits.home",
            "drop -> kits.home",
            "save => kits.third",
            "save -> kits.third",
            "drop => kits.[]",
            "drop -> kits.[]",
        ];
        let stated = facts(text, &[("name", "string")]);
        for fact in expected {
            assert!(stated.iter().any(|stated| stated == fact), "{fact} in {stated:?}");
        }
        assert!(!stated.contains(&"save => kits.home".into()), "{stated:?}");
        let held = facts("import { save } from './club'; function kick() { const kits = reactive({ home: save }), all = new Set([save]); kits; }", &[]);
        assert!(held.contains(&"save => kits.home".into()) && held.contains(&"save => all.[]".into()), "{held:?}");
        // The key is left out.
        let stated = module("const app = Fastify({});\napp.get('/fans', { : app.auth }, list);");
        assert!(stated.len() > 1 && !stated.iter().any(|stated| stated.ends_with('.')), "{stated:?}");
    }

    #[test]
    fn what_a_name_is_bound_to_where_it_is_called() {
        let kick = |body: &str| facts(&format!("function kick() {{ {body} }}\nlet onGoal = null;\nfunction set(run) {{ onGoal = run; }}\nonGoal = kick;"), &[]);
        assert_eq!(kick("onGoal();"), ["run onGoal as onGoal"]);
        assert_eq!(kick("[1].map((onGoal) => onGoal());"), ["run onGoal as onGoal unresolved"]);
        assert_eq!(kick("other();"), [""; 0]);
        assert_eq!(facts("function set(run) { onGoal = run; }\nlet onGoal;", &[("run", "")]), ["run -> module onGoal"]);
        assert_eq!(facts("function set(run, onGoal) { onGoal = run; }\nlet onGoal;", &[("run", ""), ("onGoal", "")]), ["run -> onGoal"]);
    }

    #[test]
    fn the_elements_of_a_list_are_called() {
        let text = "function kick(all, { bay }) { for (const run of all) run(); for (const run in all) run(); all[0](); this.kits['home'](); bay[1](); }";
        let (stated, calls) = function(text, &[("all", ""), ("{ bay }", "")]);
        assert_eq!(stated, ["all.[] -> run", "run run as run", "run all.[] as all[]", "run this.kits[] as this.kits.home"]);
        assert_eq!(calls, ["all[] 1 Some(90)", "this.kits.home 1 Some(100)"]);
        let pushed = "import { save } from './club'; function kick(all) { all.push(save); all.set('a', all, save); this.all.add(save); }";
        let expected = ["save => all.[]", "save -> all.[]", "save => this.all[]", "save -> this.all[]"];
        assert_eq!(facts(pushed, &[("all", "")]), expected);
        // A name that is missing holds nothing.
        assert_eq!(facts("function kick(all) { all.map((= 1) => 1); }", &[("all", "")]), [""; 0]);
    }

    #[test]
    fn a_component_is_handed_what_its_tag_says() {
        let text = "import { save } from './club';\n\
            function Page({ report }) { return <><Board onSave={save} onSave={report} {...{ save, a: 1 }} b='c' /><Board a={save} {...report} /><p a={save} /></>; }";
        let expected = ["report -> <arg@2#0>.onSave", "save => <arg@2#0>.save", "save -> <arg@2#0>.save", "Board(0) <arg@2#0>"];
        assert_eq!(facts(text, &[("{ report }", "")]), expected);
    }

    #[test]
    fn what_is_taken_out_of_a_context() {
        let text = "import { ClubContext } from './club';\n\
            function Page() { const { onSign, kits: { home }, ['a']: b, away: gone = 1, sold: out } = useContext(ClubContext); onSign(); }";
        let stated = facts(text, &[]);
        assert_eq!(stated[..2], ["ClubContext.onSign -> onSign", "ClubContext.sold -> out"]);
        assert!(stated.contains(&"run onSign as onSign".into()), "{stated:?}");
        with_tree("import { ClubContext } from './club'; const a = inject(/* of */ ClubContext, 1), b = inject(other), c = x.inject(ClubContext);", |index| {
            let walk = Values::new(index, index.tree.root(), Bound::of_module(&[]));
            let read: Vec<_> = index.of(kinds().call_expression).map(|call| walk.context_argument(call)).collect();
            assert_eq!(read, [Some("ClubContext"), None, None]);
        });
    }

    #[test]
    fn what_the_module_and_a_field_state() {
        let text =
            "import { save } from './club';\nlet run = save, away = 7;\nexport const kits = { home: save };\nrun();\nconst go = () => { const inner = save; };";
        let expected = ["save => run", "save -> run", "! kits", "save => kits.home", "save -> kits.home", "save => kits.[]", "save -> kits.[]"];
        assert_eq!(module(text), expected);
        assert_eq!(module("import './club'"), [""; 0]);
        // An object under a key that is missing is left out.
        assert_eq!(module("import save from './club'; const kits = { ,: { home: save }, };"), [""; 0]);
        let field =
            |text: &str| with_tree(text, |index| told(&field_value_flow(index, "onSave", first(index, kinds().public_field_definition).child(fields().value))));
        assert_eq!(field("class Club { onSave = this.save.bind(this) }"), ["this.save => this.onSave", "this.save -> this.onSave"]);
        assert_eq!(field("class Club { onSave = () => this.save() }"), [""; 0]);
        assert_eq!(field("class Club { onSave }"), [""; 0]);
    }

    #[test]
    fn who_writes_a_name_of_the_module() {
        let written = |text: &str, name: &str| with_tree(text, |index| index.module_flow().written.contains(name));
        assert!(written("let run; function set(go) { run = go; }", "run"));
        assert!(!written("let run; function set(run) { run = 1; }", "run"));
        assert!(!written("let run; function set() { { let run; } run = 1; }", "run"));
        assert!(!written("let run; run = require('./run');", "run"));
        assert!(!written("const run = () => {}; function set(go) { run = go; }", "run"));
        with_tree(
            "import a, { B, c as d } from './club'; import e from 'league'; import f from \"@/store\"; import * as g from '~/kits'; import h from \"'@/h\";",
            |index| {
                let of_project: Vec<_> = ["a", "B", "c", "d", "e", "f", "g", "h"].into_iter().filter(|name| index.project_imports().contains(*name)).collect();
                assert_eq!(of_project, ["a", "c", "d", "f", "g"]);
            },
        );
    }

    #[test]
    fn the_name_and_the_type_of_a_call() {
        for (name, is) in [
            ("club.sign", true),
            ("new Club", true),
            ("kits[].wash", true),
            ("kits[]", true),
            ("clubs.map(a).sort", false),
            ("club?.sign", false),
            ("kits[].home[].wash", false),
        ] {
            assert_eq!(is_joinable(name), is, "{name}");
        }
        assert!(is_joinable(&"a".repeat(100)) && !is_joinable(&"a".repeat(101)));
        let of = |text: &str| with_tree(text, |index| type_argument_of(at(index, text)).map(str::to_string));
        assert_eq!(of("React.useState<league.Club>({})").as_deref(), Some("league.Club"));
        assert_eq!([of("useState<Club, Kit>({})"), of("useState<Club[]>({})"), of("useClub<Club>({})"), of("useState({})")], [None, None, None, None]);
    }

    #[test]
    fn a_long_chain_is_read() {
        let text = format!("function kick(run) {{ x = run{}; run(); }}", ".then((a) => a)".repeat(300));
        assert_eq!(facts(&text, &[("run", "")]).last().unwrap(), "run run as run");
        let deep = format!("function kick(run) {{ {} run(); {} }}", "{".repeat(2000), "}".repeat(2000));
        assert_eq!(facts(&deep, &[("run", "")]), ["run run as run"]);
    }
}
