//! What AngularJS is told of a file's functions, by which the name of a handler in a template reaches the function it runs.
//!
//! A function that a module registers gives its name to its members: `this.load = function …` in a service, `$scope.save = …`
//! in a controller and `book: function …` of the object a factory returns are `ClubService.load`, `ClubCtrl.save` and
//! `MatchApi.book`. Its parameters are injected by name.

use std::rc::Rc;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, without_space};

use crate::index::Index;
use crate::node_utils::{is_name, key_of, pairs_of};
use crate::per_node::PerNode;
use crate::records::{ScopeRegistration, Text};
use crate::shared::node_helpers::{enclosing_function_node, literal_string};
use crate::syntax::{fields, kinds, Steps};

/// The methods of a module that register a function the injector calls.
///
// port: src/extractors/plugins/javascript/angularjs.ts#REGISTERS@bac71ecd68d9
const REGISTERS: [&str; 10] = ["controller", "service", "factory", "provider", "directive", "component", "filter", "run", "config", "decorator"];

/// Those that count for a module another script declares, where the function takes a service of the framework.
///
// port: src/extractors/plugins/javascript/angularjs.ts#GLOBAL_MODULE_KINDS@f71c8dd75538
const GLOBAL_MODULE_KINDS: [&str; 4] = ["controller", "service", "factory", "directive"];

struct Registration<'t> {
    /// Nothing for `run` and `config`.
    name: Option<Text<'t>>,
    kind: &'t str,
    /// The name that is handed in.
    ident: Option<&'t str>,
    /// The names before the function, where it is written in an array.
    annotation: Option<Vec<Text<'t>>>,
    line: u32,
}

/// What a file registers.
pub struct AngularFacts<'t> {
    registrations: Vec<Registration<'t>>,
    /// The registration of a function, by the place of its node: the one written in place, or the declaration that a name means.
    by_function: LookupMap<usize, usize>,
    /// The first array of each `Fn.$inject = […]`.
    inject_arrays: LookupMap<Text<'t>, Vec<Text<'t>>>,
    /// The names for `this` or for a fresh object in the body of a registered function.
    owners: PerNode<LookupSet<&'t str>>,
}

#[derive(Clone)]
pub struct AngularMember<'t> {
    pub owner: Text<'t>,
    pub member: Text<'t>,
    pub host: Node<'t>,
}

// port: src/extractors/plugins/javascript/angularjs.ts#FUNCTIONS@fecf5dc3a720
fn may_be_injected(node: Node) -> bool {
    node.is_one_of(&[kinds().function_expression, kinds().arrow_function, kinds().function_declaration])
}

/// The names of a module: `var app = angular.module("league", [])`.
///
// port: src/extractors/plugins/javascript/angularjs.ts#moduleVariables@41c3d54d3bb0
fn module_variables<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let bound = |node: Node<'t>| {
        let (name, value) = if node.is(k.variable_declarator) { (f.name, f.value) } else { (f.left, f.right) };
        let name = node.child_of(name, k.identifier)?;
        let callee = node.child_of(value, k.call_expression)?.child_of(f.function, k.member_expression)?;
        (without_space(callee.text()) == "angular.module").then(|| name.text())
    };
    index.of_kinds(&[k.variable_declarator, k.assignment_expression]).into_iter().filter_map(bound).collect()
}

/// Whether a chain of calls begins at `angular.module(…)`, or at a name for one.
///
// port: src/extractors/plugins/javascript/angularjs.ts#rootedAtAngularModule@b2b5054162ef
fn is_rooted_at_module(receiver: Node, variables: &LookupSet<&str>) -> bool {
    /// The longest chain that is followed.
    const STEPS: usize = 40;
    let (k, f) = (kinds(), fields());
    let mut node = Some(receiver);
    let mut is_inside = false;
    for _ in 0..STEPS {
        let Some(at) = node else { return false };
        if at.is(k.member_expression) {
            let object = at.child(f.object);
            if at.text_of(f.property) == Some("module") && object.map(Node::text) == Some("angular") {
                return true;
            }
            node = object;
        } else if at.is(k.call_expression) {
            node = at.child(f.function);
        } else {
            return at.is(k.identifier) && (variables.contains(at.text()) || (is_inside && at.text() == "angular"));
        }
        is_inside = true;
    }
    false
}

