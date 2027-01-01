//! Where the one declaration stands that the name of a call is bound to.
//!
//! It is only said where the file has another function of that name. The lines and the wrappers around functions let one guess
//! which of several a call means; the scopes of the tree say it. In a bundle every scope uses the same few letters again.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::LazyLock;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::first_units;

use crate::block_scope::{binding_at, is_function_value, nearest_binding, pattern_names, span_of, NameSet};
use crate::di::is_class_like;
use crate::index::Index;
use crate::per_node::PerNode;
use crate::records::{Call, Span};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, kinds_where, Steps};
use crate::wrapped_functions::{handler_of, wrapped_callee_name, wrapped_function};

/// What the name of a call is bound to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum NameBinding {
    /// This declaration or parameter, or the one assignment that gives it a function.
    At(Span),
    /// What another file gives, or nothing in the file.
    Outside,
}

/// What was asked of the names of a file's functions.
#[derive(Default)]
pub struct BindingAnswers<'t> {
    /// What the statements that write a name give each of its bindings.
    writes: RefCell<LookupMap<String, Rc<LookupMap<usize, Writes<'t>>>>>,
    /// The bindings of a name that get another value.
    rebound: RefCell<LookupMap<String, Rc<LookupSet<usize>>>>,
    /// The words of the call whose result a binding holds.
    words: PerNode<NameSet<'t>>,
    said: RefCell<LookupMap<(usize, String), Said>>,
}

type NodesByName<'t> = LookupMap<&'t str, Vec<Node<'t>>>;

/// What a file says of the names of its functions.
#[derive(Default)]
pub struct Declarations<'t> {
    /// The declarations that may be listed as a function or a class of the name, with imports and the new names of exports. By
    /// their numbers, which ascend.
    declared: LookupMap<&'t str, Vec<usize>>,
    /// The assignments that give a name a function written in place.
    assigned: NodesByName<'t>,
    /// The assignments that load a module into it: `Card = require("card").Card`.
    loaded: NodesByName<'t>,
    /// The statements that give it anything else: `lap = Club.lap`, `({ lap } = Club)`.
    rewritten: NodesByName<'t>,
    /// The functions that are held as a member of this name.
    members: LookupMap<&'t str, Vec<Member<'t>>>,
    /// The names that an import binds to a value.
    imported: NameSet<'t>,
    /// Those of `import lap = Club.lap`.
    aliased: NameSet<'t>,
}

/// The functions that the statements that write a binding give it, and the module that one of them loads into it.
#[derive(Default)]
struct Writes<'t> {
    functions: Vec<Node<'t>>,
    module: Option<Node<'t>>,
}

/// A function that is held as a member.
struct Member<'t> {
    function: Node<'t>,
    holder: Holder<'t>,
}

/// What holds it.
#[derive(Clone, Default)]
struct Holder<'t> {
    /// It may be the global object, whose members a bare name reaches.
    is_global: bool,
    /// The expressions that name it.
    names: Vec<Node<'t>>,
}

fn is_wrapper(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression])
}

/// `exports`, `module.exports`, and a class or a namespace by how it is written (`Club`, `League.Club`): never the global
/// object, and no local name for it.
///
// port: src/extractors/plugins/javascript/name-binding.ts#OWN_HOLDER@6307a5400446
fn is_own_holder(text: &str) -> bool {
    matches!(text, "exports" | "module.exports") || text.rsplit('.').next().is_some_and(is_class_like)
}

