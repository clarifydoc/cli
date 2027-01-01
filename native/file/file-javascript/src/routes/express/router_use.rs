//! What a router does before each of its routes: `router.use(requireCoach)`, and the hooks of Fastify.

use file_core::docs::one_spaced;
use file_core::Guard;
use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::middleware::{composed_middleware, guard_of, is_filter, is_guard_hook, is_named_guard, named_callees, router_of};
use super::paths::join_prefix;
use super::{receiver_name, small, Met, Registered};
use crate::index::Index;
use crate::node_utils::each_once;
use crate::records::{Lines, Route, Text};
use crate::routes::options::string_value;
use crate::routes::verb_shapes::is_no_router;
use crate::shared::node_helpers::{called_member, given};
use crate::shared::route_metadata::{auth_of, filter_of};
use crate::syntax::{fields, kinds, Steps};

/// The routes that something is done before: those of a router that stand behind it.
#[derive(Clone)]
struct Reach<'t> {
    receiver: Text<'t>,
    line: u32,
    /// The function that it is said in: what is outside of it is not meant.
    scope: Option<Lines>,
    /// The parts of the path that it is for.
    path: Option<Vec<&'t str>>,
}

#[derive(Default)]
struct Uses<'t> {
    guards: Vec<(Reach<'t>, Guard)>,
    filters: Vec<(Reach<'t>, String)>,
    calls: Vec<(Reach<'t>, Vec<Text<'t>>)>,
    /// On which router each is mounted.
    parents: LookupMap<Text<'t>, Text<'t>>,
    /// The last written path at which a router is mounted.
    paths: LookupMap<Text<'t>, String>,
}

/// Writes into each route what is done before it, who may call it, what it takes and what filters it.
pub(super) fn apply<'t>(index: &Index<'t>, routes: &mut [Registered<'t>]) {
    let uses = uses_of(index, routes);
    for Registered { route, met } in routes {
        uses.apply(route, met);
    }
}

fn uses_of<'t>(index: &Index<'t>, routes: &[Registered<'t>]) -> Uses<'t> {
    let (k, f) = (kinds(), fields());
    let receivers: LookupSet<Text> = routes.iter().filter_map(|registered| registered.met.receiver.clone()).collect();
    let mut uses = Uses::default();
    for node in index.of_kinds(&[k.call_expression, k.binary_expression]) {
        if node.is(k.call_expression) {
            uses.read_use(index, node, &receivers);
        } else if node.text_of(f.operator) == Some("&&") {
            if let Some(call) = node.child_of(f.right, k.call_expression) {
                uses.read_use(index, call, &receivers);
            }
        }
    }
    if index.text.contains("addHook") {
        index.of(k.call_expression).for_each(|call| uses.read_hook(index, call));
    }
    uses
}

impl<'t> Uses<'t> {
    fn read_use(&mut self, index: &Index<'t>, call: Node<'t>, receivers: &LookupSet<Text<'t>>) {
        let k = kinds();
        let Some(member) = called_member(call, "use") else { return };
        let Some(receiver) = receiver_name(member).filter(|receiver| !receiver.is_empty() && !is_no_router(receiver)) else { return };
        let mut given: Vec<Node> = given(call).collect();
        let Some(first) = given.first().copied() else { return };
        let has_path = first.is_one_of(&[k.string, k.template_string]);
        let parts = if has_path { parts_of_scope(first) } else { None };
        let path = match &parts {
            _ if !has_path => Some(String::new()),
            Some(parts) => Some(["/", &parts.join("/")].concat()),
            None => is_root(first).then(|| "/".to_string()),
        };
        if has_path {
            given.remove(0);
        }
        let is_receiver = |given: Node<'t>| given.is(k.identifier) && receivers.contains(&small(given.text()));
        for given in &given {
            let router = router_of(*given).or_else(|| Some(*given).filter(|given| is_receiver(*given)));
            let Some(router) = router.map(|router| small(router.text())) else { continue };
            if let Some(path) = &path {
                self.paths.insert(router.clone(), path.clone());
            }
            self.parents.insert(router, receiver.clone());
        }
        let mut before: Vec<Node> = given.into_iter().flat_map(composed_middleware).collect();
        before.retain(|given| {
            let is_mount = router_of(*given).is_some() || is_receiver(*given);
            !is_mount && !(has_path && given.is(k.identifier) && is_router_name(index, given.text()))
        });
        let reach = Reach { receiver, line: index.line(call), scope: None, path: parts };
        let names = named_callees(&before);
        if !names.is_empty() {
            self.calls.push((reach.clone(), names));
        }
        for given in before {
            if let Some(guard) = guard_of(given) {
                self.guards.push((reach.clone(), guard));
            } else if is_filter(given.text()) {
                self.filters.push((reach.clone(), one_spaced(given.text()).into_owned()));
            }
        }
    }

    /// `instance.addHook('preHandler', requireCoach)`, for the routes in the same function.
    ///
    // port: src/extractors/plugins/javascript/routes/express.ts#collectFastifyHooks@ac09f96109cd
    fn read_hook(&mut self, index: &Index<'t>, call: Node<'t>) {
        let k = kinds();
        let Some(member) = called_member(call, "addHook") else { return };
        let mut given = given(call);
        let (Some(name), Some(hook)) = (given.next(), given.next()) else { return };
        let Some(receiver) = receiver_name(member).filter(|receiver| !receiver.is_empty()) else { return };
        if !string_value(name).is_some_and(is_guard_hook) {
            return;
        }
        let functions = [k.arrow_function, k.function_expression, k.function_declaration, k.method_definition, k.generator_function];
        let scope =
            call.around().find(|around| around.is_one_of(&functions)).map(|around| Lines { line: index.line(around), end_line: index.end_line(around) });
        let reach = Reach { receiver, line: index.line(call), scope, path: None };
        let names = named_callees(&[hook]);
        if !names.is_empty() {
            self.calls.push((reach.clone(), names));
        }
        if let Some(guard) = guard_of(hook) {
            self.guards.push((reach, guard));
        }
    }

    fn apply(&self, route: &mut Route<'t>, met: &mut Met<'t>) {
        let receiver = met.receiver.take();
        let mut routers: Vec<&Text> = Vec::new();
        let mut at = receiver.as_ref().filter(|receiver| !receiver.is_empty());
        while let Some(router) = at.filter(|router| !routers.contains(router)) {
            routers.push(router);
            at = self.parents.get(router);
        }
        let line = route.line;
        let is_mount = route.mount;
        let full = route.path.clone();
        let written = met.written_path.clone().unwrap_or_else(|| full.clone());
        // The path as the router sees it on which something is used: below the paths of the mounts up to there.
        let seen_by = |receiver: &Text| {
            let mut path = written.to_string();
            for router in routers.iter().take_while(|router| **router != receiver) {
                path = join_prefix(self.paths.get(*router)?, &path);
            }
            Some([full.to_string(), path])
        };
        let is_before = |reach: &Reach| {
            reach.line < line
                && reach.scope.is_none_or(|scope| scope.line <= line && line <= scope.end_line)
                && routers.contains(&&reach.receiver)
                && reach.path.as_ref().is_none_or(|parts| covers(parts, seen_by(&reach.receiver).as_ref().map(|paths| &paths[..]), is_mount))
        };
        let inherited: Vec<Guard> = self.guards.iter().filter(|(reach, _)| is_before(reach)).map(|(_, guard)| guard.clone()).collect();
        let is_guard = |step: &Text| met.guards.iter().any(|guard| guard.text == *step);
        let own: Vec<Guard> = route.middleware.iter().filter(|step| !is_guard(step)).map(|step| Guard::of(&**step)).collect();
        route.middleware.splice(0..0, inherited.iter().map(|guard| Text::from(guard.text.clone())));

        let around: Vec<Guard> = met.mount_guards.iter().chain(&inherited).cloned().collect();
        route.auth = auth_of(&around, &met.guards);
        if route.auth.is_some() {
            met.set("auth");
        }
        if !met.params.is_empty() {
            route.params = std::mem::take(&mut met.params);
            met.set("params");
        }
        let outer = self.filters.iter().filter(|(reach, _)| is_before(reach));
        let outer = outer.map(|(_, text)| (Guard::of(&**text), true));
        route.filters = outer.chain(own.into_iter().map(|step| (step, false))).filter_map(|(step, inherited)| filter_of(step, inherited)).collect();
        if !route.filters.is_empty() {
            met.set("filters");
        }
        if is_mount {
            return;
        }
        let outer = self.calls.iter().filter(|(reach, _)| is_before(reach));
        let calls = each_once(outer.flat_map(|(_, names)| names).chain(&route.middleware_calls).cloned());
        if !calls.is_empty() {
            route.middleware_calls = calls;
            met.set("middlewareCalls");
        }
    }
}

/// Whether a name from a file beside this one reads as a router: it is mounted, and guards nothing. `protectRoutes` is a guard.
///
// port: src/extractors/plugins/javascript/routes/express.ts#isRouterName@67afc016ad1b
fn is_router_name(index: &Index, name: &str) -> bool {
    index.relative_bindings().names.contains(name)
        && (js_regex!(r"router$", "i").test(name) || (js_regex!(r"routes$", "i").test(name) && !is_named_guard(name) && !is_filter(name)))
}

/// A path that limits nothing.
///
// port: src/extractors/plugins/javascript/routes/express.ts#rootPath@93800d34fea9
fn is_root(given: Node) -> bool {
    matches!(string_value(given), Some("" | "/" | "*" | "/*"))
}

/// The parts of a path that something is used for: `use("/coach/*", …)`. Nothing where it is not a written one, or is the root.
///
// port: src/extractors/plugins/javascript/routes/express.ts#scopeSegments@0d38fcb3341a
fn parts_of_scope<'t>(given: Node<'t>) -> Option<Vec<&'t str>> {
    let path = string_value(given)?;
    if path.contains(['\\', '(', ')', '?', '+', '[', ']', '{', '}', '$']) {
        return None;
    }
    let mut parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    if parts.last().is_some_and(|last| last.bytes().all(|byte| byte == b'*')) {
        parts.pop();
    }
    Some(parts).filter(|parts| !parts.is_empty())
}

/// Whether one of the paths is below a scope. Without paths it is taken to be. A mount may stop above the scope: what it brings
/// in can still be below.
///
// port: src/extractors/plugins/javascript/routes/express.ts#coversPath@6b4f9c97995b
fn covers(scope: &[&str], paths: Option<&[String]>, is_mount: bool) -> bool {
    let is_open = |part: &str| part.starts_with(':') || part.contains('*');
    let is_same = |scope: &str, part: &str| is_open(scope) || is_open(part) || part.contains("${") || scope.to_lowercase() == part.to_lowercase();
    paths.is_none_or(|paths| {
        paths.iter().any(|path| {
            let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
            let is_below = parts.len() >= scope.len() || is_mount;
            is_below && scope.iter().zip(&parts).all(|(scope, part)| is_same(scope, part))
        })
    })
}