// port: src/extractors/plugins/javascript/angularjs.ts#nonComments@5e0db2078848
fn without_comments(node: Option<Node<'_>>) -> Vec<Node<'_>> {
    node.into_iter().flat_map(Node::named_children).filter(|child| !child.is(kinds().comment)).collect()
}

// port: src/extractors/plugins/javascript/angularjs.ts#paramsOf@2411c4024d31
fn params_of(function: Node<'_>) -> Option<Node<'_>> {
    function.child(fields().parameters).or_else(|| function.child(fields().parameter))
}

/// The first function of each name.
///
// port: src/extractors/plugins/javascript/angularjs.ts#declaredFunctions@bf9d1e77e01f
fn declared_functions<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let mut functions = LookupMap::new();
    for function in index.of(kinds().function_declaration) {
        if let Some(name) = function.text_of(fields().name).filter(|name| !name.is_empty()) {
            functions.entry(name).or_insert(function);
        }
    }
    functions
}

/// `ClubCtrl.$inject = ["$scope", "ClubService"]`, the first array of each name.
///
// port: src/extractors/plugins/javascript/angularjs.ts#injectArraysOf@7113ac52185a
fn inject_arrays_of<'t>(index: &Index<'t>) -> LookupMap<Text<'t>, Vec<Text<'t>>> {
    let (k, f) = (kinds(), fields());
    let mut arrays = LookupMap::new();
    for assignment in index.of(k.assignment_expression) {
        let Some(left) = assignment.child_of(f.left, k.member_expression) else { continue };
        let left = without_space(left.text());
        let Some(name) = left.strip_suffix(".$inject") else { continue };
        if let Some(array) = assignment.child_of(f.right, k.array) {
            arrays.entry(Text::Owned(name.to_owned())).or_insert_with(|| strings_of(index, &without_comments(Some(array))));
        }
    }
    arrays
}

/// What the strings hold, and an empty text for all else.
fn strings_of<'t>(index: &Index<'t>, nodes: &[Node<'t>]) -> Vec<Text<'t>> {
    nodes.iter().map(|node| literal_string(index, Some(*node), false, false).unwrap_or_default()).collect()
}

// port: src/extractors/plugins/javascript/angularjs.ts#factsOf@ed6ac977fc33
// port: src/extractors/plugins/javascript/angularjs.ts#REGISTRATION_GATE@a77ce8e3df76
// port: src/extractors/plugins/javascript/angularjs.ts#UNNAMED@3723459436f6
pub fn facts_of<'t>(index: &Index<'t>) -> AngularFacts<'t> {
    let (k, f) = (kinds(), fields());
    let mut facts = AngularFacts {
        registrations: Vec::new(),
        by_function: LookupMap::new(),
        inject_arrays: if index.text.contains("$inject") { inject_arrays_of(index) } else { LookupMap::new() },
        owners: PerNode::default(),
    };
    if !js_regex!(r"\.(?:module|controller|service|factory|directive)\s*\(").test(index.text) {
        return facts;
    }
    let variables = module_variables(index);
    let mut declared = None;
    for call in index.of(k.call_expression) {
        let Some(callee) = call.child_of(f.function, k.member_expression) else { continue };
        let (Some(kind), Some(receiver)) = (callee.text_of(f.property), callee.child(f.object)) else { continue };
        if !REGISTERS.contains(&kind) {
            continue;
        }
        let is_rooted = is_rooted_at_module(receiver, &variables);
        if !is_rooted && !(receiver.is(k.identifier) && GLOBAL_MODULE_KINDS.contains(&kind)) {
            continue;
        }
        let arguments = without_comments(call.child(f.arguments));
        let has_name = !matches!(kind, "run" | "config");
        let name = arguments.first().filter(|_| has_name).and_then(|name| literal_string(index, Some(*name), false, false));
        if has_name && name.as_ref().is_none_or(|name| name.is_empty()) {
            continue;
        }
        let Some(value) = arguments.get(usize::from(has_name)).copied() else { continue };
        let (mut target, mut annotation) = (Some(value), None);
        if value.is(k.array) {
            let items = without_comments(Some(value));
            annotation = Some(strings_of(index, &items[..items.len().saturating_sub(1)]));
            target = items.last().copied();
        }
        let ident = target.filter(|target| target.is(k.identifier)).map(Node::text);
        let function = match ident {
            Some(ident) => declared.get_or_insert_with(|| declared_functions(index)).get(ident).copied(),
            None => target.filter(|target| may_be_injected(*target)),
        };
        if !is_rooted {
            let of_framework = |names: &str| js_regex!(r"(?:^|[^\w$])\$[A-Za-z]").test(names);
            let written = function.and_then(params_of).map(Node::text);
            if !annotation.iter().flatten().map(|name| &**name).chain(written).any(of_framework) {
                continue;
            }
        }
        if let Some(function) = function {
            facts.by_function.insert(function.index(), facts.registrations.len());
        }
        facts.registrations.push(Registration { name, kind, ident, annotation, line: index.line(call) });
    }
    facts
}