/// The members as which a function is held, with their names: `exports.lap = function () {}`, through the call of a wrapper and
/// by each name of a chain too, and `lap: () => {}` or `lap() {}` of an object. None of these binds the name in a scope. An
/// object that a variable holds is left out, for its members are listed by their path (`club.lap`).
///
// port: src/extractors/plugins/javascript/name-binding.ts#heldAsMember@9fbef921a319
fn held_as<'t>(function: Node<'t>) -> Vec<(&'t str, Member<'t>)> {
    let (k, f) = (kinds(), fields());
    let of_object = |object: Option<Node<'t>>, key: Option<Node<'t>>| {
        let key = key.filter(|key| key.is_one_of(&[k.property_identifier, k.string]))?;
        let name = if key.is(k.string) { unquoted(key.text()) } else { key.text() };
        let holder = object.filter(|object| !name.is_empty() && object.is(k.object)).and_then(object_holder)?;
        Some((name, Member { function, holder }))
    };
    if function.is(k.method_definition) {
        return of_object(function.parent(), function.child(f.name)).into_iter().collect();
    }
    let mut held = Vec::new();
    let mut node = function;
    for around in function.around() {
        let goes_on = is_wrapper(around) || around.is(k.arguments) || (around.is(k.call_expression) && node.is(k.arguments));
        if !goes_on {
            if around.is(k.pair) {
                held.extend(of_object(around.parent(), around.child(f.key)));
            }
            if !around.is(k.assignment_expression) || around.child(f.right) != Some(node) {
                break;
            }
            if let Some(left) = around.child(f.left) {
                let name = left.child(f.property).filter(|_| left.is(k.member_expression));
                if let Some((name, holder)) = name.zip(left.child(f.object)) {
                    held.push((name.text(), Member { function, holder: Holder { is_global: !is_own_holder(holder.text()), names: vec![holder] } }));
                }
            }
        }
        node = around;
    }
    held
}

/// What holds an object, or the one that it stands in. Nothing for a variable, and for a function that returns it.
///
// port: src/extractors/plugins/javascript/name-binding.ts#literalHolder@140e473b24fe
fn object_holder(object: Node<'_>) -> Option<Holder<'_>> {
    let k = kinds();
    let mut holder = Holder::default();
    let mut node = object;
    for around in object.around() {
        if around.is(k.arguments) {
            // A value beside it may be the global object: `Object.assign(window, { lap() {} })`.
            for beside in around.named_children().filter(|beside| *beside != node && !beside.is_one_of(&[k.string, k.comment])) {
                holder.is_global = true;
                if beside.is_one_of(&[k.identifier, k.member_expression]) {
                    holder.names.push(beside);
                }
            }
        } else if around.is(k.assignment_expression) {
            holder.names.extend(around.child(fields().left));
            return Some(holder);
        } else if around.is_one_of(&[k.export_statement, k.expression_statement]) {
            return Some(holder);
        } else if !is_wrapper(around) && !around.is_one_of(&[k.call_expression, k.new_expression, k.pair, k.object]) {
            return None;
        }
        node = around;
    }
    None
}

/// Whether an import binds no value: `import type { Lap }`, `import { type Lap }`.
///
// port: src/extractors/plugins/javascript/name-binding.ts#typeOnlyImport@26cfa9300f2b
fn is_type_import(import: Node) -> bool {
    let has_word = |node: Node| node.children().any(|child| child.is_word("type"));
    let statement = || import.around().find(|around| around.is(kinds().import_statement));
    (import.is(kinds().import_specifier) && has_word(import)) || statement().is_some_and(has_word)
}

impl<'t> Declarations<'t> {
    /// Read in one walk over the tree.
    ///
    // port: src/extractors/plugins/javascript/name-binding.ts#fileNames@ec18add4fbc1
    // port: src/extractors/plugins/javascript/name-binding.ts#DECLARATIONS@9ab96accf734
    // port: src/extractors/plugins/javascript/name-binding.ts#IMPORTED@c12bb6a97e87
    // port: src/extractors/plugins/javascript/name-binding.ts#HOLDABLE@f9591a4470e8
    // port: src/extractors/plugins/javascript/name-binding.ts#READ@2d4f5bbc7cd8
    pub fn of(index: &Index<'t>) -> Self {
        let (k, f) = (kinds(), fields());
        let mut out = Declarations::default();
        for node in index.tree.nodes() {
            match node.kind() {
                _ if node.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function, k.method_definition]) => {
                    for (name, member) in held_as(node) {
                        out.members.entry(name).or_default().push(member);
                    }
                }
                kind if kind == k.import_alias => out.aliased_by(node),
                kind if kind == k.assignment_expression => out.assigned_by(node),
                _ if node.is_one_of(&[k.import_specifier, k.import_clause, k.namespace_import]) => {
                    let name = node.child(f.alias).or_else(|| node.child(f.name)).or_else(|| first_identifier(node));
                    if let Some(name) = out.declared_by(node, name).filter(|_| !is_type_import(node)) {
                        out.imported.insert(name);
                    }
                }
                kind if kind == k.export_specifier => {
                    out.declared_by(node, node.child(f.alias));
                }
                kind if kind == k.variable_declarator => {
                    // A function of the file in its place, or through a call around one: `useCallback(() => …)`.
                    if node.child(f.value).is_some_and(|value| value.is(k.call_expression) || is_function_value(value)) {
                        out.declared_by(node, node.child(f.name));
                    }
                }
                _ if node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration, k.abstract_class_declaration]) => {
                    out.declared_by(node, node.child(f.name));
                }
                _ => {}
            }
        }
        out
    }

    /// The name that it declares.
    fn declared_by(&mut self, node: Node<'t>, name: Option<Node<'t>>) -> Option<&'t str> {
        let name = name.filter(|name| name.is_one_of(&[kinds().identifier, kinds().type_identifier]))?.text();
        self.declared.entry(name).or_default().push(node.index());
        Some(name)
    }

    fn aliased_by(&mut self, alias: Node<'t>) {
        if let Some(name) = first_identifier(alias) {
            self.aliased.insert(name.text());
        }
    }

    fn assigned_by(&mut self, assignment: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some((left, right)) = assignment.child(f.left).zip(assignment.child(f.right)) else { return };
        if left.is(k.identifier) {
            let to = if is_function_value(right) {
                &mut self.assigned
            } else if loads(Some(right)) {
                &mut self.loaded
            } else {
                &mut self.rewritten
            };
            to.entry(left.text()).or_default().push(assignment);
        } else if left.is_one_of(&[k.object_pattern, k.array_pattern]) {
            let mut names = pattern_names(Some(left));
            names.sort_unstable();
            names.dedup();
            for name in names {
                self.rewritten.entry(name).or_default().push(assignment);
            }
        }
    }

    fn has_declared(&self, name: &str, node: Node) -> bool {
        self.declared.get(name).is_some_and(|declared| declared.binary_search(&node.index()).is_ok())
    }
}

