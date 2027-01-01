//! What a file watches of the stores, and what it gives a value in them: stores of Pinia, functions that keep a state of their
//! own (`useClubs`), and the mutations and getters of Vuex.

use std::borrow::Cow;

use file_tree::{Node, Walk};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::functions_classes::origins::pinia_store_of;
use crate::index::Index;
use crate::node_utils::{innermost, NamedLines};
use crate::reactive_cells::options::{is_falsy_write, is_object_of_member};
use crate::reactive_cells::parts::{
    arguments_of, cell_path, chain_of, getter_of, import_sources, is_function_value, is_object_of, plain_key, read_path, steps_path, MUTATORS,
};
use crate::reactive_cells::{state_param_reads, VUEX};
use crate::records::{GetterReads, Keyed, StateWrite, StoreDerived, StoreWatch, StoreWatcher, StoreWrite, Text, SETUP};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// What a file watches of the stores, and what it gives a value in them.
///
// port: src/extractors/plugins/javascript/store-watch.ts#storeWatch@b7011dfcf679
pub fn store_watch<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Option<StoreWatch<'t>> {
    let text = index.text;
    let mut stores = Stores { index, functions, writes: Vec::new(), known: LookupSet::new(), derived: Vec::new() };
    if text.contains("defineStore") {
        stores.read_pinia();
    }
    if js_regex!(r"\buse[A-Z][\w$]*").test(text) && js_regex!(r"\b(?:ref|reactive|shallowRef|shallowReactive)\s*\(").test(text) {
        stores.read_composables();
    }
    let Stores { mut writes, derived, .. } = stores;
    writes.extend(writes_through_factories(index, functions));
    let state_writes = if js_regex!(r"mutations", "i").test(text) { vuex_state_writes(index, functions) } else { Vec::new() };
    let getter_reads = if js_regex!(r"getters", "i").test(text) { vuex_getter_reads(index) } else { Vec::new() };
    let watch = StoreWatch { watchers: watchers(index, functions), writes, derived, state_writes, getter_reads };
    let is_any =
        !watch.watchers.is_empty() || !watch.writes.is_empty() || !watch.derived.is_empty() || !watch.state_writes.is_empty() || !watch.getter_reads.is_empty();
    is_any.then_some(watch)
}

/// The functions that run when what a store holds changes: one for a line, by its first watcher.
fn watchers<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Vec<StoreWatcher<'t>> {
    let facts = index.cells();
    let declared: LookupSet<&str> = functions.iter().map(|function| &*function.name).collect();
    let mut known: LookupSet<(Text, u32)> = LookupSet::new();
    let mut watchers = Vec::new();
    for trigger in &facts.store_triggers {
        let named = trigger.runs.node.map(|node| node.index()).and_then(|node| facts.held.get(&node).or_else(|| facts.option_names.get(&node)));
        let function = named.cloned().or(trigger.runs.callee.map(Into::into)).filter(|name| declared.contains(&**name));
        let line = index.line(trigger.at);
        if let Some(function) = function.filter(|function| known.insert((function.clone(), line))) {
            watchers.push(StoreWatcher { reads: trigger.reads.clone(), function, line, immediate: trigger.immediate, truthy_only: trigger.truthy_only });
        }
    }
    watchers
}

/// What a component gives a value in a store that it holds, by the function it has the store from. The state of Vuex changes by
/// its mutations only.
fn writes_through_factories<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Vec<StoreWrite<'t>> {
    let mut known: LookupSet<(&str, &str, Text, u32)> = LookupSet::new();
    let mut writes = Vec::new();
    for write in index.cells().store_writes.iter().filter(|write| write.factory != VUEX) {
        let function = match write.node {
            None => Some(Text::Borrowed(SETUP)),
            Some(_) => innermost(functions, write.line).map(|function| function.name.clone()),
        };
        let Some(function) = function.filter(|name| !name.is_empty()) else { continue };
        if known.insert((write.factory, &write.path, function.clone(), write.line)) {
            writes.push(StoreWrite {
                store: write.factory.into(),
                path: write.path.clone().into(),
                function,
                line: write.line,
                spelling: write.path.split('.').find(|step| *step != "[]").unwrap_or_default().to_owned().into(),
                via_factory: true,
                falsy: write.falsy,
                instance: false,
            });
        }
    }
    writes
}

/// A node and what stands in it, without the functions that have a `this` of their own. An arrow function has none.
struct Statements<'t> {
    body: Node<'t>,
    walk: Walk<'t>,
}

// port: src/extractors/plugins/javascript/store-watch.ts#walk@4a046f1b3aa7
fn statements_of(body: Node<'_>) -> Statements<'_> {
    Statements { body, walk: body.and_below() }
}

impl<'t> Iterator for Statements<'t> {
    type Item = Node<'t>;

    fn next(&mut self) -> Option<Node<'t>> {
        loop {
            let node = self.walk.next()?;
            if node == self.body || !has_own_this(node) {
                return Some(node);
            }
            self.walk.pass(node);
        }
    }
}

// port: src/extractors/plugins/javascript/store-watch.ts#FUNCTION_NODES@297f0648f844
fn has_own_this(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.function_expression, k.method_definition, k.generator_function])
}