/// The names by which the parameters of a function are injected, in order, where the injector calls it.
///
// port: src/extractors/plugins/javascript/angularjs.ts#injectedNames@fed55913b4a4
fn injected_names<'t>(index: &Index<'t>, function: Node<'t>) -> Option<Vec<Text<'t>>> {
    if !may_be_injected(function) {
        return None;
    }
    let facts = index.angular();
    let registration = facts.by_function.get(&function.index()).map(|at| &facts.registrations[*at]);
    let own = || {
        let Some(params) = params_of(function) else { return Vec::new() };
        if params.is(kinds().identifier) {
            return vec![params.text().into()];
        }
        params.named_children().filter(|param| param.is(kinds().identifier)).map(|param| param.text().into()).collect()
    };
    if function.is(kinds().function_declaration) {
        let name = function.text_of(fields().name).filter(|name| !name.is_empty())?;
        return facts.inject_arrays.get(name).cloned().or_else(|| registration.map(|_| own()));
    }
    Some(registration?.annotation.clone().unwrap_or_else(own))
}

/// The types of injected parameters: the name by which each is injected, unless it is one of the framework (`$http`).
///
// port: src/extractors/plugins/javascript/angularjs.ts#injectedTypes@fb1d627eabf8
pub fn injected_types<'t>(index: &Index<'t>, function: Node<'t>, param_names: &[Text<'t>]) -> Option<LookupMap<Text<'t>, Text<'t>>> {
    let names = injected_names(index, function)?;
    let is_type = |name: &str| js_regex!(r"^[A-Za-z_][\w]*$").test(name);
    let mut types = LookupMap::new();
    param_names.iter().cloned().zip(names).filter(|(_, name)| is_type(name)).for_each(|(param, name)| _ = types.insert(param, name));
    (!types.is_empty()).then_some(types)
}

/// The names for `this` or for a fresh object in the body of a function: `var vm = this`, `var service = {}`.
///
// port: src/extractors/plugins/javascript/angularjs.ts#ownersIn@87a62dd5d61a
fn owners_in<'t>(index: &Index<'t>, function: Node<'t>) -> Rc<LookupSet<&'t str>> {
    let (k, f) = (kinds(), fields());
    index.angular().owners.of(function, || {
        let declarators = function.child(f.body).into_iter().flat_map(|body| index.below(body, k.variable_declarator));
        let owner = |declarator: Node<'t>| {
            let name = declarator.child_of(f.name, k.identifier)?;
            let value = declarator.child(f.value)?;
            let is_fresh = value.is(k.this) || (value.is(k.object) && value.named_child(0).is_none());
            is_fresh.then(|| name.text())
        };
        ["this", "$scope"].into_iter().chain(declarators.filter_map(owner)).collect()
    })
}

/// The name of a function that is a member of a registered one.
///
// port: src/extractors/plugins/javascript/angularjs.ts#angularMemberName@2b364cd92e59
pub fn angular_member_name<'t>(index: &Index<'t>, function: Node<'t>) -> Option<Text<'t>> {
    let AngularMember { owner, member, .. } = angular_member(index, function)?;
    Some(Text::Owned([&owner, ".", &member].concat()))
}

