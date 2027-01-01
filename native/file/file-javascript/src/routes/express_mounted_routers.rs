//! Routers that are handed over by a function, and what they are mounted with.
//!
//! ```text
//! // log.js      const router = express.Router(); exports.init = () => router;
//! // mount.js    function attachRouter(parent, path, child) { parent.use(path, child); }
//! // api.js      attachRouter(router, "/log", clubRouter.init());
//! ```
//!
//! No route is read here. A file tells of its functions that mount a router they are given, of those that hand one back, and of
//! the calls that give a router of another file to a function or to `use`. The project puts them together, and only where a router
//! has routes something comes of it.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{is_space, Writer};

use super::express::method_of;
use super::objects::key_of_text;
use super::path_helpers::is_no_helper;
use super::verb_shapes::is_function_value;
use crate::block_scope::NameSet;
use crate::imports_exports::source_of_require;
use crate::index::Index;
use crate::mentions::places;
use crate::records::{Json, RouteFact, Text};
use crate::shared::node_helpers::{enclosing_function_node, literal_string, param_names, unwrap_expression};
use crate::syntax::{fields, kinds, Steps};

/// More of them say nothing about routers.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#SITE_CAP@9fdc6943bb06
const MOST_SITES: usize = 120;

/// How many functions that a call is given are told of.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#CALLBACK_CAP@23df1fbadb44
const MOST_CALLBACKS: usize = 4;

/// What a call or `use` is given.
#[derive(Default)]
struct Given<'a, 't> {
    literal: Option<Text<'t>>,
    is_dynamic: bool,
    router: Option<Router<'t>>,
    name: Option<&'t str>,
    /// Where the file mounts what has this name.
    mounted: Option<&'a Mounted<'t>>,
}

/// The written paths that a name is mounted at in the file, and whether it is mounted at one that is not written.
#[derive(Default)]
struct Mounted<'t> {
    paths: Vec<Text<'t>>,
    is_opaque: bool,
}

/// What names a router of another file: a name from it, the module, or a call that hands the router over.
#[derive(Clone, Copy)]
enum Router<'t> {
    Binding(&'t str),
    Module(&'t str),
    Call(&'t str),
}

/// What the facts are read from.
struct Reader<'a, 't> {
    index: &'a Index<'t>,
    /// The call that a variable holds. Nothing for one that is declared twice, or that holds something else.
    held_calls: LookupMap<&'t str, Option<Node<'t>>>,
    /// The functions of the file by name.
    declared: NameSet<'t>,
    /// Whether the file says anything of Express or of a router.
    is_gated: bool,
}

// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#collectMountedRouters@a2bc252962ac
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#GATE@651f066df51f
pub fn collect_mounted_routers<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    let text = index.text;
    if !text.contains('(') {
        return;
    }
    let is_gated = js_regex!(r#"['"]express['"]|Router|\.\s*use\b"#).test(text);
    let imported = &index.relative_bindings().in_order;
    // `(?<![\w$.])(?:clubs|cups)\s*[.(]`: something of another file is called.
    let is_called =
        |name: &&str| places(text, name).any(|at| !text[..at].ends_with('.') && text[at + name.len()..].trim_start_matches(is_space).starts_with(['.', '(']));
    let hands_on = !imported.is_empty() && (is_gated || imported.iter().any(is_called));
    if !hands_on && !is_gated {
        return;
    }
    let declared = if is_gated { declared_functions(index) } else { NameSet::default() };
    let reader = Reader { index, held_calls: held_calls(index), declared, is_gated };
    if hands_on {
        reader.read_delegates(facts);
    }
    if is_gated {
        reader.read_sites(facts);
        reader.read_returned_routers(facts);
    }
}

// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#declaredFunctions@d52628489aa9
fn declared_functions<'t>(index: &Index<'t>) -> NameSet<'t> {
    let (k, f) = (kinds(), fields());
    let functions = index.of(k.function_declaration).chain(index.of(k.generator_function_declaration));
    let held = index.of(k.variable_declarator).filter(|declarator| declarator.child(f.value).is_some_and(is_function_value));
    functions.chain(held).filter_map(|function| function.text_of(f.name)).filter(|name| !name.is_empty()).collect()
}

// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#callInits@5b88dbd50dd5
fn held_calls<'t>(index: &Index<'t>) -> LookupMap<&'t str, Option<Node<'t>>> {
    let (k, f) = (kinds(), fields());
    let mut held = LookupMap::default();
    for declarator in index.of(k.variable_declarator) {
        let Some(name) = declarator.child_of(f.name, k.identifier) else { continue };
        let is_module = |call: &Node<'t>| source_of_require(*call).is_some_and(|source| !source.is_empty());
        let call = declarator.child_of(f.value, k.call_expression).filter(|call| !is_module(call));
        let call = if held.contains_key(name.text()) { None } else { call };
        held.insert(name.text(), call);
    }
    held
}

/// How a call that can hand over a router names its function: `init()`, `clubs.init()`.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#callee@3300e06b95f8
fn callee_of(call: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let function = call.child(f.function)?;
    let is_plain = function.is(k.identifier) || (function.is(k.member_expression) && function.child_of(f.object, k.identifier).is_some());
    Some(function.text()).filter(|name| is_plain && !name.is_empty())
}

/// `/(?:^|\.)Router$/`: `express.Router()` makes a router and hands none over.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#ROUTER_FACTORY_CALL@e634fff2243b
fn makes_router(callee: &str) -> bool {
    callee == "Router" || callee.ends_with(".Router")
}

/// `clubs.init` is `init` of `clubs`.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#splitCallee@e5743ec488fe
fn split_callee(callee: &str) -> (&str, Option<&str>) {
    callee.split_once('.').map_or((callee, None), |(head, member)| (head, Some(member)))
}

/// The name of a function: its own, or that of the variable, the property or the key that holds it.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#fnNameOf@e28d92c713a3
fn name_of_function(function: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let held = || {
        let holder = function.parent()?;
        if holder.is(k.variable_declarator) {
            return holder.text_of(f.name);
        }
        if holder.is(k.pair) {
            return holder.text_of(f.key).map(key_of_text);
        }
        let left = holder.child(f.left).filter(|_| holder.is(k.assignment_expression))?;
        if left.is(k.member_expression) {
            left.text_of(f.property)
        } else {
            name_of(left)
        }
    };
    function.text_of(f.name).filter(|name| !name.is_empty()).or_else(held).filter(|name| !name.is_empty())
}

// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#nameOf@0bc34be83f10
fn name_of(node: Node<'_>) -> Option<&str> {
    node.is(kinds().identifier).then(|| node.text())
}

// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#argsOf@d9a14ab40528
fn arguments_of<'t>(call: Node<'t>) -> Vec<Node<'t>> {
    call.child(fields().arguments).into_iter().flat_map(Node::named_children).collect()
}

/// A path that is worked out, or a variable with the name of one.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#dynamicPath@8f057b11db35
fn is_dynamic_path(given: Node) -> bool {
    let k = kinds();
    given.is_one_of(&[k.template_string, k.binary_expression]) || (given.is(k.identifier) && js_regex!(r"path|prefix|base|route|mount", "i").test(given.text()))
}

/// The functions that are written in place among the arguments of a call, by their place, with the lines of the calls that each
/// makes on its own first parameter. A line that two of them have in common tells of none.
///
// port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#inlineCallbacks@b0bc467e9dcf
fn callbacks_in_place<'t>(index: &Index<'t>, given: &[Node<'t>]) -> Vec<(usize, Vec<u32>)> {
    let (k, f) = (kinds(), fields());
    let mut callbacks: Vec<(usize, Vec<u32>)> = Vec::new();
    let mut times: LookupMap<u32, u32> = LookupMap::default();
    for (at, function) in given.iter().enumerate().filter(|(_, given)| is_function_value(**given)) {
        let Some(parameter) = param_names(index, *function).into_iter().next().filter(|name| !name.is_empty()) else { continue };
        let mut lines: Vec<u32> = Vec::new();
        for call in index.below(*function, k.call_expression) {
            let object = call.child_of(f.function, k.member_expression).and_then(|member| member.child_of(f.object, k.identifier));
            let line = index.line(call);
            let is_own = object.is_some_and(|object| object.text() == parameter) && enclosing_function_node(index, call) == Some(*function);
            // The calls are in the order of the text.
            if is_own && lines.last() != Some(&line) {
                lines.push(line);
            }
        }
        lines.iter().for_each(|line| *times.entry(*line).or_default() += 1);
        callbacks.push((at, lines));
    }
    for (_, lines) in &mut callbacks {
        lines.retain(|line| times.get(line) == Some(&1));
    }
    callbacks.retain(|(_, lines)| !lines.is_empty());
    callbacks
}