/// The members of the state that a target names, if it begins at the state.
///
// port: src/extractors/plugins/javascript/store-watch.ts#targetOf@90b8878932ef
fn target_of<'t>(target: Option<Node<'t>>, is_root: &dyn Fn(Node<'t>) -> bool, mutated: bool) -> Option<Vec<&'t str>> {
    let (root, steps) = chain_of(target?);
    root.filter(|root| is_root(*root)).map(|_| steps_path(steps, mutated))
}

/// The target of an assignment or of `count++`.
fn assigned(node: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    if node.is(k.update_expression) {
        return node.child(f.argument);
    }
    node.child(f.left).filter(|_| node.is_one_of(&[k.assignment_expression, k.augmented_assignment_expression]))
}

/// The object that a call changes in place, as `picked` in `picked.push(club)`.
fn mutated<'t>(callee: Node<'t>) -> Option<Node<'t>> {
    let method = callee.text_of(fields().property).filter(|_| callee.is(kinds().member_expression))?;
    callee.child(fields().object).filter(|_| MUTATORS.contains(&method))
}

/// What one statement of an action or a mutation does with the state.
enum Effect<'t> {
    /// Members of the state have a new value: each with where it stands, and whether that only switches it off.
    Writes(Vec<(Node<'t>, Vec<&'t str>, bool)>),
    /// `this.$patch((state) => …)`.
    Runs(Node<'t>),
}

// port: src/extractors/plugins/javascript/store-watch.ts#writesIn@d86e0a6fd6d0
fn effect_of<'t>(node: Node<'t>, is_root: &dyn Fn(Node<'t>) -> bool) -> Option<Effect<'t>> {
    let (k, f) = (kinds(), fields());
    if !node.is(k.call_expression) {
        let path = target_of(assigned(node), is_root, false).filter(|path| !path.is_empty())?;
        return Some(Effect::Writes(vec![(node, path, is_falsy_write(node))]));
    }
    let callee = node.child_of(f.function, k.member_expression)?;
    let method = callee.text_of(f.property).unwrap_or_default();
    if matches!(method, "$patch" | "$reset") && callee.child(f.object).is_some_and(is_root) {
        let everything = (node, Vec::new(), false);
        return Some(match arguments_of(node).next().filter(|_| method == "$patch") {
            Some(given) if is_function_value(given) => Effect::Runs(given),
            Some(given) if given.is(k.object) => Effect::Writes(given.named_children().map(|member| patched(member).unwrap_or(everything.clone())).collect()),
            _ => Effect::Writes(vec![everything]),
        });
    }
    let path = target_of(mutated(callee), is_root, true).filter(|path| path[0] != "[]")?;
    Some(Effect::Writes(vec![(node, path, false)]))
}

/// The member that an entry of `$patch({ … })` gives a value.
fn patched<'t>(member: Node<'t>) -> Option<(Node<'t>, Vec<&'t str>, bool)> {
    let key = if member.is(kinds().pair) { plain_key(member.text_of(fields().key)?) } else { member.text() };
    let is_named = member.is_one_of(&[kinds().pair, kinds().shorthand_property_identifier]) && !key.is_empty();
    is_named.then(|| (member, vec![key], false))
}

/// A value that code runs with when it changes, in a function that keeps it.
#[derive(Clone, Copy)]
struct Cell {
    /// Its members are read off the value itself, not off `value`.
    reactive: bool,
    /// Only a new value counts, not what changes inside of it.
    opaque: bool,
    /// All who call the function have the same one.
    shared: bool,
}

/// What a call makes, if it is a cell.
///
// port: src/extractors/plugins/javascript/store-watch.ts#REF_CELLS@4725455437c7
// port: src/extractors/plugins/javascript/store-watch.ts#REACTIVE_CELLS@998788957596
fn cell_of(call: Node, shared: bool) -> Option<Cell> {
    let (reactive, opaque) = match call.text_of(fields().function)? {
        "ref" | "useStorage" | "useLocalStorage" | "useSessionStorage" => (false, false),
        "shallowRef" | "customRef" => (false, true),
        "reactive" => (true, false),
        "shallowReactive" => (true, true),
        _ => return None,
    };
    Some(Cell { reactive, opaque, shared })
}

/// The names that a declaration gives what a call answers.
fn called<'t>(declaration: Node<'t>) -> impl Iterator<Item = (&'t str, Node<'t>)> {
    let (k, f) = (kinds(), fields());
    let is_declaration = declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]);
    let locals = declaration.named_children().filter(move |local| is_declaration && local.is(k.variable_declarator));
    locals.filter_map(move |local| Some((local.child_of(f.name, k.identifier)?.text(), local.child_of(f.value, k.call_expression)?)))
}

/// What a setup function keeps.
struct Setup<'t> {
    cells: LookupMap<&'t str, Cell>,
    computeds: LookupMap<&'t str, Node<'t>>,
    /// The names under which it answers its locals.
    exposed: Keyed<'t, Text<'t>>,
}