/// The registered function that a member belongs to, with both names.
///
// port: src/extractors/plugins/javascript/angularjs.ts#angularMember@f0d3861814f8
// port: src/extractors/plugins/javascript/angularjs.ts#memberOf@2b9c0488c57f
// port: src/extractors/plugins/javascript/angularjs.ts#IDENT@9d09352e1169
pub fn angular_member<'t>(index: &Index<'t>, function: Node<'t>) -> Option<AngularMember<'t>> {
    let (k, f) = (kinds(), fields());
    let parent = function.parent()?;
    let facts = index.angular();
    if facts.registrations.is_empty() {
        return None;
    }
    let registered = |host: Node| {
        let name = facts.registrations[*facts.by_function.get(&host.index())?].name.clone();
        name.filter(|name| is_name(name))
    };
    if parent.is(k.assignment_expression) && parent.child(f.right) == Some(function) {
        let left = parent.child_of(f.left, k.member_expression)?;
        let host = enclosing_function_node(index, parent)?;
        let (owner, member) = (registered(host)?, left.text_of(f.property).filter(|member| is_name(member))?);
        return owners_in(index, host).contains(left.text_of(f.object)?).then(|| AngularMember { owner, member: member.into(), host });
    }
    if parent.is(k.pair) {
        let object = parent.parent().filter(|object| object.is(k.object))?;
        let returned = object.parent().filter(|returned| returned.is(k.return_statement))?;
        let host = enclosing_function_node(index, returned)?;
        return Some(AngularMember { owner: registered(host)?, member: key_of(index, parent).filter(|key| is_name(key))?, host });
    }
    None
}

/// What a template looks up by name: `Alpine.data("clubForm", clubForm)`, a controller that is handed a function by name, and
/// an object that binds a `templateUrl` to a controller.
///
// port: src/extractors/plugins/javascript/angularjs.ts#extractScopeRegistrations@a85321081ab9
pub fn extract_scope_registrations<'t>(index: &Index<'t>) -> Vec<ScopeRegistration<'t>> {
    let (k, f) = (kinds(), fields());
    let mut rows = Vec::new();
    if index.text.contains("Alpine.data(") {
        for call in index.of(k.call_expression) {
            if call.child_of(f.function, k.member_expression).is_none_or(|callee| callee.text() != "Alpine.data") {
                continue;
            }
            let arguments = without_comments(call.child(f.arguments));
            if let Some(name) = literal_string(index, arguments.first().copied(), false, false).filter(|name| !name.is_empty()) {
                let value = arguments.get(1).filter(|value| value.is(k.identifier)).map(|value| value.text().into());
                rows.push(ScopeRegistration { kind: "component", name, value, line: index.line(call) });
            }
        }
    }
    if !index.text.contains("controller") {
        return rows;
    }
    for Registration { name, kind, ident, line, .. } in &index.angular().registrations {
        if let (Some(name), Some(ident)) = (name.as_ref().filter(|_| *kind == "controller"), *ident) {
            rows.push(ScopeRegistration { kind: "component", name: name.clone(), value: Some(ident.into()), line: *line });
        }
    }
    if index.text.contains("templateUrl") {
        for object in index.of(k.object) {
            let pairs = pairs_of(index, object);
            let stated = |key: &str| {
                let value = pairs.iter().find(|(name, _)| name == key)?.1;
                literal_string(index, Some(value), false, false).filter(|text| !text.is_empty())
            };
            let (Some(template), Some(controller)) = (stated("templateUrl"), stated("controller")) else { continue };
            // `ClubCtrl as club`.
            let end = js_regex!(r"\s+as\s+").exec(&*controller, 0).map_or(controller.len(), |alias| alias.start());
            let name = trim(&controller[..end]);
            if !name.is_empty() {
                rows.push(ScopeRegistration { kind: "template", name: template, value: Some(Text::Owned(name.to_owned())), line: index.line(object) });
            }
        }
    }
    rows
}