fn first_identifier(node: Node<'_>) -> Option<Node<'_>> {
    node.named_children().find(|child| child.is(kinds().identifier))
}

/// The statements of a list that write the name, or none.
fn listed<'a, 't>(lists: &'a NodesByName<'t>, name: &str) -> &'a [Node<'t>] {
    lists.get(name).map_or(&[], Vec::as_slice)
}

/// What the statements that write a name give each of its bindings.
///
// port: src/extractors/plugins/javascript/name-binding.ts#writesOf@2ae1de9e9954
fn writes_of<'t>(index: &Index<'t>, declarations: &Declarations<'t>, name: &str) -> Rc<LookupMap<usize, Writes<'t>>> {
    if let Some(known) = index.binding_answers().writes.borrow().get(name) {
        return known.clone();
    }
    let mut writes: LookupMap<usize, Writes> = LookupMap::new();
    for assignment in listed(&declarations.assigned, name) {
        if let Some(bound) = binding_at(index, *assignment, name) {
            writes.entry(bound.index()).or_default().functions.push(*assignment);
        }
    }
    for assignment in listed(&declarations.loaded, name) {
        if let Some(bound) = binding_at(index, *assignment, name) {
            writes.entry(bound.index()).or_default().module = assignment.child(fields().right);
        }
    }
    let writes = Rc::new(writes);
    index.binding_answers().writes.borrow_mut().insert(name.to_string(), writes.clone());
    writes
}