impl<'t> Setup<'t> {
    /// With what is shared, if it is a function of its own and no store. The state of a store is what its setup answers; what
    /// such a function keeps for itself is still what its computed values read.
    fn of(body: Node<'t>, shared: Option<&[(&'t str, Cell)]>) -> Self {
        let (k, f) = (kinds(), fields());
        let mut declared = Vec::new();
        let mut setup = Setup { cells: LookupMap::new(), computeds: LookupMap::new(), exposed: Keyed::default() };
        for statement in body.named_children() {
            for (name, call) in called(statement) {
                if let Some(cell) = cell_of(call, false) {
                    declared.push((name, cell));
                } else if let Some(getter) = getter_of(arguments_of(call).next()).filter(|_| call.text_of(f.function) == Some("computed")) {
                    setup.computeds.insert(name, getter);
                }
            }
            let mut answer = statement.named_child(0).filter(|_| statement.is(k.return_statement));
            while let Some(inside) = answer.filter(|answer| answer.is(k.parenthesized_expression)) {
                answer = inside.named_child(0);
            }
            for member in answer.filter(|answer| answer.is(k.object)).into_iter().flat_map(Node::named_children) {
                if member.is(k.shorthand_property_identifier) {
                    setup.exposed.set(member.text(), member.text().into());
                } else if let Some(local) = member.child_of(f.value, k.identifier).filter(|_| member.is(k.pair)) {
                    if let Some(key) = member.text_of(f.key).filter(|key| !key.is_empty()) {
                        setup.exposed.set(local.text(), key.into());
                    }
                }
            }
        }
        let own: Vec<_> = declared.into_iter().filter(|(name, _)| shared.is_some() || setup.exposed.get(name).is_some()).collect();
        for (name, cell) in shared.into_iter().flatten().copied().chain(own) {
            setup.cells.insert(name, cell);
        }
        setup
    }

    /// The name of a cell for others. One that is not answered has a `~` before it.
    fn key(&self, local: &str) -> Text<'t> {
        self.exposed.get(local).cloned().unwrap_or_else(|| format!("~{local}").into())
    }

    /// The cells that a computed value reads, also through others it reads. One it does more with than answer is read with all
    /// below it.
    fn reads_of(&self, index: &Index<'t>, name: &str) -> Vec<String> {
        let places = |name: &str| {
            let names = self.computeds.get(name).map(|body| index.below(*body, kinds().identifier).filter(|name| !is_member_name(*name)));
            names.into_iter().flatten().collect::<Vec<_>>().into_iter()
        };
        let mut seen: LookupSet<&str> = LookupSet::from_iter([name]);
        let (mut reads, mut known): (Vec<String>, LookupSet<String>) = (Vec::new(), LookupSet::new());
        let mut open = vec![(places(name), false)];
        while let Some((left, is_whole)) = open.last_mut() {
            let Some(place) = left.next() else {
                open.pop();
                continue;
            };
            let read = read_path(place);
            let is_whole = *is_whole || read.deep || !read.returned;
            if let Some(cell) = self.cells.get(place.text()) {
                let path = if cell.reactive { Some(&read.path[..]) } else { read.path.strip_prefix(&["value"]) };
                if let Some(path) = path {
                    let path = cell_path(&self.key(place.text()), path) + if is_whole { "*" } else { "" };
                    if known.insert(path.clone()) {
                        reads.push(path);
                    }
                }
            } else if self.computeds.contains_key(place.text()) && seen.insert(place.text()) {
                open.push((places(place.text()), is_whole));
            }
        }
        reads
    }
}

fn is_member_name(name: Node) -> bool {
    name.parent().is_some_and(|around| around.is(kinds().member_expression) && around.child(fields().property) == Some(name))
}

/// The stores that a file makes, and what is given a value in them.
struct Stores<'i, 't> {
    index: &'i Index<'t>,
    functions: &'i [NamedLines<'t>],
    writes: Vec<StoreWrite<'t>>,
    known: LookupSet<(Text<'t>, String, Text<'t>, u32)>,
    derived: Vec<StoreDerived<'t>>,
}