/// What functions hand back: the function, the value, and the node that says it.
fn returned_values<'i, 't>(index: &'i Index<'t>) -> impl Iterator<Item = (Node<'t>, Node<'t>, Node<'t>)> + use<'i, 't> {
    let (k, f) = (kinds(), fields());
    let returned =
        index.of(k.return_statement).filter_map(|statement| Some((enclosing_function_node(index, statement)?, statement.named_child(0)?, statement)));
    let bodies = index.of(k.arrow_function).filter_map(|function| Some((function, function.child(f.body)?, function)));
    returned.chain(bodies.filter(|(_, body, _)| !body.is(k.statement_block)))
}

fn fact<'t>(kind: &'static str, line: u32, write: impl FnOnce(&mut Writer)) -> RouteFact<'t> {
    RouteFact { kind, line, data: Json(Writer::text_of(|out| out.object(write))), ..RouteFact::default() }
}

impl<'a, 't> Reader<'a, 't> {
    fn is_imported(&self, name: &str) -> bool {
        self.index.relative_bindings().names.contains(name)
    }

    /// Whether a call is one of something from another file.
    fn is_from_import(&self, callee: &str) -> bool {
        self.is_imported(split_callee(callee).0)
    }

    /// Functions that hand back what a function of another file hands over: `init` that returns `component.init("kind")`, or a
    /// variable that holds such a call and on which routes are registered.
    ///
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#collectDelegates@37f2b4cdafaa
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#ROUTER_DELEGATE@741f90d3b362
    fn read_delegates(&self, facts: &mut Vec<RouteFact<'t>>) {
        const KIND: &str = "express-router-delegate";
        let (k, f, index) = (kinds(), fields(), self.index);
        let mut routed: NameSet = NameSet::default();
        if self.is_gated {
            for member in index.of(k.call_expression).filter_map(|call| call.child_of(f.function, k.member_expression)) {
                let is_verb = member.text_of(f.property).and_then(method_of).is_some_and(|method| !matches!(method, "ALL" | "USE"));
                let object = member.child_of(f.object, k.identifier).filter(|_| is_verb);
                object.into_iter().for_each(|object| _ = routed.insert(object.text()));
            }
        }
        // A function that calls another one of its file counts only where that one is told of itself.
        let mut within: Vec<(&str, RouteFact)> = Vec::new();
        let mut wrappers = NameSet::default();
        for (function, value, at) in returned_values(index) {
            let call = if value.is(k.call_expression) { Some(value) } else { name_of(value).and_then(|name| *self.held_calls.get(name)?) };
            let Some((call, callee)) = call.and_then(|call| Some((call, callee_of(call)?))) else { continue };
            let Some(name) = name_of_function(function).filter(|_| !makes_router(callee)) else { continue };
            let (head, member) = split_callee(callee);
            let line = index.line(at);
            if member.is_none() && self.is_gated && self.declared.contains(callee) && callee != name {
                let told = fact(KIND, line, |out| {
                    out.key("fn").text(name);
                    out.key("call").text(callee);
                    out.key("sameFile").boolean(true);
                });
                within.push((callee, told));
            } else if self.is_imported(head) {
                let is_wrapper = member.unwrap_or(head) == name && param_names(index, function).is_empty();
                if !is_wrapper && !(self.is_gated && name_of(value).is_some_and(|name| routed.contains(name))) {
                    continue;
                }
                wrappers.insert(name);
                facts.push(fact(KIND, line, |out| {
                    out.key("fn").text(name);
                    out.key("call").text(callee);
                    self.write_callbacks(&arguments_of(call), out);
                }));
            }
        }
        facts.extend(within.into_iter().filter(|(callee, _)| wrappers.contains(*callee)).map(|(_, told)| told));
    }