/// Whether a statement gives a binding something that is neither a function in its place nor a module: it may be any function.
///
// port: src/extractors/plugins/javascript/name-binding.ts#isRewritten@a2533ea89b26
fn is_rewritten<'t>(index: &Index<'t>, declarations: &Declarations<'t>, name: &str, bound: Node<'t>) -> bool {
    if let Some(known) = index.binding_answers().rebound.borrow().get(name) {
        return known.contains(&bound.index());
    }
    let written = listed(&declarations.rewritten, name).iter().filter_map(|statement| binding_at(index, *statement, name));
    let rebound: Rc<LookupSet<usize>> = Rc::new(written.map(Node::index).collect());
    index.binding_answers().rebound.borrow_mut().insert(name.to_string(), rebound.clone());
    rebound.contains(&bound.index())
}

/// The call that loads a module in the head of a value: by its name, by a path that any function without a dot is given, or by
/// the member of a runner of tests (`jest.requireActual("./club")`, `await importOriginal()`).
///
// port: src/extractors/plugins/javascript/name-binding.ts#LOADS@94713936dd72
fn load_of(value: Node<'_>) -> Option<&str> {
    let loads = js_regex!(
        r#"(?:^|[^\w$.])(?:(?:require|import|_dereq_|__\w+_require__)\(|[\w$]+\(["'`]\.\.?\/)|\.(?:require|import)(?:Actual|Mock)[<(]|(?:^|[^\w$.])importOriginal[<(]"#
    );
    loads.exec(first_units(value.text(), 200), 0).map(|load| load.as_str())
}

/// Whether a value is what a module exports: `require("./club").Club`, `await import("./club")`. It is a function of another
/// file, or in a bundle one of this one.
///
// port: src/extractors/plugins/javascript/name-binding.ts#loads@966a31fafda3
// port: src/extractors/plugins/javascript/name-binding.ts#LOADERS@cd8b94bd79b7
fn loads(value: Option<Node>) -> bool {
    let k = kinds();
    value.is_some_and(|value| value.is_one_of(&[k.call_expression, k.member_expression, k.await_expression]) && load_of(value).is_some())
}

// port: src/extractors/plugins/javascript/name-binding.ts#holds@e9bd3ee23c2f
fn holds(outer: Node, inner: Node) -> bool {
    outer.start() <= inner.start() && inner.end() <= outer.end()
}

/// Whether the module that a value loads is none that holds one of the members. In a bundle the loader is a parameter of the
/// function around each module, or a function of the file: it may load another module of the file, so only the members of the
/// module that loads are surely not meant.
///
// port: src/extractors/plugins/javascript/name-binding.ts#loadsElsewhere@5aa64d9a589e
fn loads_elsewhere<'t>(index: &Index<'t>, value: Node<'t>, members: &[Member<'t>]) -> bool {
    let (k, f) = (kinds(), fields());
    let loader = js_regex!(r"([\w$]+)\(").first_group(load_of(value).unwrap_or(""));
    let Some(bound) = loader.and_then(|loader| nearest_binding(index, value, loader)) else { return true };
    let Some(bound) = bound else { return false };
    if bound.is(k.variable_declarator) {
        return bound.child(f.value).is_some_and(|value| js_regex!(r"\bcreateRequire\b").test(first_units(value.text(), 200)));
    }
    let module = bound.parent().filter(|module| bound.is(k.formal_parameters) || module.child(f.parameter) == Some(bound));
    module.is_some_and(|module| members.iter().all(|member| holds(module, member.function)))
}

/// The words of a text.
fn words_of(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !model::is_word(c) && c != '$').filter(|word| !word.is_empty())
}

/// Whether the call whose result a binding holds names what may lead back to a member of the file: the name itself
/// (`trace(Club.lap)`), what holds it (`bindAll(Club)`), the exports of the module or `this`.
///
// port: src/extractors/plugins/javascript/name-binding.ts#mentionsMember@8df2410f2222
fn mentions_member<'t>(index: &Index<'t>, name: &str, bound: Node<'t>, call: Node<'t>, members: &[Member<'t>]) -> bool {
    let said = index.binding_answers().words.of(bound, || words_of(call.text()).collect());
    let holders = || members.iter().flat_map(|member| &member.holder.names);
    [name, "exports", "this"].into_iter().any(|word| said.contains(word)) || holders().any(|holder| words_of(holder.text()).any(|word| said.contains(word)))
}