impl<'t> Stores<'_, 't> {
    // port: src/extractors/plugins/javascript/store-watch.ts#pushWrite@3154fc07e916
    fn write(&mut self, store: &Text<'t>, node: Node<'t>, path: &[&str], falsy: bool, instance: bool) {
        let line = self.index.line(node);
        let function = innermost(self.functions, line).map(|function| function.name.clone()).filter(|name| !name.is_empty());
        let Some(function) = function else { return };
        let joined = path.join(".");
        if self.known.insert((store.clone(), joined.clone(), function.clone(), line)) {
            let spelling = path.iter().find(|step| **step != "[]").copied().unwrap_or_default();
            let spelling = spelling.strip_prefix('~').unwrap_or(spelling).to_owned().into();
            self.writes.push(StoreWrite { store: store.clone(), path: joined.into(), function, line, spelling, via_factory: false, falsy, instance });
        }
    }

    // port: src/extractors/plugins/javascript/store-watch.ts#storeWrites@6a781a415451
    fn read_pinia(&mut self) {
        for declarator in self.index.of(kinds().variable_declarator) {
            let Some(store) = pinia_store_of(self.index, declarator) else { continue };
            if let Some(options) = store.options {
                self.read_options(&store.class_name, options);
            } else if let Some(setup) = store.setup {
                self.read_setup(&store.class_name, setup, None);
            }
        }
    }

    /// The actions of a store that is written with options.
    ///
    // port: src/extractors/plugins/javascript/store-watch.ts#optionStoreWrites@239cc37254ac
    fn read_options(&mut self, store: &Text<'t>, options: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let groups = options.named_children().filter(|member| member.is(k.pair) && member.text_of(f.key) == Some("actions"));
        for member in groups.filter_map(|group| group.child_of(f.value, k.object)).flat_map(Node::named_children) {
            let action = if member.is(k.pair) { member.child(f.value).filter(|value| has_own_this(*value)) } else { Some(member) };
            if let Some(body) = action.filter(|action| member.is(k.pair) || action.is(k.method_definition)).and_then(|action| action.child(f.body)) {
                self.read_action(store, body);
            }
        }
    }

    /// What an action does with `this`, and with the state that a function in `$patch` is given. Such a function is walked once
    /// with its state and once as a part of what it stands in. Deep in others the first is enough.
    fn read_action(&mut self, store: &Text<'t>, body: Node<'t>) {
        const DEEP: usize = 4;
        let (k, f) = (kinds(), fields());
        let mut states: Vec<&str> = Vec::new();
        let mut open = vec![(statements_of(body), None)];
        while let Some((statements, state)) = open.last_mut() {
            let Some(node) = statements.next() else {
                states.retain(|other| Some(*other) != *state);
                open.pop();
                continue;
            };
            match effect_of(node, &|root| root.is(k.this) || root.is(k.identifier) && states.contains(&root.text())) {
                Some(Effect::Writes(writes)) => writes.into_iter().for_each(|(node, path, falsy)| self.write(store, node, &path, falsy, false)),
                Some(Effect::Runs(function)) => {
                    let state = first_parameter(function).filter(|state| state.is(k.identifier));
                    if let (Some(state), Some(body)) = (state, function.child(f.body)) {
                        if open.len() > DEEP {
                            open.last_mut().into_iter().for_each(|(statements, _)| statements.walk.pass(function));
                        }
                        states.push(state.text());
                        open.push((statements_of(body), Some(state.text())));
                    }
                }
                None => {}
            }
        }
    }

    /// The functions of a file that keep a state (`useClubs`). A cell outside of them is one for all who call them.
    ///
    // port: src/extractors/plugins/javascript/store-watch.ts#composableWrites@1934ae7fc9ab
    fn read_composables(&mut self) {
        let (k, f) = (kinds(), fields());
        let statement = |node: Node<'t>| if node.is(k.export_statement) { node.child(f.declaration) } else { Some(node) };
        let statements: Vec<Node> = self.index.tree.root().named_children().filter_map(statement).collect();
        let shared: Vec<_> = statements.iter().flat_map(|statement| called(*statement)).filter_map(|(name, call)| Some((name, cell_of(call, true)?))).collect();
        let is_composable = |name: &str| js_regex!(r"^use[A-Z]").test(name);
        for statement in statements {
            if statement.is(k.function_declaration) {
                if let Some(name) = statement.text_of(f.name).filter(|name| is_composable(name)) {
                    self.read_setup(&name.into(), statement, Some(&shared));
                }
            } else if statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
                for local in statement.named_children().filter(|local| local.is(k.variable_declarator)) {
                    let name = local.child_of(f.name, k.identifier).map(Node::text).filter(|name| is_composable(name));
                    if let (Some(name), Some(function)) = (name, local.child(f.value).filter(|value| is_function_value(*value))) {
                        self.read_setup(&name.into(), function, Some(&shared));
                    }
                }
            }
        }
    }

    /// What a setup function keeps and gives a value.
    ///
    // port: src/extractors/plugins/javascript/store-watch.ts#setupStoreWrites@8541686cc19b
    // port: src/extractors/plugins/javascript/store-watch.ts#derivedMembers@1b9a4ec92b8c
    fn read_setup(&mut self, store: &Text<'t>, function: Node<'t>, shared: Option<&[(&'t str, Cell)]>) {
        let k = kinds();
        let Some(body) = function.child_of(fields().body, k.statement_block) else { return };
        let setup = Setup::of(body, shared);
        if setup.cells.is_empty() {
            return;
        }
        for (local, member) in setup.exposed.rows() {
            let reads = if setup.computeds.contains_key(&**local) { setup.reads_of(self.index, local) } else { Vec::new() };
            if !reads.is_empty() {
                self.derived.push(StoreDerived { store: store.clone(), member: member.clone(), reads: reads.into_iter().map(Cow::Owned).collect() });
            }
        }
        for node in body.of_kinds(&[k.assignment_expression, k.augmented_assignment_expression, k.update_expression, k.call_expression]) {
            let is_call = node.is(k.call_expression);
            let target = if is_call { node.child(fields().function).and_then(mutated) } else { assigned(node) };
            let Some((Some(root), steps)) = target.map(chain_of) else { continue };
            let Some(cell) = setup.cells.get(root.text()).filter(|_| root.is(k.identifier)) else { continue };
            let steps = steps_path(steps, is_call);
            let Some(path) = (if cell.reactive { Some(&steps[..]) } else { steps.strip_prefix(&["value"]) }) else { continue };
            let is_unseen = if cell.opaque { is_call || path.len() > usize::from(cell.reactive) } else { false };
            if is_unseen || cell.reactive && path.is_empty() {
                continue;
            }
            let key = setup.key(root.text());
            let path = [&[&*key], path].concat();
            self.write(store, node, &path, is_falsy_write(node), shared.is_some() && !cell.shared);
        }
    }
}

/// The first parameter of a function, as it is written.
fn first_parameter(function: Node<'_>) -> Option<Node<'_>> {
    let parameters = function.child(fields().parameters);
    parameters.and_then(|parameters| parameters.named_child(0)).or(function.child(fields().parameter))
}

/// The objects that a file names so, as a member of another object or as a variable, each with that name.
fn tables<'t>(index: &Index<'t>, member: &'static str, is_variable: impl Fn(&str) -> bool) -> Vec<(&'t str, Node<'t>)> {
    let (k, f) = (kinds(), fields());
    let named = |node: Node<'t>, name| Some((node.text_of(name)?, node.child_of(f.value, k.object)?));
    let members = index.of(k.pair).filter_map(|pair| named(pair, f.key)).filter(|(key, _)| plain_key(key) == member).map(|(_, table)| (member, table));
    let variables = index.of(k.variable_declarator).filter_map(|local| named(local, f.name)).filter(|(name, _)| is_variable(name));
    members.chain(variables).collect()
}

/// The state that each mutation of Vuex gives a value. A path is that below the module; it is empty for all of its state.
///
// port: src/extractors/plugins/javascript/store-watch.ts#vuexStateWrites@af032d9f9424
fn vuex_state_writes<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Vec<StateWrite<'t>> {
    let (k, f) = (kinds(), fields());
    let sources = import_sources(index);
    let mut known: LookupSet<(String, Text, u32)> = LookupSet::new();
    let mut found = Vec::new();
    let mut write = |node: Node<'t>, path: &[&'t str], falsy: bool| {
        let line = index.line(node);
        let function = innermost(functions, line).map(|function| function.name.clone()).filter(|name| !name.is_empty());
        let path = if path.first() == Some(&"[]") { &[] } else { path };
        let Some(function) = function.filter(|function| known.insert((path.join("."), function.clone(), line))) else { return };
        let spelling = path.first().copied().unwrap_or_default().into();
        found.push(StateWrite { path: path.join(".").into(), function, line, spelling, falsy });
    };
    let is_own = |callee: &str| js_regex!(r"^(?:Object\.assign|Vue\.set|Vue\.delete|Vue\.\$set|\$set)$").test(callee);
    let is_of_vue = |callee: &str| matches!(callee, "set" | "del") && sources.get(callee) == Some(&"vue");
    for (_, table) in tables(index, "mutations", |name| js_regex!(r"(?:^|[a-z])[mM]utations$").test(name)) {
        for member in table.named_children() {
            let mutation = if member.is(k.pair) { member.child(f.value).filter(|value| is_function_value(*value)) } else { Some(member) };
            let Some(mutation) = mutation.filter(|mutation| member.is(k.pair) || mutation.is(k.method_definition)) else { continue };
            let parameter = first_parameter(mutation).and_then(|first| {
                if first.is_one_of(&[k.required_parameter, k.optional_parameter]) {
                    first.child(f.pattern)
                } else {
                    Some(first)
                }
            });
            let state = parameter.filter(|parameter| parameter.is(k.identifier)).map(Node::text).filter(|name| matches!(*name, "state" | "_state"));
            let (Some(state), Some(body)) = (state, mutation.child(f.body)) else { continue };
            let is_root = |root: Node<'t>| root.is(k.identifier) && root.text() == state;
            for node in statements_of(body) {
                if let Some(Effect::Writes(writes)) = effect_of(node, &is_root) {
                    writes.into_iter().for_each(|(node, path, falsy)| write(node, &path, falsy));
                }
            }
            // `Object.assign(state.filters, given)` and `Vue.set(state.byId, id, club)`.
            for call in statements_of(body).filter(|node| node.is(k.call_expression)) {
                if call.text_of(f.function).is_some_and(|callee| is_own(callee) || is_of_vue(callee)) {
                    if let Some(path) = target_of(arguments_of(call).next(), &is_root, true) {
                        write(call, &path, false);
                    }
                }
            }
        }
    }
    found
}