    /// The functions that a call is given: by name, of a module, or written in place.
    fn write_callbacks(&self, given: &[Node<'t>], out: &mut Writer) {
        let (k, f) = (kinds(), fields());
        let is_member = |given: Node| {
            given.is(k.member_expression) && given.child_of(f.object, k.identifier).is_some() && given.child_of(f.property, k.property_identifier).is_some()
        };
        let named = given.iter().enumerate().filter(|(_, given)| given.is(k.identifier) || is_member(**given));
        let named: Vec<(usize, &str)> = named.map(|(at, given)| (at, given.text())).take(MOST_CALLBACKS).collect();
        out.some_list("callbacks", &named, |out, (at, name)| {
            out.object(|out| {
                out.key("index").whole(*at as i64);
                out.key("name").text(name);
            });
        });
        let mut in_place = callbacks_in_place(self.index, given);
        in_place.truncate(MOST_CALLBACKS);
        out.some_list("inline", &in_place, |out, (at, lines)| {
            out.object(|out| {
                out.key("index").whole(*at as i64);
                out.key("lines").list(lines, |out, line| out.whole((*line).into()));
            });
        });
    }

    /// Functions that mount a router they are given, and the calls that give one to a function or to `use`.
    ///
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#EXPRESS_FILE@643cc59f7b4e
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#NOT_MOUNT_CALLEE@8a58701e6d7e
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#MOUNT_SITE@83b5780a8275
    fn read_sites(&self, facts: &mut Vec<RouteFact<'t>>) {
        let (k, f, index) = (kinds(), fields(), self.index);
        let is_express = js_regex!(r#"['"]express['"]|\bRouter\s*\("#).test(index.text);
        let mounted = self.mounted();
        let mut sites = 0;
        for call in index.of(k.call_expression) {
            let Some(function) = unwrap_expression(index, call.child(f.function)) else { continue };
            let member = Some(function).filter(|function| function.is(k.member_expression));
            let object = member.and_then(|member| member.child(f.object));
            let leaf = if member.is_some() { function.text_of(f.property) } else { name_of(function) };
            let is_use = member.is_some() && leaf == Some("use");
            let given = arguments_of(call);
            if let Some(helper) = Some(&given).filter(|given| is_use && given.len() == 2).and_then(|given| self.mount_helper(call, object, given)) {
                facts.push(helper);
                continue;
            }
            let Some(leaf) = leaf.filter(|leaf| !leaf.is_empty() && (is_use || !is_no_helper(leaf))) else { continue };
            let owner = object.and_then(name_of);
            if sites >= MOST_SITES || (member.is_some() && owner.is_none()) {
                continue;
            }
            // A function that is given a router is one of this file, one that is imported by name, or one of a whole module.
            let is_known = match owner {
                Some(module) => index.relative_bindings().modules.contains(module),
                None => self.declared.contains(leaf) || self.is_imported(leaf),
            };
            if !is_use && (!is_express || !is_known || js_regex!(r"^use[A-Z]").test(leaf)) {
                continue;
            }
            let given: Vec<Given> = given.into_iter().map(|given| self.describe(given, &mounted)).collect();
            if !given.iter().any(|given| given.router.is_some()) || !(if is_use { is_new_mount(&given) } else { is_mount_call(&given) }) {
                continue;
            }
            facts.push(fact("express-mount-site", index.line(call), |out| {
                if is_use {
                    out.key("callee").null();
                    owner.into_iter().for_each(|owner| out.key("receiver").text(owner));
                } else {
                    out.key("callee").text(function.text());
                }
                out.key("args").list(&given, |out, given| given.write(out));
            }));
            sites += 1;
        }
    }

    /// `parent.use(path, child)` in a function that is given `child`.
    ///
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#MOUNT_HELPER@62dee17a04fe
    fn mount_helper(&self, call: Node<'t>, parent: Option<Node<'t>>, given: &[Node<'t>]) -> Option<RouteFact<'t>> {
        let function = enclosing_function_node(self.index, call)?;
        let name = name_of_function(function)?;
        let parameters = param_names(self.index, function);
        let place = |node: Node| parameters.iter().position(|parameter| Some(&**parameter) == name_of(node));
        let router = place(given[1])?;
        let literal = literal_string(self.index, Some(given[0]), false, false);
        let path = place(given[0]);
        if literal.is_none() && path.is_none() {
            return None;
        }
        let whole = |place: Option<usize>| place.map_or(-1, |place| place as i64);
        Some(fact("express-mount-helper", self.index.line(call), |out| {
            out.key("fn").text(name);
            out.key("router").whole(router as i64);
            out.key("parent").whole(whole(parent.and_then(place)));
            match &literal {
                Some(literal) => out.key("path").text(literal),
                None => out.key("path").whole(whole(path)),
            }
        }))
    }

    /// The paths of `use(path, router)` by the name of the router.
    fn mounted(&self) -> LookupMap<&'t str, Mounted<'t>> {
        let (k, f) = (kinds(), fields());
        let mut mounted: LookupMap<&str, Mounted> = LookupMap::default();
        for call in self.index.of(k.call_expression) {
            if call.child_of(f.function, k.member_expression).and_then(|member| member.text_of(f.property)) != Some("use") {
                continue;
            }
            let given = arguments_of(call);
            let [path, router] = given[..] else { continue };
            let Some(name) = name_of(router).filter(|name| !name.is_empty()) else { continue };
            if let Some(literal) = literal_string(self.index, Some(path), false, false) {
                mounted.entry(name).or_default().paths.push(literal);
            } else if is_dynamic_path(path) {
                mounted.entry(name).or_default().is_opaque = true;
            }
        }
        mounted
    }

    fn describe<'m>(&self, given: Node<'t>, mounted: &'m LookupMap<&'t str, Mounted<'t>>) -> Given<'m, 't> {
        let literal = literal_string(self.index, Some(given), false, false);
        let is_written = literal.is_some();
        let name = name_of(given).filter(|name| !name.is_empty());
        Given {
            literal,
            is_dynamic: !is_written && is_dynamic_path(given),
            router: if is_written { None } else { self.router_in(given) },
            name,
            mounted: name.and_then(|name| mounted.get(name)),
        }
    }

    /// The router of another file that an argument names. A constant and a class are none: `SESSION_ONLY`, `Trigger`.
    fn router_in(&self, given: Node<'t>) -> Option<Router<'t>> {
        if let Some(module) = source_of_require(given).filter(|module| !module.is_empty()) {
            return Some(Router::Module(module));
        }
        let from_import = |callee: &'t str| self.is_from_import(callee).then_some(Router::Call(callee));
        if given.is(kinds().call_expression) {
            return callee_of(given).and_then(from_import);
        }
        let name = name_of(given)?;
        let held = self.held_calls.get(name).copied().flatten();
        let held = held.filter(|call| !makes_router(call.text_of(fields().function).unwrap_or_default()));
        if let Some(callee) = held.and_then(callee_of) {
            return from_import(callee);
        }
        let is_router = self.is_imported(name) && name.starts_with(|first: char| first.is_ascii_lowercase() || first == '_' || first == '$');
        is_router.then_some(Router::Binding(name))
    }

    /// Functions that hand back a router which the file makes, and those that give it to a function they are given:
    /// `extra?.(router)`.
    ///
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#ROUTER_RETURNER@386fe9fe27a5
    // port: src/extractors/plugins/javascript/routes/express-mounted-routers.ts#ROUTER_CALLBACK@a566651fb93d
    fn read_returned_routers(&self, facts: &mut Vec<RouteFact<'t>>) {
        let (k, f, index) = (kinds(), fields(), self.index);
        // Whether each is made in a function.
        let mut routers: LookupMap<&str, bool> = LookupMap::default();
        for declarator in index.of(k.variable_declarator) {
            let maker = declarator.child_of(f.value, k.call_expression).and_then(|call| call.text_of(f.function));
            if let Some(name) = declarator.child_of(f.name, k.identifier).filter(|_| maker.is_some_and(makes_router)) {
                routers.insert(name.text(), enclosing_function_node(index, declarator).is_some());
            }
        }
        if routers.is_empty() {
            return;
        }
        let mut handed: LookupSet<(&str, usize)> = LookupSet::new();
        for call in index.of(k.call_expression) {
            let is_own = |given: Node| name_of(given).is_some_and(|name| routers.get(name) == Some(&true));
            let Some(callee) = call.child_of(f.function, k.identifier).filter(|_| arguments_of(call).into_iter().any(is_own)) else { continue };
            let Some(function) = enclosing_function_node(index, call) else { continue };
            let Some(name) = name_of_function(function) else { continue };
            let Some(at) = param_names(index, function).iter().position(|parameter| parameter == callee.text()) else { continue };
            if !handed.insert((name, at)) {
                continue;
            }
            facts.push(fact("express-router-callback", index.line(call), |out| {
                out.key("fn").text(name);
                out.key("param").whole(at as i64);
            }));
        }
        for (function, value, at) in returned_values(index) {
            let Some((router, is_local)) = name_of(value).and_then(|name| Some((name, *routers.get(name)?))) else { continue };
            let Some(name) = name_of_function(function) else { continue };
            facts.push(fact("express-router-returner", index.line(at), |out| {
                out.key("fn").text(name);
                out.key("router").text(router);
                out.key("local").boolean(is_local);
            }));
        }
    }
}

/// Whether `use(path, clubs.init())` is a mount that is not told of yet. That of a name and that of `clubs.routes()`, as in Koa,
/// are read with the routes.
fn is_new_mount(given: &[Given]) -> bool {
    let [path, Given { router: Some(Router::Call(callee)), .. }] = given else { return false };
    (path.literal.is_some() || path.is_dynamic) && !js_regex!(r"\.(?:routes|middleware)$").test(*callee)
}

/// Whether what a function is given can be a router and its path. A router that a call hands over needs a written path beside it.
fn is_mount_call(given: &[Given]) -> bool {
    let is_written = given.iter().any(|given| given.literal.is_some());
    let has_path = given.iter().any(|given| given.literal.as_ref().is_some_and(|text| text.starts_with('/')));
    let is_named = given.iter().any(|given| matches!(given.router, Some(Router::Binding(_) | Router::Module(_))));
    has_path || (!is_written && is_named)
}

impl Given<'_, '_> {
    fn write(&self, out: &mut Writer) {
        out.object(|out| {
            if let Some(literal) = &self.literal {
                out.key("lit").text(literal);
            }
            if self.is_dynamic {
                out.key("dyn").boolean(true);
            }
            if let Some(router) = self.router {
                let (key, text) = match router {
                    Router::Binding(name) => ("binding", name),
                    Router::Module(path) => ("module", path),
                    Router::Call(callee) => ("call", callee),
                };
                out.key("router").object(|out| out.key(key).text(text));
            }
            if let Some(name) = self.name {
                out.key("name").text(name);
            }
            if let Some(mounted) = self.mounted {
                out.some_list("at", &mounted.paths, |out, path| out.text(path));
                if mounted.is_opaque {
                    out.key("opaque").boolean(true);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn told(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let mut facts = Vec::new();
            collect_mounted_routers(index, &mut facts);
            facts.into_iter().map(|fact| [fact.kind.trim_start_matches("express-"), " ", &fact.line.to_string(), " ", &fact.data.0].concat()).collect()
        })
    }

    #[test]
    fn a_function_mounts_a_router_that_it_is_given() {
        let text = "import express from 'express';\nfunction attach(parent, path, child) { parent.use(path, child); }\nconst kit = { 'add': (child) => { (app.use as Use)('/kit', child); } };\nexports.add = function (child) { app.use(path, child); };\napp.use('/x', child);";
        assert_eq!(
            told(text),
            [r#"mount-helper 2 {"fn":"attach","router":2,"parent":0,"path":1}"#, r#"mount-helper 3 {"fn":"add","router":0,"parent":-1,"path":"/kit"}"#]
        );
    }

    #[test]
    fn a_call_gives_a_router_to_a_function_or_to_use() {
        let text = "import { attach, cups, Trigger } from './kit';\nimport * as mount from './mount';\nimport clubs from './clubs';\nconst express = require('express');\nconst api = clubs.init(), made = express.Router(), own = make();\napp.use('/v1', api);\napp.use(`${base}/v2`, clubs.init('kit'));\napp.use('/v3', clubs.routes());\napp.use('/v4', cups);\nattach(app, '/cups', cups);\nmount.add(app, clubs.init());\nmount.add(api, '/log', clubs.init());\nattach(app, require('./goals'));\nattach(app, 'cups', cups);\nattach(app, Trigger);\nfar(app, cups);\nattach(made, own);\nmount.kit.add(cups);";
        let expected = [
            r#"mount-site 6 {"callee":null,"receiver":"app","args":[{"lit":"/v1"},{"router":{"call":"clubs.init"},"name":"api","at":["/v1"]}]}"#,
            r#"mount-site 7 {"callee":null,"receiver":"app","args":[{"dyn":true},{"router":{"call":"clubs.init"}}]}"#,
            r#"mount-site 10 {"callee":"attach","args":[{"name":"app"},{"lit":"/cups"},{"router":{"binding":"cups"},"name":"cups","at":["/v4"]}]}"#,
            r#"mount-site 12 {"callee":"mount.add","args":[{"router":{"call":"clubs.init"},"name":"api","at":["/v1"]},{"lit":"/log"},{"router":{"call":"clubs.init"}}]}"#,
            r#"mount-site 13 {"callee":"attach","args":[{"name":"app"},{"router":{"module":"./goals"}}]}"#,
        ];
        assert_eq!(told(text), expected);
        let opaque = told("import express from 'express';\nimport { attach, cups } from './kit';\napp.use(cupPath, cups);\nattach(cups);");
        assert_eq!(opaque, [r#"mount-site 4 {"callee":"attach","args":[{"router":{"binding":"cups"},"name":"cups","opaque":true}]}"#]);
    }

    #[test]
    fn a_function_hands_back_a_router() {
        let text = "const express = require('express');\nconst shared = Router();\nexports.init = (extra) => {\n  const router = express.Router();\n  extra?.(router);\n  extra(router);\n  extra(shared);\n  return router;\n};\nconst give = () => shared;\nplay(() => shared);";
        let expected = [
            r#"router-callback 5 {"fn":"init","param":0}"#,
            r#"router-returner 8 {"fn":"init","router":"router","local":true}"#,
            r#"router-returner 10 {"fn":"give","router":"shared","local":false}"#,
        ];
        assert_eq!(told(text), expected);
    }

    #[test]
    fn a_function_hands_back_what_another_one_hands_over() {
        assert_eq!(told("import component from './kit';\nexport const init = () => component.init('kind');\nconst no = () => component.init();\nconst init2 = (a) => component.init2();"), [r#"router-delegate 2 {"fn":"init","call":"component.init"}"#]);
        assert_eq!(told("import component from './kit';\nconst init = () => other('component');"), [""; 0]);
        let text = "import express from 'express';\nimport { init, goals } from './kit';\nimport * as drills from './drills';\nfunction clubs() {\n  const router = init('club', goals.add, drills[0], play, (r) => {\n    r.get('/a', one); r.put('/b', one);\n    other.get('/no', one);\n    r.get('/c', one);\n  }, (r) => { r.get('/d', one); }, () => 1);\n  router.post('/list', list);\n  return router;\n}\nfunction cups() { return clubs(); }\nfunction no() { return play(); }\nfunction play() {}";
        let expected = [
            r#"router-delegate 11 {"fn":"clubs","call":"init","callbacks":[{"index":1,"name":"goals.add"},{"index":3,"name":"play"}],"inline":[{"index":4,"lines":[6,8]},{"index":5,"lines":[9]}]}"#,
            r#"router-delegate 13 {"fn":"cups","call":"clubs","sameFile":true}"#,
        ];
        assert_eq!(told(text), expected);
    }
}