/// Whether a variable that is given a call is listed as a function: one that a wrapper is handed, in its place or by name.
///
// port: src/extractors/plugins/javascript/name-binding.ts#isListedWrapper@f523388d7858
fn is_listed<'t>(index: &Index<'t>, bound: Node<'t>, call: Node<'t>) -> bool {
    let is_exported = || bound.parent().and_then(Node::parent).is_some_and(|around| around.is(kinds().export_statement));
    bound.child_of(fields().name, kinds().identifier).is_some()
        && match wrapped_callee_name(index, call) {
            Some(name) => !name.is_empty(),
            None => wrapped_function(index, call).or_else(|| handler_of(index, call, is_exported())).is_some(),
        }
}

/// What a binding holds.
#[derive(Clone, Copy, PartialEq)]
enum Held {
    /// Surely no member of the file.
    Own,
    /// What a function of another file gives back.
    Outside,
}

/// Declarations and parameters that hold a function of their own.
fn is_own_binding(node: Node) -> bool {
    static OWN: LazyLock<Vec<u16>> = LazyLock::new(|| {
        let whole = ["function_expression", "generator_function", "class", "formal_parameters", "identifier"];
        kinds_where(|name| name.ends_with("_declaration") || whole.contains(&name))
    });
    OWN.contains(&node.kind())
}

/// What the binding of a name holds, and nothing where it may be a member of the file.
///
// port: src/extractors/plugins/javascript/name-binding.ts#heldBy@8c66c97b272e
fn held_by<'t>(index: &Index<'t>, name: &str, bound: Node<'t>, members: &[Member<'t>]) -> Option<Held> {
    let (k, f) = (kinds(), fields());
    if !bound.is(k.variable_declarator) {
        return is_own_binding(bound).then_some(Held::Own);
    }
    let value = bound.child(f.value)?;
    let Some(call) = (if value.is(k.await_expression) { value.named_child(0) } else { Some(value) }).filter(|call| call.is(k.call_expression)) else {
        return is_function_value(value).then_some(Held::Own);
    };
    if is_listed(index, bound, call) {
        return Some(Held::Own);
    }
    if mentions_member(index, name, bound, call, members) {
        return None;
    }
    if call.child(f.arguments).is_some_and(|arguments| arguments.named_children().any(is_function_value)) {
        return Some(Held::Own);
    }
    let mut head = call;
    while head.is_one_of(&[k.call_expression, k.member_expression]) {
        head = head.child(if head.is(k.call_expression) { f.function } else { f.object })?;
    }
    let from = nearest_binding(index, call, head.is(k.identifier).then(|| head.text())?);
    let is_outside = from.is_none_or(|from| from.is_some_and(|from| from.is(k.variable_declarator) && loads(from.child(f.value))));
    is_outside.then_some(Held::Outside)
}

/// Whether a place is in a statement that the template of a component left in the text: `;(lap(1));`. There a bare name reads
/// the members of the component first.
///
// port: src/extractors/plugins/javascript/name-binding.ts#inTemplateStatement@61c0dc6fac95
fn is_in_template(site: Node) -> bool {
    let k = kinds();
    let top = site.around().take_while(|around| !around.is(k.program)).last().unwrap_or(site);
    top.is(k.expression_statement) && top.named_child(0).is_some_and(|inner| inner.is(k.parenthesized_expression))
}

/// An answer, and whether only a member of the name makes it worth saying.
#[derive(Clone, Copy)]
struct Said {
    at: Option<NameBinding>,
    by_member: bool,
}