/// The getters that a getter reads of the parameter with this number, as they are written.
///
// port: src/extractors/plugins/javascript/store-watch.ts#getterKeysOf@cd22f694024c
fn getter_keys_of<'t>(function: Node<'t>, number: usize) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let parameter = function.child(f.parameters).and_then(|parameters| parameters.named_child(number));
    let name = parameter.and_then(|parameter| if parameter.is(k.required_parameter) { parameter.child(f.pattern) } else { Some(parameter) });
    let name = name.map(Node::text).filter(|name| js_regex!(r"^[\w$]+$").test(*name));
    let (Some(name), Some(body)) = (name, function.child(f.body)) else { return Vec::new() };
    let key = |place: Node<'t>| {
        let around = place.parent().filter(|around| is_object_of(place, *around))?;
        match around.kind() {
            kind if kind == k.member_expression => around.text_of(f.property),
            kind if kind == k.subscript_expression => around.child_of(f.index, k.string).map(|key| unquoted(key.text())),
            _ => None,
        }
    };
    let names = [k.identifier];
    let places = body.of_kinds(&names).filter(|place| place.text() == name);
    unique(places.filter_map(key).filter(|key| !key.is_empty()))
}

/// Each text once, where it stands first.
fn unique<'t, T: Into<Text<'t>>>(texts: impl IntoIterator<Item = T>) -> Vec<Text<'t>> {
    let mut known: LookupSet<Text> = LookupSet::new();
    texts.into_iter().map(Into::into).filter(|text| known.insert(text.clone())).collect()
}

