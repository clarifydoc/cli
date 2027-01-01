//! The walk over a body.
//!
//! It goes into functions that are written in place, whose calls count for the body, and leaves out those that are declared and
//! classes: they are read for themselves. A name has a type only where all its bindings in the body agree on it.

use std::cell::OnceCell;

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::{LookupMap, LookupSet};

use super::elements::{is_function_option, is_plain, is_written_to, literal_element_type, own_bindings, written_names};
use super::{annotated_type, declared_local, member_chain_text, result_chains, Scanned, TypedLocal};
use crate::di::{initializer_type, names_receiver_type};
use crate::dispatch_maps::{record_entries, record_index_origin, record_member_chain, switch_record_entries};
use crate::element_types::{collection_element, hands_element, keeps_elements};
use crate::functions_classes::origins::{assigned_arms, conditional_locals};
use crate::index::{Index, Names, Skip};
use crate::loaded_members::{is_import_call, is_member_loader_body, loaded_default_source, loaded_member_call};
use crate::name_binding::declared_field;
use crate::records::{Call, Kind, Local, Param, Text};
use crate::shared::call_graph::call_chain_text;
use crate::syntax::{fields, kinds, Steps};
use crate::wrapped_functions::is_function_expression;

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: do_statement, while_statement;
        fields: ;
    }
}

/// The type of the elements of a list. A loop over a `Map` gives pairs of a key and one of them.
#[derive(Clone)]
struct Elements<'t> {
    element: Text<'t>,
    is_map: bool,
}

/// What a name gets one by one.
enum Given<'t> {
    Typed(Text<'t>),
    /// An element of what this chain gives, whose declared type the linker reads.
    Of(Text<'t>, bool),
}

/// What an expression goes through.
enum Collection<'t> {
    Known(Elements<'t>),
    Of(Text<'t>),
}

/// A function that gets the elements of a list as its first parameter, and with `both` as its second one too.
struct Callback<'t> {
    given: Given<'t>,
    both: bool,
}

/// A place where a name gets a value.
struct Event<'t> {
    at: usize,
    /// It stands in a block of its own, and so may not happen.
    nested: bool,
    of: Option<Text<'t>>,
    declared: bool,
}

type Bindings<'t> = Vec<Option<TypedLocal<'t>>>;

/// A node that is still to be read.
struct Step<'t> {
    node: Node<'t>,
    /// The names of the body can be meant here.
    in_scope: bool,
    /// It stands in no function in the body, so a `return` is the body's.
    is_own: bool,
}

pub struct Scan<'s, 't> {
    index: &'s Index<'t>,
    body: Node<'t>,
    param_names: &'s Names<'t>,
    skip: Skip<'s, 't>,
    out: Scanned<'t>,
    /// Every binding of each name, in the order in which the names come. One that states no type is nothing.
    names: Vec<(Text<'t>, Bindings<'t>)>,
    places: LookupMap<Text<'t>, usize>,
    /// The lists of the body. One that is nothing hides the list of the module that has its name.
    lists: LookupMap<Text<'t>, Option<Elements<'t>>>,
    callbacks: LookupMap<usize, Callback<'t>>,
    /// The names that are written after they are declared.
    reassigned: LookupSet<&'t str>,
    /// The assignments that are the arms of a declaration.
    arms: LookupSet<usize>,
    events: LookupMap<&'t str, Vec<Event<'t>>>,
    /// Where a name is made from another one, and whether that can happen more than once.
    aliases: LookupMap<&'t str, (usize, bool)>,
    /// The classes of the body that are none of the analysis: an instance of one has no type that is known.
    hidden: LookupSet<&'t str>,
    /// Names of the module that the body declares again.
    rebound: Vec<&'t str>,
    loaded: LookupSet<String>,
    written: OnceCell<LookupSet<&'t str>>,
}