/// The declaration that a name is bound to at a place. Nothing where the file has no other function and no import of that name,
/// where no one declaration binds it, where a module is loaded into it, and where several assignments write it.
///
/// A function that is held as a member (`exports.lap = function () {…}`) is listed as `lap` and no bare `lap()` runs it. It
/// counts as one more function of the name, and `Outside` says that the name is an import here, the result of another file, or
/// that nothing in the file binds it. A binding that may hold the member itself says nothing.
///
// port: src/extractors/plugins/javascript/name-binding.ts#declaredAt@70f326f366e3
pub fn declared_at<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<NameBinding> {
    if name.is_empty() || !name.bytes().all(|byte| model::is_word_byte(byte) || byte == b'$') {
        return None;
    }
    let declarations = index.declarations();
    let members = declarations.members.get(name);
    if !declarations.declared.contains_key(name) && !declarations.assigned.contains_key(name) && members.is_none() {
        return None;
    }
    let said = match nearest_binding(index, site, name) {
        Some(None) => return None,
        None => {
            let is_outside = members.is_some_and(|members| {
                declarations.imported.contains(name) || (!declarations.declared.contains_key(name) && is_bound_nowhere(index, declarations, name, members))
            });
            Said { at: is_outside.then_some(NameBinding::Outside), by_member: true }
        }
        Some(Some(bound)) => {
            let key = (bound.index(), name.to_string());
            let known = index.binding_answers().said.borrow().get(&key).copied();
            known.unwrap_or_else(|| {
                let said = said_of(index, declarations, name, bound);
                index.binding_answers().said.borrow_mut().insert(key, said);
                said
            })
        }
    };
    said.at.filter(|_| !said.by_member || !is_in_template(site))
}

/// What a call of a name runs where the scopes bind it here.
///
// port: src/extractors/plugins/javascript/name-binding.ts#saidOf@2a63f4343cf9
fn said_of<'t>(index: &Index<'t>, declarations: &Declarations<'t>, name: &str, bound: Node<'t>) -> Said {
    let members = declarations.members.get(name).map(Vec::as_slice);
    let by_member = |at| Said { at, by_member: true };
    let writes = writes_of(index, declarations, name);
    let writes = writes.get(&bound.index());
    let mine = writes.map_or(&[][..], |writes| &writes.functions);
    let is_declared = declarations.has_declared(name, bound);
    let count = declarations.declared.get(name).map_or(0, Vec::len) + listed(&declarations.assigned, name).len();
    let others = count - usize::from(is_declared) - mine.len();
    let is_rewritten = || is_rewritten(index, declarations, name, bound);
    let value = bound.child(fields().value).filter(|value| bound.is(kinds().variable_declarator) && loads(Some(*value)));
    if let Some(module) = value.or_else(|| writes?.module) {
        // Where the file declares a function of the name too, the module of a bundle may be the one that exports it.
        let is_outside = members.is_some_and(|members| mine.is_empty() && others == 0 && !is_rewritten() && loads_elsewhere(index, module, members));
        return by_member(is_outside.then_some(NameBinding::Outside));
    }
    if mine.len() > 1 || (mine.len() == 1 && is_declared) {
        return by_member(None);
    }
    let at = mine.first().copied().unwrap_or(bound);
    if others > 0 {
        return Said { at: Some(NameBinding::At(span_of(index, at))), by_member: false };
    }
    let Some(members) = members.filter(|_| !is_rewritten()) else { return by_member(None) };
    by_member(match if mine.is_empty() { held_by(index, name, bound, members) } else { Some(Held::Own) } {
        Some(Held::Outside) => Some(NameBinding::Outside),
        Some(Held::Own) => members.iter().any(|member| !holds(at, member.function)).then_some(NameBinding::At(span_of(index, at))),
        None => None,
    })
}

/// Whether nothing in the file gives a bare name a function: no alias, no assignment, and no member that the global object may
/// have.
///
// port: src/extractors/plugins/javascript/name-binding.ts#boundNowhere@70d7d5bd472c
fn is_bound_nowhere(index: &Index, declarations: &Declarations, name: &str, members: &[Member]) -> bool {
    let is_given = declarations.aliased.contains(name)
        || [&declarations.rewritten, &declarations.assigned, &declarations.loaded].iter().any(|lists| lists.contains_key(name));
    if is_given || members.iter().any(|member| member.holder.is_global) {
        return false;
    }
    !index.copies_to_global()
}