/// The state and the other getters that each getter of Vuex reads.
///
// port: src/extractors/plugins/javascript/store-watch.ts#vuexGetterReads@381fd7fd70ab
fn vuex_getter_reads<'t>(index: &Index<'t>) -> Vec<GetterReads<'t>> {
    let (k, f) = (kinds(), fields());
    let mut known: LookupSet<(&str, &str)> = LookupSet::new();
    let mut found = Vec::new();
    for (table, members) in tables(index, "getters", |name| js_regex!(r"(?:^|[a-z])[gG]etters$").test(name)) {
        for member in members.named_children() {
            let is_method = member.is(k.method_definition);
            let getter = if is_method { Some(member) } else { member.child(f.value).filter(|_| member.is(k.pair)) };
            let name = member.text_of(if is_method { f.name } else { f.key }).map(plain_key).filter(|name| !name.is_empty());
            let (Some(getter), Some(name)) = (getter, name) else { continue };
            let paths = if is_method { method_reads(member) } else { state_param_reads(getter, 0) };
            let reads = GetterReads {
                name: name.into(),
                table: table.into(),
                paths: unique(paths),
                getters: getter_keys_of(getter, 1),
                root_paths: unique(state_param_reads(getter, 2)),
                root_getters: getter_keys_of(getter, 3),
            };
            let is_any = !reads.paths.is_empty() || !reads.getters.is_empty() || !reads.root_paths.is_empty() || !reads.root_getters.is_empty();
            if is_any && known.insert((name, table)) {
                found.push(reads);
            }
        }
    }
    found
}

/// The state that a getter reads that is written as a method. What it is used for is not looked at.
fn method_reads(method: Node) -> Vec<String> {
    let (k, f) = (kinds(), fields());
    let parameter = method.child(f.parameters).and_then(|parameters| parameters.named_child(0));
    let name = parameter.and_then(|parameter| if parameter.is(k.required_parameter) { parameter.child(f.pattern) } else { Some(parameter) });
    let (Some(name), Some(body)) = (name.map(Node::text).filter(|name| !name.is_empty()), method.child(f.body)) else { return Vec::new() };
    let names = [k.identifier];
    let places = body.of_kinds(&names).filter(|place| place.text() == name && is_object_of_member(*place));
    let reads = places.map(read_path).filter(|read| !read.path.is_empty());
    reads.map(|read| read.path.join(".") + if read.deep { "*" } else { "" }).collect()
}

#[cfg(test)]
mod tests {
    use file_core::pieces::json;

    use super::*;
    use crate::testkit::{first, with_tree};