impl<'s, 't> Scan<'s, 't> {
    pub fn new(index: &'s Index<'t>, body: Node<'t>, param_names: &'s Names<'t>, params: &[Param<'t>], skip: Skip<'s, 't>) -> Self {
        let mut scan = Scan {
            index,
            body,
            param_names,
            skip,
            out: Scanned { returned_from: Some(Vec::new()), ..Scanned::default() },
            names: Vec::new(),
            places: LookupMap::default(),
            lists: LookupMap::default(),
            callbacks: LookupMap::default(),
            reassigned: LookupSet::default(),
            arms: LookupSet::default(),
            events: LookupMap::default(),
            aliases: LookupMap::default(),
            hidden: LookupSet::default(),
            rebound: Vec::new(),
            loaded: LookupSet::default(),
            written: OnceCell::new(),
        };
        if !scan.is_module() {
            scan.hide_rebound();
        }
        for param in params {
            let list = collection_element(param.of.as_deref()).map(|of| Elements { element: of.element, is_map: of.map });
            scan.lists.insert(param.name.clone(), list);
        }
        scan
    }

    /// The names of the module are read as those of a body too. Then nothing lies outside of it. The root of a text with an error
    /// is no `program`.
    fn is_module(&self) -> bool {
        self.body.parent().is_none()
    }

    /// A name of the module that the body declares itself is another one there.
    fn hide_rebound(&mut self) {
        let typed = self.index.module_typed_in_order();
        if typed.is_empty() {
            return;
        }
        let own = own_bindings(self.body);
        for name in typed.iter().copied().filter(|name| own.contains(*name) && !self.param_names.contains(*name)) {
            self.rebound.push(name);
            self.lists.insert(name.into(), None);
        }
    }

    /// Walks the body and puts together what it says.
    pub fn read(mut self) -> Scanned<'t> {
        // An arrow without braces returns its body: `() => ({ ...crud })`.
        self.add_spreads(Some(self.body));
        let mut open = vec![Step { node: self.body, in_scope: true, is_own: true }];
        while let Some(step) = open.pop() {
            let from = open.len();
            self.enter(step, &mut open);
            open[from..].reverse();
        }
        self.finish()
    }

    /// Reads a node and adds those in it that are to be read. A function that is declared and a class are left out.
    ///
    // port: src/extractors/plugins/javascript/functions-classes.ts#SEPARATE_SCOPES@868bec9c9eb5
    fn enter(&mut self, step: Step<'t>, open: &mut Vec<Step<'t>>) {
        let k = kinds();
        let Step { node, in_scope, is_own } = step;
        let is_body = node.index() == self.body.index();
        if !is_body && self.skip.is_some_and(|skip| skip(node)) {
            return;
        }
        if !is_body && node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration, k.class]) {
            if node.is(k.class_declaration) && in_scope && !self.is_module() {
                let name = node.text_of(fields().name).unwrap_or_default();
                if self.index.local_classes().get(name) == Some(&false) {
                    self.hidden.insert(name);
                }
            }
            return;
        }
        if is_own && node.is(k.return_statement) {
            self.add_returned(node);
        }
        if node.is(k.pair) {
            self.add_option(node);
        }
        if node.is(k.call_expression) {
            if in_scope {
                self.note_callback(node);
            }
            if is_import_call(node) {
                self.add_default(node);
            }
        }
        if node.is_one_of(&[k.call_expression, k.new_expression]) {
            self.add_loaded_member(node);
        }
        let is_function = is_function_expression(node);
        let mut inner_scope = in_scope;
        if in_scope && !is_body {
            if is_function && node.parent().is_some_and(|around| around.is(k.variable_declarator)) {
                // A function that a name holds is read for itself, and its names are not those of the body.
                inner_scope = false;
            } else {
                self.bind(node, is_function);
            }
        }
        let inner_own = is_own && (is_body || !is_function);
        // A node without nodes in it is none of those that are read.
        let inner = node.children().filter(|child| child.child_at(0).is_some());
        open.extend(inner.map(|node| Step { node, in_scope: inner_scope, is_own: inner_own }));
    }

    fn add_returned(&mut self, statement: Node<'t>) {
        self.add_spreads(statement.named_child(0));
        if let Some(mut chains) = self.out.returned_from.take() {
            let value = statement.named_children().find(|value| !value.is(kinds().comment));
            self.out.returned_from = result_chains(self.index, value, &mut chains).then_some(chains);
        }
    }

    /// The names whose members an object takes over: `crud` of `{ ...crud, benchAll }`.
    ///
    // port: src/extractors/plugins/javascript/functions-classes.ts#spreadLocals@00c66a35216f
    fn add_spreads(&mut self, value: Option<Node<'t>>) {
        let k = kinds();
        let object = value.and_then(|value| value.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression]));
        let members = object.filter(|object| object.is(k.object)).into_iter().flat_map(Node::named_children);
        for spread in members.filter(|member| member.is(k.spread_element)).filter_map(|spread| spread.named_child(0)) {
            if spread.is(k.identifier) && !self.out.returned_spreads.iter().any(|known| known == spread.text()) {
                self.out.returned_spreads.push(spread.text().into());
            }
        }
    }

    /// `useMutation({ mutationFn: service.update })`: the library calls the function for the body.
    fn add_option(&mut self, pair: Node<'t>) {
        let (k, index) = (kinds(), self.index);
        if !pair.child_at(0).is_some_and(|key| is_function_option(key.text())) {
            return;
        }
        let Some(value) = pair.last_child().filter(|value| value.is_one_of(&[k.identifier, k.member_expression]) && !value.text().contains('(')) else {
            return;
        };
        let name = value.text().split(model::is_space).collect::<String>();
        let mut call = Call { name: name.into(), line: index.line(value), ..Call::default() };
        declared_field(index, &mut call, value, value.text());
        self.out.extra_calls.push(call);
    }

    /// `/^[./@~]/`: the path of a file, and no package.
    fn is_path(source: &str) -> bool {
        source.starts_with(['.', '/', '@', '~'])
    }

    fn add_default(&mut self, call: Node<'t>) {
        let Some(source) = loaded_default_source(self.index, call).filter(|source| Self::is_path(source)) else { return };
        if self.loaded.contains(&*source) || is_member_loader_body(self.index, call) {
            return;
        }
        self.loaded.insert(source.to_string());
        let line = self.index.line(call);
        self.out.extra_calls.push(Call {
            name: "default".into(),
            kind: Kind::CrossFile,
            target: Some(source),
            line,
            confidence: Some("EXTRACTED"),
            ..Call::default()
        });
    }

    fn add_loaded_member(&mut self, call: Node<'t>) {
        let Some(member) = loaded_member_call(self.index, call).filter(|member| Self::is_path(&member.source)) else { return };
        if self.loaded.insert(format!("{}\0{}", member.source, member.name)) {
            self.out.extra_calls.push(Call {
                name: member.name,
                kind: Kind::CrossFile,
                target: Some(member.source),
                line: self.index.line(call),
                column: Some(self.index.column(call)),
                confidence: Some("EXTRACTED"),
                ..Call::default()
            });
        }
    }

    fn add_bindings(&mut self, name: Text<'t>, bindings: Bindings<'t>) {
        match self.places.get(&name) {
            Some(place) => self.names[*place].1.extend(bindings),
            None => {
                self.places.insert(name.clone(), self.names.len());
                self.names.push((name, bindings));
            }
        }
    }

    fn add_local(&mut self, local: Local<'t>) {
        self.add_bindings(local.name.clone(), vec![Some(TypedLocal { local, annotated: false })]);
    }

    /// Binds the names of a pattern, of which nothing is stated, except those that something else has bound.
    fn bind_pattern(&mut self, pattern: Option<Node<'t>>, but: &[&str]) {
        let k = kinds();
        for name in pattern.into_iter().flat_map(Node::and_below) {
            if name.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]) && !but.contains(&name.text()) {
                self.add_bindings(name.text().into(), vec![None]);
            }
        }
    }

    fn bind_given(&mut self, name: Node<'t>, given: &Given<'t>) {
        let name: Text = name.text().into();
        match given {
            Given::Typed(of) => {
                let local = Local { name: name.clone(), of: of.clone(), ..Local::default() };
                self.add_bindings(name, vec![Some(TypedLocal { local, annotated: true })]);
            }
            Given::Of(from, awaited) => self.add_local(Local { name, from: Some(from.clone()), element: true, awaited: *awaited, ..Local::default() }),
        }
    }

    fn note(&mut self, name: &'t str, event: Event<'t>) {
        self.events.entry(name).or_default().push(event);
    }

    /// Whether the statement of a node stands in the body itself, and in no block of it.
    fn is_nested(&self, node: Node) -> bool {
        !node.around().nth(1).is_some_and(|around| around.index() == self.body.index())
    }

    fn bind(&mut self, node: Node<'t>, is_function: bool) {
        let (k, f) = (kinds(), fields());
        if is_function {
            self.bind_params(node);
        } else if node.is(k.method_definition) {
            self.bind_pattern(node.child(f.parameters), &[]);
        } else if node.is(k.variable_declarator) {
            let children: Vec<Node> = node.children().collect();
            match children.first() {
                Some(name) if name.is(k.identifier) => self.bind_declared(node, *name, &children),
                Some(pattern) if pattern.is(k.array_pattern) => self.bind_tuple(*pattern, &children),
                pattern => self.bind_object(pattern.copied(), &children),
            }
        } else if node.is(k.catch_clause) {
            self.bind_pattern(node.child(f.parameter), &[]);
        } else if node.is(k.for_in_statement) {
            self.bind_loop(node);
        } else if node.is_one_of(&[k.assignment_expression, k.augmented_assignment_expression]) {
            self.write(node);
        } else if node.is(k.update_expression) {
            if let Some(name) = node.child_of(f.argument, k.identifier).map(Node::text) {
                self.reassigned.insert(name);
                self.note(name, Event { at: node.start(), nested: true, of: None, declared: false });
            }
        }
    }

    /// The parameters of a function that is handed over hide the names of the body. They have a type where a list gives them its
    /// elements.
    fn bind_params(&mut self, function: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let params = function.child(f.parameters).or_else(|| function.child(f.parameter));
        let (Some(handed), Some(params)) = (self.callbacks.remove(&function.index()), params) else { return self.bind_pattern(params, &[]) };
        let names: Vec<Node> = match params.is(k.identifier) {
            true => vec![params],
            false => params.named_children().map(|param| param.child(f.pattern).unwrap_or(param)).collect(),
        };
        for (at, name) in names.into_iter().enumerate() {
            if name.is(k.identifier) && (at == 0 || (at == 1 && handed.both)) {
                self.bind_given(name, &handed.given);
            } else {
                self.bind_pattern(Some(name), &[]);
            }
        }
    }

    fn list(&self, name: &str) -> Option<Elements<'t>> {
        if let Some(own) = self.lists.get(name) {
            return own.clone();
        }
        let of_module = (!self.is_module()).then_some(name).and_then(|name| self.index.module_collections().get(name))?;
        Some(Elements { element: of_module.element.clone(), is_map: of_module.map })
    }

    /// The list that an expression reads: a name, or a chain on one that keeps its elements. Where the text states no type for it,
    /// the field or the call that it reads: `this.clubs`, `repo.all()`.
    fn collection_of(&self, node: Option<Node<'t>>) -> Option<Collection<'t>> {
        let (k, f) = (kinds(), fields());
        let mut node = node?;
        for _ in 0..6 {
            if node.is(k.identifier) {
                return self.list(node.text()).map(Collection::Known);
            }
            if node.is_one_of(&[k.parenthesized_expression, k.non_null_expression]) {
                node = node.named_child(0)?;
                continue;
            }
            if node.is(k.member_expression) {
                return member_chain_text(node).map(Collection::Of);
            }
            if !node.is(k.call_expression) {
                return None;
            }
            let member = node.child_of(f.function, k.member_expression);
            if !member.and_then(|member| member.text_of(f.property)).is_some_and(keeps_elements) {
                return call_chain_text(self.index, Some(node)).filter(|from| !from.is_empty()).map(Collection::Of);
            }
            node = member?.child(f.object)?;
        }
        None
    }

    /// Notes the function that a list gives its elements to: `clubs.forEach((club) => …)`.
    fn note_callback(&mut self, call: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(member) = call.child_of(f.function, k.member_expression) else { return };
        let Some(method) = member.text_of(f.property).filter(|method| hands_element(method)) else { return };
        let given = match self.collection_of(member.child(f.object)) {
            // The `forEach` of a `Map` gives the value first. It has none of the others.
            Some(Collection::Known(list)) if !list.is_map || method == "forEach" => Given::Typed(list.element),
            Some(Collection::Of(from)) => Given::Of(from, false),
            _ => return,
        };
        let first = call.child(f.arguments).and_then(|arguments| arguments.named_child(0));
        if let Some(function) = first.filter(|first| is_function_expression(*first)) {
            self.callbacks.insert(function.index(), Callback { given, both: matches!(method, "sort" | "toSorted") });
        }
    }

    /// What `for (… of right)` gives, and whether it is the value of a pair.
    fn loop_element(&self, right: Option<Node<'t>>) -> Option<(Given<'t>, bool)> {
        let (k, f) = (kinds(), fields());
        let mut node = right?.under(&[k.parenthesized_expression])?;
        let is_awaited = node.is(k.await_expression);
        if is_awaited {
            node = node.named_child(0)?;
        }
        if node.is(k.identifier) {
            return self.list(node.text()).map(|list| (Given::Typed(list.element), list.is_map));
        }
        if node.is(k.call_expression) {
            let member = node.child_of(f.function, k.member_expression);
            let object = member.and_then(|member| member.child_of(f.object, k.identifier));
            if let Some(list) = object.and_then(|object| self.list(object.text())).filter(|list| list.is_map) {
                return match member.and_then(|member| member.text_of(f.property)) {
                    Some("values") => Some((Given::Typed(list.element), false)),
                    Some("entries") => Some((Given::Typed(list.element), true)),
                    _ => None,
                };
            }
            return match self.collection_of(Some(node))? {
                Collection::Of(from) => Some((Given::Of(from, is_awaited), false)),
                Collection::Known(list) => (!list.is_map).then_some((Given::Typed(list.element), false)),
            };
        }
        let from = Some(node).filter(|node| node.is(k.member_expression) && !is_awaited).and_then(|node| member_chain_text(node))?;
        Some((Given::Of(from, false), false))
    }

    fn bind_loop(&mut self, statement: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let left = statement.child(f.left);
        let over = if statement.text_of(f.operator) == Some("of") { self.loop_element(statement.child(f.right)) } else { None };
        match (over, left) {
            (Some((given, false)), Some(name)) if name.is(k.identifier) => self.bind_given(name, &given),
            // `for (const [id, club] of clubsById)`: the second one is the element, and of the key nothing is known.
            (Some((given, true)), Some(pair)) if pair.is(k.array_pattern) => {
                for (at, part) in pair.named_children().enumerate() {
                    if at == 1 && part.is(k.identifier) {
                        self.bind_given(part, &given);
                    } else {
                        self.bind_pattern(Some(part), &[]);
                    }
                }
            }
            _ => self.bind_pattern(left, &[]),
        }
    }

    /// Binds a name that is declared: `const club: Club = …`.
    ///
    // port: src/extractors/plugins/javascript/functions-classes.ts#LOOP_STATEMENTS@4aef36a7cfa2
    fn bind_declared(&mut self, declarator: Node<'t>, name: Node<'t>, children: &[Node<'t>]) {
        let (k, index, name) = (kinds(), self.index, name.text());
        self.note_list(declarator, name, children);
        // A name that a `switch` in a function gives a value reads the table that its cases state.
        let picked = switch_record_entries(index, declarator);
        let (record, locals) = match picked {
            Some((record, origin)) => {
                let mut local = TypedLocal::from(name, format!("{name}[]"));
                local.local.index_origin = Some(origin);
                (Some(record), vec![Some(local)])
            }
            None => (record_entries(index, declarator), self.locals_of(declarator, name, children)),
        };
        let alone = Some(&locals).filter(|locals| locals.len() == 1).and_then(|locals| locals[0].as_ref()).map(|only| &only.local);
        let of = alone.filter(|local| !local.of.is_empty() && local.qualifier.is_none() && local.alias_of.is_none()).map(|local| local.of.clone());
        let is_alias = alone.is_some_and(|local| local.alias_of.is_some());
        self.add_bindings(name.into(), locals);
        self.note(name, Event { at: declarator.start(), nested: self.is_nested(declarator), of, declared: true });
        if is_alias && !self.aliases.contains_key(name) {
            // In a loop, and in a function that may run later, nobody knows what comes first.
            let repeats = [k.for_statement, k.for_in_statement, more::kinds().while_statement, more::kinds().do_statement];
            let mut around = declarator.around().take_while(|node| node.index() != self.body.index());
            let may_repeat = around.any(|node| node.is_one_of(&repeats) || is_function_expression(node));
            self.aliases.insert(name, (declarator.start(), may_repeat));
        }
        // `const stores = { [Kind.Club]: useClubStore(), … }`: each call is a binding of `stores[]`.
        for (call, key) in record.map(|record| record.entries).unwrap_or_default() {
            let Some(from) = call_chain_text(index, Some(call)).filter(|from| !from.is_empty()) else { continue };
            let key = key.filter(|key| !key.is_empty());
            self.add_local(Local { name: format!("{name}[]").into(), from: Some(from), key, ..Local::default() });
        }
    }

    /// What a declaration states for its name: one local for each arm of a condition, or one.
    fn locals_of(&mut self, declarator: Node<'t>, name: &'t str, children: &[Node<'t>]) -> Bindings<'t> {
        if let Some(armed) = assigned_arms(self.index, declarator, children, self.body) {
            for assignment in armed.assignments {
                self.arms.insert(assignment.index());
            }
            return armed.locals;
        }
        let choice = self.index.position(declarator.start());
        let arms = conditional_locals(self.index, declarator, children, name, choice);
        arms.unwrap_or_else(|| vec![declared_local(self.index, declarator, children, name)])
    }

    /// Notes what a name has as a list: by its annotation, or by the elements that a constant writes out.
    fn note_list(&mut self, declarator: Node<'t>, name: &'t str, children: &[Node<'t>]) {
        let annotation = children.iter().find(|child| child.is(kinds().type_annotation));
        let list = match annotation {
            Some(annotation) => collection_element(Some(annotated_type(*annotation))).map(|of| Elements { element: of.element, is_map: of.map }),
            None => {
                let is_constant = declarator.parent().and_then(|declaration| declaration.child_at(0)).is_some_and(|word| word.is_word("const"));
                let element = value_of(children).filter(|_| is_constant).and_then(literal_element_type).filter(|_| !self.is_written(name));
                element.map(|element| Elements { element: element.into(), is_map: false })
            }
        };
        if list.is_some() {
            self.lists.insert(name.into(), list);
        } else if !self.is_module() && self.index.module_collections().contains_key(name) {
            self.lists.insert(name.into(), None);
        }
    }

    fn is_written(&self, name: &str) -> bool {
        let text = self.body.text();
        is_written_to(text, name, self.written.get_or_init(|| written_names(text)))
    }

    /// `const [club, player] = await load()`: each name holds what the call gives at its place.
    fn bind_tuple(&mut self, pattern: Node<'t>, children: &[Node<'t>]) {
        let k = kinds();
        let (value, awaited) = awaited_value(children);
        let from = value.filter(|value| value.is(k.call_expression)).and_then(|call| call_chain_text(self.index, Some(call))).filter(|from| !from.is_empty());
        let mut at = 0;
        for part in pattern.children() {
            if part.is_word(",") {
                at += 1;
            } else if part.is_word("[") || part.is_word("]") || part.is(k.comment) {
                continue;
            } else if let Some(from) = from.clone().filter(|_| part.is(k.identifier)) {
                self.add_local(Local { name: part.text().into(), from: Some(from), from_index: Some(at), awaited, ..Local::default() });
            } else {
                self.bind_pattern(Some(part), &[]);
            }
        }
    }

    /// Binds the names of `const { … } = value`, those of which something is stated first.
    fn bind_object(&mut self, pattern: Option<Node<'t>>, children: &[Node<'t>]) {
        let mut bound: Vec<&str> = Vec::new();
        if let Some(object) = pattern.filter(|pattern| pattern.is(kinds().object_pattern)) {
            let members: Vec<(&str, &str)> = object.named_children().filter_map(pattern_member).collect();
            self.bind_record_members(&members, children, &mut bound);
            self.bind_result_members(&members, children, &mut bound);
            self.bind_members(&members, children, &mut bound);
        }
        self.bind_pattern(pattern, &bound);
    }

    /// `const { store, actions } = stores[props.kind]`: members of a table of what calls give, whichever entry the key picks.
    fn bind_record_members(&mut self, members: &[(&'t str, &'t str)], children: &[Node<'t>], bound: &mut Vec<&'t str>) {
        let k = kinds();
        let Some(value) = value_of(children).filter(|value| value.is_one_of(&[k.subscript_expression, k.member_expression])) else { return };
        let Some(chain) = record_member_chain(self.index, value).filter(|chain| !chain.is_empty()) else { return };
        let origin = record_index_origin(self.index, value);
        for (local, member) in members.iter().filter(|(_, member)| is_plain(member)) {
            let from = Some(format!("{chain}.{member}").into());
            self.add_local(Local { name: (*local).into(), from, index_origin: origin.clone(), ..Local::default() });
            bound.push(local);
        }
    }

    /// `const { itemActions } = useClubData()`: a member of what a function gives, where the body hands it on.
    fn bind_result_members(&mut self, members: &[(&'t str, &'t str)], children: &[Node<'t>], bound: &mut Vec<&'t str>) {
        let k = kinds();
        let call = awaited_value(children).0.filter(|value| value.is(k.call_expression) && value.child_of(fields().function, k.identifier).is_some());
        let Some(chain) = call_chain_text(self.index, call).filter(|chain| call.is_some() && !chain.is_empty()) else { return };
        for (local, member) in members.iter().filter(|(_, member)| is_plain(member)) {
            // As an argument, or as a value of an object: `use(name)`, `use({ name })`, `use({ key: name })`. A bare `{name}` is none.
            let handed_on = dynamic(&format!(r#"(?:[(,]|\(\s*\{{|[\w$'"\]]\s*:)\s*{}\s*[,)}}]"#, escape(local)), "").expect("a name is a pattern");
            if handed_on.test(self.body.text()) {
                let from = Some(format!("{chain}.{member}").into());
                self.add_local(Local { name: (*local).into(), from, destructured: true, ..Local::default() });
                bound.push(local);
            }
        }
    }

    /// `const { coach } = club.staff()`, `const { coach } = club`: a member of a value or of what a method gives, where the body
    /// calls on it.
    fn bind_members(&mut self, members: &[(&'t str, &'t str)], children: &[Node<'t>], bound: &mut Vec<&'t str>) {
        let k = kinds();
        let (value, awaited) = awaited_value(children);
        let Some(value) = value else { return };
        let source = if value.is(k.call_expression) {
            value.child_of(fields().function, k.member_expression).and_then(|_| call_chain_text(self.index, Some(value)))
        } else {
            let is_chain = !awaited && value.is_one_of(&[k.identifier, k.member_expression]);
            Some(value.text()).filter(|text| is_chain && js_regex!(r"^(?:this\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(*text)).map(Text::from)
        };
        let Some(source) = source.filter(|source| !source.is_empty()) else { return };
        for (local, member) in members.iter().filter(|(_, member)| model::destructuring::is_identifier(member)) {
            let called_on = dynamic(&format!(r"(?<![\w$.]){}\s*\??\.", escape(local)), "").expect("a name is a pattern");
            if called_on.test(self.body.text()) {
                let from = Some(format!("{source}.{member}").into());
                self.add_local(Local { name: (*local).into(), from, member: true, awaited, ..Local::default() });
                bound.push(local);
            }
        }
    }

    /// Notes what an assignment writes.
    fn write(&mut self, node: Node<'t>) {
        let (k, at) = (kinds(), node.start());
        let Some(left) = node.child_at(0) else { return };
        if left.is_one_of(&[k.array_pattern, k.object_pattern]) {
            // `[p] = pair`: nothing says of what type the value is.
            for name in left.and_below().filter(|name| name.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern])) {
                self.reassigned.insert(name.text());
                self.note(name.text(), Event { at, nested: true, of: None, declared: false });
            }
        }
        if !left.is(k.identifier) {
            return;
        }
        if !self.arms.contains(&node.index()) {
            self.reassigned.insert(left.text());
        }
        let right = node.child(fields().right).filter(|_| node.is(k.assignment_expression));
        let made = right.and_then(|right| initializer_type(self.index, right));
        let of =
            made.filter(|made| made.qualifier.as_deref().is_none_or(str::is_empty) && !made.of.is_empty() && names_receiver_type(&made.of)).map(|made| made.of);
        self.note(left.text(), Event { at, nested: self.is_nested(node), of, declared: false });
    }

    /// The names on whose type all bindings agree.
    fn finish(mut self) -> Scanned<'t> {
        let mut found = std::mem::take(&mut self.out.local_types);
        let names = std::mem::take(&mut self.names);
        let counts: Vec<usize> = names.iter().map(|(_, bindings)| bindings.len()).collect();
        for (name, bindings) in names {
            if self.param_names.contains(&name) {
                continue;
            }
            // One of which nothing is stated leaves the name out.
            let Some(bindings) = bindings.into_iter().collect::<Option<Vec<_>>>() else { continue };
            let is_annotated = bindings.iter().all(|binding| binding.annotated);
            let Some(first) = bindings.first().map(|binding| &binding.local).filter(|_| is_annotated || !self.reassigned.contains(&*name)) else { continue };
            if let Some(alias) = first.alias_of.as_deref().filter(|_| bindings.len() == 1) {
                match self.type_at_alias(&name, alias, &counts) {
                    AtAlias::Unknown => continue,
                    AtAlias::Typed(of) => {
                        found.push(Local { name, of, ..Local::default() });
                        continue;
                    }
                    AtAlias::Named => {}
                }
            }
            let is_made = |binding: &TypedLocal| binding.local.from.is_some();
            if bindings.iter().any(is_made) {
                if bindings.iter().all(is_made) {
                    add_each(bindings, &mut found);
                }
                continue;
            }
            let agrees = |local: &Local| local.of == first.of && local.qualifier == first.qualifier && local.alias_of == first.alias_of;
            if bindings.iter().all(|binding| agrees(&binding.local)) && !self.hidden.contains(&*first.of) {
                found.push(first.clone());
            }
        }
        // A name of the module that the body declares again without a type has none here.
        for name in self.rebound {
            if !found.iter().any(|local| local.name == name) {
                found.push(Local { name: name.into(), ..Local::default() });
            }
        }
        Scanned { local_types: found, ..self.out }
    }

    /// What `q = p` gives where `p` gets a value more than once: `p` as it is at that place.
    fn type_at_alias(&self, name: &str, alias: &str, counts: &[usize]) -> AtAlias<'t> {
        let (Some((at, may_repeat)), Some(events)) = (self.aliases.get(name), self.events.get(alias)) else { return AtAlias::Named };
        let is_param = self.param_names.contains(alias);
        if events.len() < 2 && !is_param {
            return AtAlias::Named;
        }
        let bindings = self.places.get(alias).map_or(0, |place| counts[*place]);
        // A variable of a loop and an error that is caught are no events, and so not all is known of the name.
        if *may_repeat || bindings != events.iter().filter(|event| event.declared).count() {
            return AtAlias::Unknown;
        }
        let mut before = events.iter().filter(|event| event.at < *at).peekable();
        if before.peek().is_none() {
            return if is_param { AtAlias::Named } else { AtAlias::Unknown };
        }
        let mut last = None;
        for event in before {
            if event.nested {
                return AtAlias::Unknown;
            }
            last = event.of.as_ref();
        }
        last.filter(|of| !of.is_empty() && !self.hidden.contains(&***of)).map_or(AtAlias::Unknown, |of| AtAlias::Typed(of.clone()))
    }
}

/// What is known of a name that is made from another one.
enum AtAlias<'t> {
    Typed(Text<'t>),
    /// Only the name of the other one.
    Named,
    Unknown,
}

/// Adds the bindings that are made by a call, each distinct one once: the linker asks whether they agree.
fn add_each<'t>(bindings: Vec<TypedLocal<'t>>, found: &mut Vec<Local<'t>>) {
    let from = found.len();
    for local in bindings.into_iter().map(|binding| binding.local) {
        let is_known = |known: &Local| {
            let key = |local: &Local<'t>| local.key.clone().unwrap_or_default();
            known.from == local.from
                && known.awaited == local.awaited
                && known.element == local.element
                && *key(&local) == *known.key.as_deref().unwrap_or_default()
        };
        if !found[from..].iter().any(is_known) {
            found.push(local);
        }
    }
}

/// The name that a member of a pattern binds, and the member that it reads.
fn pattern_member(part: Node<'_>) -> Option<(&str, &str)> {
    let (k, f) = (kinds(), fields());
    if part.is(k.shorthand_property_identifier_pattern) {
        return Some((part.text(), part.text()));
    }
    // `{ season: }` binds nothing yet.
    let local = Some(part).filter(|part| part.is(k.pair_pattern))?.child_of(f.value, k.identifier).map(Node::text).filter(|local| !local.is_empty())?;
    Some((local, part.text_of(f.key)?))
}

/// The value of a declarator.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#declaratorValue@c5fc057b06f1
fn value_of<'t>(children: &[Node<'t>]) -> Option<Node<'t>> {
    let equals = children.iter().position(|child| child.is_word("="))?;
    children.get(equals + 1).copied()
}

/// The value without its `await`, and whether it has one.
fn awaited_value<'t>(children: &[Node<'t>]) -> (Option<Node<'t>>, bool) {
    match value_of(children) {
        Some(value) if value.is(kinds().await_expression) => (value.named_child(0), true),
        value => (value, false),
    }
}