/// Whether a file copies members to the global object: `Object.assign(global, exports)`. Those of an object that is written
/// there say so themselves.
pub fn copies_to_global(index: &Index) -> bool {
    js_regex!(r"\b(?:assign|extend)\((?:global|globalThis|window|self), ?[\w$]").test(index.text)
}

/// Puts what binds the name of a call into it.
///
// port: src/extractors/plugins/javascript/name-binding.ts#declaredField@acaa2932cc9b
pub fn declared_field<'t>(index: &Index<'t>, call: &mut Call<'t>, site: Node<'t>, name: &str) {
    name_binding_fields(call, declared_at(index, site, name));
}

// port: src/extractors/shared/name-binding-fields.ts#nameBindingFields@341ef5e60a24
pub fn name_binding_fields<'t>(call: &mut Call<'t>, binding: Option<NameBinding>) {
    match binding {
        Some(NameBinding::Outside) => call.bound_outside = true,
        Some(NameBinding::At(at)) => call.declared_at = Some(at),
        None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// What each call `lap()` of a text is bound to: the line of the declaration, or `outside`.
    fn bound(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let sites = index
                .tree
                .nodes()
                .filter(|node| node.is(kinds().identifier) && node.text() == "lap" && node.parent().is_some_and(|call| call.is(kinds().call_expression)));
            let answers = sites.map(|site| match declared_at(index, site, "lap") {
                Some(NameBinding::At(at)) => at.line.to_string(),
                Some(NameBinding::Outside) => "outside".to_string(),
                None => "-".to_string(),
            });
            answers.collect()
        })
    }

    #[test]
    fn one_of_several_functions_is_the_one_in_scope() {
        assert_eq!(bound("function lap() {}\nfunction race() {\n  function lap() {}\n  lap();\n}\nlap();"), ["3", "1"]);
        assert_eq!(bound("function lap() {}\nlap();"), ["-"]);
        assert_eq!(bound("function lap() {}\nfunction race(lap) {\n  lap();\n}"), ["2"]);
        assert_eq!(bound("let lap;\nlap = function () {};\nlap();\nfunction race() { function lap() {} }"), ["2"]);
        assert_eq!(bound("let lap;\nlap = () => 1;\nlap = () => 2;\nlap();\nfunction race() { function lap() {} }"), ["-"]);
    }

    #[test]
    fn a_member_is_run_by_no_bare_name() {
        assert_eq!(bound("import { lap } from './car';\nexports.lap = () => lap();"), ["outside"]);
        assert_eq!(bound("exports.lap = () => {};\nlap();"), ["outside"]);
        assert_eq!(bound("import type { lap } from './car';\nmodule.exports = { lap() {} };\nlap();"), ["-"]);
        assert_eq!(bound("Object.assign(window, { lap() {} });\nlap();"), ["-"]);
        assert_eq!(bound("exports.lap = () => {};\nObject.assign(global, exports);\nlap();"), ["-"]);
        assert_eq!(bound("exports.lap = () => {};\nlap = race;\nlap();"), ["-"]);
        assert_eq!(bound("exports.lap = () => {};\nfunction race(lap) { lap(); }\n;(lap());"), ["2", "-"]);
    }

    #[test]
    fn a_loaded_module_gives_it_from_outside() {
        assert_eq!(bound("const lap = require('./car').lap;\nexports.lap = () => lap();"), ["outside"]);
        assert_eq!(bound("define(function (require, exports) { const lap = require('./car').lap; exports.lap = () => lap(); });"), ["outside"]);
        assert_eq!(bound("define(function (require) { const lap = require('./car').lap; lap(); });\nexports.lap = () => {};"), ["-"]);
        assert_eq!(bound("const { lap } = useCar();\nexports.lap = () => lap();"), ["outside"]);
        assert_eq!(bound("const { lap } = trace(exports);\nexports.lap = () => lap();"), ["-"]);
        assert_eq!(bound("const lap = debounce(() => 1);\nexports.lap = () => lap();"), ["1"]);
    }
}