    fn lines(name: &str, line: u32, end_line: u32) -> NamedLines<'_> {
        NamedLines { name: name.into(), line, end_line }
    }

    fn watch(text: &str, functions: &[NamedLines<'static>]) -> String {
        with_tree(text, |index| store_watch(index, functions).map_or_else(String::new, |watch| json(&watch)))
    }

    /// The store that the first call of a text makes, named `ClubStore`.
    fn store(text: &str, functions: &[NamedLines<'static>]) -> String {
        with_tree(text, |index| {
            let mut stores = Stores { index, functions, writes: Vec::new(), known: LookupSet::new(), derived: Vec::new() };
            let given = arguments_of(first(index, kinds().call_expression)).nth(1).expect("a store has a body");
            if given.is(kinds().object) {
                stores.read_options(&"ClubStore".into(), given);
            } else {
                stores.read_setup(&"ClubStore".into(), given, None);
            }
            let Stores { writes, derived, .. } = stores;
            json(&StoreWatch { watchers: Vec::new(), writes, derived, state_writes: Vec::new(), getter_reads: Vec::new() })
        })
    }

    /// Each of 2,000 values reads the next one and a cell of its own, and is handed out.
    #[test]
    fn values_that_read_one_another_are_read_in_order() {
        let many = |one: &dyn Fn(usize) -> String| (0..2_000).map(one).collect::<String>();
        let values = many(&|n| format!("const s{n} = ref(1); const g{n} = computed(() => g{}.value + s{n}.value);\n", n + 1));
        let text = format!("defineStore('club', () => {{ {values} return {{ {} }}; }});", many(&|n| format!("g{n}, s{n}, ")));
        let found = store(&text, &[]);
        assert!(found.starts_with(r#"{"derived":[{"store":"ClubStore","member":"g0","reads":["s1999*","s1998*","#));
        let text = "defineStore('club', () => { const a = ref({}); const b = computed(() => a.value.goals);
            const c = computed(() => b.value.length + a.value.page); return { a, b, c }; });";
        let want = [
            r#"{"derived":[{"store":"ClubStore","member":"b","reads":["a.goals"]},"#,
            r#"{"store":"ClubStore","member":"c","reads":["a.goals*","a.page*"]}]}"#,
        ];
        assert_eq!(store(text, &[]), want.concat());
    }

    #[test]
    fn an_action_gives_the_state_of_its_store_a_value() {
        let text = r#"export const useClubStore = defineStore("club", {
  actions: {
    load(rows) {
      this.list = rows;
      this.filters.league = "";
      this.seats[rows]++;
      this.picked.push(rows);
      this.push(rows);
      other.list = rows;
      this.$patch({ page: rows, "open": false, filters, ...rows });
      this.$patch(state => {
        state.car.speed = 1;
        state.goals.sort();
      });
      state.lost = 1;
      run(() => { this.arrow = null; });
      run(function () { this.lost = 1; });
    },
    save: function () { this.saved = true; },
    drop: () => { this.dropped = 1; },
  },
  getters: { total() { this.lost = 1; } },
});
"#;
        let functions = [lines("ClubStore.load", 3, 18), lines("ClubStore.save", 19, 19), lines("ClubStore.drop", 20, 20)];
        let want = [
            r#"{"writes":[{"store":"ClubStore","path":"list","function":"ClubStore.load","line":4,"spelling":"list"},"#,
            r#"{"store":"ClubStore","path":"filters.league","function":"ClubStore.load","line":5,"spelling":"filters","falsy":true},"#,
            r#"{"store":"ClubStore","path":"seats.[]","function":"ClubStore.load","line":6,"spelling":"seats"},"#,
            r#"{"store":"ClubStore","path":"picked.[]","function":"ClubStore.load","line":7,"spelling":"picked"},"#,
            r#"{"store":"ClubStore","path":"page","function":"ClubStore.load","line":10,"spelling":"page"},"#,
            r#"{"store":"ClubStore","path":"open","function":"ClubStore.load","line":10,"spelling":"open"},"#,
            r#"{"store":"ClubStore","path":"filters","function":"ClubStore.load","line":10,"spelling":"filters"},"#,
            r#"{"store":"ClubStore","path":"","function":"ClubStore.load","line":10,"spelling":""},"#,
            r#"{"store":"ClubStore","path":"car.speed","function":"ClubStore.load","line":12,"spelling":"car"},"#,
            r#"{"store":"ClubStore","path":"goals.[]","function":"ClubStore.load","line":13,"spelling":"goals"},"#,
            r#"{"store":"ClubStore","path":"arrow","function":"ClubStore.load","line":16,"spelling":"arrow","falsy":true},"#,
            r#"{"store":"ClubStore","path":"saved","function":"ClubStore.save","line":19,"spelling":"saved"}]}"#,
        ];
        assert_eq!(store(text, &functions), want.concat());
    }

    /// The functions of one `$patch` in another.
    #[test]
    fn a_patch_in_a_patch_is_read() {
        let writes = |body: &str| {
            let text = ["defineStore('club', { actions: { load() { ", body, " } } })"].concat();
            let told = store(&text, &[lines("ClubStore.load", 1, 1)]);
            told.match_indices("\"path\":\"").map(|(at, path)| told[at + path.len()..].split('"').next().unwrap_or_default().to_string()).collect::<Vec<_>>()
        };
        let deep = ["this.$patch(s => { ".repeat(40), "s.page = 1;".to_string(), " });".repeat(40)].concat();
        assert_eq!(writes(&deep), ["page"]);
        assert_eq!(writes("this.$patch(s => { this.$patch(n => { n.page = 1; s.$patch(n => { n.goal = 1; }); }); s.car = 1; });"), ["page", "goal", "car"]);
    }

    #[test]
    fn a_store_answers_its_cells_under_names() {
        let text = r#"export const useClubStore = defineStore("club", () => {
  const rows = ref([]);
  const hidden = ref(1);
  const filters = reactive({ league: "" });
  const flat = shallowReactive({});
  const total = computed(() => rows.value.length + hidden.value);
  const size = computed(() => total.value);
  const league = computed(() => filters.league);
  function load(given) {
    rows.value = given;
    rows.value[0].name = "";
    hidden.value = 2;
    rows.push(1);
    filters.league = null;
    filters = given;
    flat.a = 1;
    flat.a.b = 1;
  }
  return { list: rows, filters, flat, total, size, league, load };
});
"#;
        let functions = [lines("ClubStore.load", 9, 18)];
        let want = [
            r#"{"writes":[{"store":"ClubStore","path":"list","function":"ClubStore.load","line":10,"spelling":"list"},"#,
            r#"{"store":"ClubStore","path":"list.[]","function":"ClubStore.load","line":11,"spelling":"list","falsy":true},"#,
            r#"{"store":"ClubStore","path":"filters.league","function":"ClubStore.load","line":14,"spelling":"filters","falsy":true},"#,
            r#"{"store":"ClubStore","path":"flat.a","function":"ClubStore.load","line":16,"spelling":"flat"}],"#,
            r#""derived":[{"store":"ClubStore","member":"total","reads":["list*"]},{"store":"ClubStore","member":"size","reads":["list*"]},"#,
            r#"{"store":"ClubStore","member":"league","reads":["filters.league"]}]}"#,
        ];
        assert_eq!(store(text, &functions), want.concat());
    }

    #[test]
    fn a_function_keeps_a_state_for_all_or_for_one() {
        let text = r#"const shared = ref(0);
export function useClubs() {
  const list = ref([]);
  const open = ref(false);
  const isOpen = computed(() => open.value);
  const load = () => {
    list.value = [];
    open.value = true;
    shared.value++;
  };
  return { list, isOpen, load };
}
export const useMatches = () => { const goals = ref(1); goals.value = 2; };
export const useShort = () => ref(1);
function matches() { shared.value = 1; }
"#;
        let functions = [lines("useClubs", 2, 12), lines("load", 6, 10), lines("useMatches", 13, 13), lines("matches", 15, 15)];
        let want = [
            r#"{"writes":[{"store":"useClubs","path":"list","function":"load","line":7,"spelling":"list","instance":true},"#,
            r#"{"store":"useClubs","path":"~open","function":"load","line":8,"spelling":"open","instance":true},"#,
            r#"{"store":"useClubs","path":"~shared","function":"load","line":9,"spelling":"shared"},"#,
            r#"{"store":"useMatches","path":"~goals","function":"useMatches","line":13,"spelling":"goals","instance":true}],"#,
            r#""derived":[{"store":"useClubs","member":"isOpen","reads":["~open"]}]}"#,
        ];
        assert_eq!(watch(text, &functions), want.concat());
    }

    #[test]
    fn a_mutation_gives_the_state_of_its_module_a_value() {
        let text = r#"import { set, del as remove } from "vue";
const clubMutations = {
  setList(state, rows) {
    state.list = rows;
    state.byId[rows] = 1;
    state[rows] = 1;
    state.goals.push(1);
    state = {};
  },
  assign: (state, given) => {
    Object.assign(state, given);
    Object.assign(state.filters, given);
    Vue.set(state.seats, 1, 2);
    set(state.cars, 1, 2);
    remove(state.lost, 1);
  },
  other(store) { store.lost = 1; },
};
export default { "mutations": { open(_state) { _state.open = false; } } };
"#;
        let functions = [lines("setList", 3, 9), lines("assign", 10, 16), lines("other", 17, 17), lines("open", 19, 19)];
        let want = [
            r#"{"stateWrites":[{"path":"open","function":"open","line":19,"spelling":"open","falsy":true},"#,
            r#"{"path":"list","function":"setList","line":4,"spelling":"list"},{"path":"byId.[]","function":"setList","line":5,"spelling":"byId"},"#,
            r#"{"path":"","function":"setList","line":6,"spelling":""},{"path":"goals.[]","function":"setList","line":7,"spelling":"goals"},"#,
            r#"{"path":"","function":"assign","line":11,"spelling":""},{"path":"filters.[]","function":"assign","line":12,"spelling":"filters"},"#,
            r#"{"path":"seats.[]","function":"assign","line":13,"spelling":"seats"},"#,
            r#"{"path":"cars.[]","function":"assign","line":14,"spelling":"cars"}]}"#,
        ];
        assert_eq!(watch(text, &functions), want.concat());
    }

    #[test]
    fn a_getter_reads_the_state_and_other_getters() {
        let text = r#"const clubGetters = {
  total: (state) => state.list.length,
  first(state) { return state.list; },
  mixed: (state, getters, rootState, rootGetters) => [getters.total, getters["club/total"], getters[state], rootState.user.name, rootGetters["user/id"], state.a, state.a],
  only: (state, getters) => getters.total,
  none: () => 1,
};
export default { getters: { all: (state) => state.rows, total: (state) => state.rows } };
"#;
        let want = [
            r#"{"getterReads":[{"name":"all","table":"getters","paths":["rows"]},{"name":"total","table":"getters","paths":["rows"]},"#,
            r#"{"name":"total","table":"clubGetters","paths":["list*"]},{"name":"first","table":"clubGetters","paths":["list"]},"#,
            r#"{"name":"mixed","table":"clubGetters","paths":["a*"],"getters":["total","club/total"],"rootPaths":["user.name*"],"#,
            r#""rootGetters":["user/id"]},{"name":"only","table":"clubGetters","paths":[],"getters":["total"]}]}"#,
        ];
        assert_eq!(watch(text, &[]), want.concat());
    }

    #[test]
    fn a_component_watches_a_store_and_gives_it_values() {
        let text = r#"import { watch } from "vue";
import { useClubStore } from "../stores/club";
export function useLeague() {
  const club = useClubStore();
  watch(() => club.filters.league, () => load(), { immediate: true });
  watch(() => club.page, load);
  function load() {
    club.page = 0;
    club.picked.push(1);
  }
}
"#;
        let functions = [lines("useLeague", 3, 11), lines("load", 7, 10), lines("<watch@5>", 5, 5)];
        let want = [
            r#"{"watchers":[{"reads":[{"factory":"useClubStore","path":"filters.league"}],"function":"<watch@5>","line":5,"immediate":true},"#,
            r#"{"reads":[{"factory":"useClubStore","path":"page"}],"function":"load","line":6}],"#,
            r#""writes":[{"store":"useClubStore","path":"page","function":"load","line":8,"spelling":"page","viaFactory":true,"falsy":true},"#,
            r#"{"store":"useClubStore","path":"picked.[]","function":"load","line":9,"spelling":"picked","viaFactory":true}]}"#,
        ];
        assert_eq!(watch(text, &functions), want.concat());
        assert_eq!(watch("const club = 1;", &[]), "");
    }
}
