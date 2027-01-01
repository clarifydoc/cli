//! Where the routers of a file stand: the prefix they are made with, and the mounts of one on another.

use std::rc::Rc;

use file_core::Guard;
use lookup::{LookupMap, LookupSet};

use super::chains::first_text;
use super::paths::{has_named_holes, is_route_path, join_prefix};
use super::{small, Registered};
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{Json, RouteFact, Text};
use crate::routes::express_router_functions::collect_router_calls;
use crate::shared::node_helpers::{first_given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// Gives the routes the paths that they are served at, as far as this file knows them, and tells what other files have to add.
pub(super) fn compose<'t>(index: &Index<'t>, mut routes: Vec<Registered<'t>>, facts: &mut Vec<RouteFact<'t>>) -> Vec<Registered<'t>> {
    // The path of a route may be a parameter of its function: the calls of that one give it.
    for Registered { route, met } in &routes {
        if let Some(parameter) = &met.path_parameter {
            let data = model::Writer::text_of(|out| {
                out.object(|out| {
                    out.key("fn").text(parameter.function);
                    out.key("index").whole(parameter.at as i64);
                });
            });
            facts.push(RouteFact { kind: "express-path-param", line: route.line, data: Json(data), ..RouteFact::default() });
        }
    }
    if !routes.is_empty() && index.text.contains("prefix") {
        put_router_prefixes(index, &mut routes);
    }
    if !routes.is_empty() && index.text.contains("basePath(") {
        put_hono_bases(index, &mut routes);
    }
    let mut routes = compose_local_mounts(routes);
    if index.text.contains('(') {
        let mounts = routes.iter().filter(|registered| registered.route.mount).map(|registered| (&registered.route, &*registered.met.guards));
        collect_router_calls(index, mounts, facts);
    }
    for Registered { route, met } in &mut routes {
        if !route.mount && has_named_holes(&route.path) {
            route.path_template = Some(route.path.clone());
            met.set("pathTemplate");
        }
    }
    routes
}

/// The prefix of a router of Koa: `new Router({ prefix: "/garages" })` or `router.prefix("/garages")`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#applyRouterPrefixes@73fd15688315
fn put_router_prefixes<'t>(index: &Index<'t>, routes: &mut [Registered<'t>]) {
    let (k, f) = (kinds(), fields());
    let mut prefixes: LookupMap<Text, &str> = LookupMap::default();
    for node in index.of_kinds(&[k.variable_declarator, k.call_expression]) {
        if node.is(k.call_expression) {
            let Some(member) = node.child_of(f.function, k.member_expression).filter(|member| member.text_of(f.property) == Some("prefix")) else { continue };
            let is_only = node.child(f.arguments).is_some_and(|arguments| arguments.named_child(1).is_none());
            let prefix = first_text(node).filter(|prefix| is_only && is_route_path(prefix));
            if let (Some(prefix), Some(router)) = (prefix, member.child_of(f.object, k.identifier)) {
                prefixes.insert(small(router.text()), prefix);
            }
            continue;
        }
        let (Some(name), Some(value)) = (node.child_of(f.name, k.identifier), node.child(f.value)) else { continue };
        let makes = if value.is(k.new_expression) { value.text_of(f.constructor) } else { value.text_of(f.function).filter(|_| value.is(k.call_expression)) };
        if !makes.is_some_and(|makes| makes.ends_with("Router")) {
            continue;
        }
        let Some(options) = first_given(value).filter(|options| options.is(k.object)) else { continue };
        for pair in options.named_children().filter(|pair| pair.is(k.pair) && pair.text_of(f.key) == Some("prefix")) {
            if let Some(prefix) = pair.child_of(f.value, k.string).map(|prefix| strip_quotes(prefix.text())).filter(|prefix| is_route_path(prefix)) {
                prefixes.insert(small(name.text()), prefix);
            }
        }
    }
    for Registered { route, met } in routes {
        if let Some(prefix) = met.receiver.as_ref().and_then(|receiver| prefixes.get(receiver)) {
            route.path = join_prefix(prefix, &route.path).into();
        }
    }
}

/// The base of an application of Hono: `const app = new Hono().basePath("/api")`, and `const v1 = app.basePath("/v1")` below it.
///
// port: src/extractors/plugins/javascript/routes/express.ts#applyHonoBasePaths@6def62ecb66b
fn put_hono_bases<'t>(index: &Index<'t>, routes: &mut [Registered<'t>]) {
    let (k, f) = (kinds(), fields());
    let mut bases: LookupMap<Text, (&str, Option<Text>)> = LookupMap::default();
    for declarator in index.of(k.variable_declarator) {
        let (Some(name), Some(value)) = (declarator.child_of(f.name, k.identifier), declarator.child_of(f.value, k.call_expression)) else { continue };
        let mut at = Some(value);
        // Behind the base more may be called on what it returns.
        while let Some(call) = at.filter(|at| at.is(k.call_expression)) {
            let Some(member) = call.child_of(f.function, k.member_expression) else { break };
            let object = member.child(f.object);
            if member.text_of(f.property) == Some("basePath") {
                let parent = object.filter(|object| object.is(k.identifier) && call == value).map(|object| small(object.text()));
                if let Some(base) = first_text(call).filter(|_| parent.is_some() || object.is_some_and(|object| object.is(k.new_expression))) {
                    bases.insert(small(name.text()), (base, parent));
                }
                break;
            }
            at = object;
        }
    }
    let prefix_of = |receiver: &Text| {
        let mut above = Vec::new();
        let mut at = bases.get(receiver);
        while let Some((base, parent)) = at.filter(|_| above.len() < 7) {
            above.push(*base);
            at = parent.as_ref().and_then(|parent| bases.get(parent));
        }
        above.into_iter().rev().fold(String::new(), |prefix, base| join_prefix(&prefix, base))
    };
    for Registered { route, met } in routes {
        let prefix = met.receiver.as_ref().map(prefix_of).filter(|prefix| !prefix.is_empty());
        if let Some(prefix) = prefix {
            route.path = join_prefix(&prefix, &route.path).into();
        }
    }
}

/// One way in which a router is reached.
#[derive(Clone, Default)]
struct Base<'t> {
    prefix: String,
    middleware: Vec<Text<'t>>,
    guards: Vec<Guard>,
    declared_in: Option<Text<'t>>,
}

/// The mounts of the routers of this file, and the ways to each router that are known.
struct Mounts<'r, 't> {
    routes: &'r [Registered<'t>],
    /// The mounts of a router, by its name in small letters.
    of: LookupMap<Text<'t>, Vec<usize>>,
    /// Nothing beside a router as long as its ways are being worked out.
    ways: LookupMap<Text<'t>, Option<Rc<Vec<Base<'t>>>>>,
}

/// The ways to one router that are followed. Thirty routers in a row, each mounted twice on the next, are a billion ways.
const MAX_WAYS: usize = 4096;

/// A router whose ways are being worked out, and how many of its mounts are done.
struct Open<'t> {
    router: Text<'t>,
    done: usize,
    ways: Vec<Base<'t>>,
}

impl<'t> Mounts<'_, 't> {
    /// The ways to a router. A mount before `passed` stands for its path alone: on what it was called is no longer asked.
    fn ways_to(&mut self, router: &Text<'t>, passed: usize) -> Rc<Vec<Base<'t>>> {
        let unmounted = || Rc::new(vec![Base::default()]);
        self.ways.insert(router.clone(), None);
        let mut open = vec![Open { router: router.clone(), done: 0, ways: Vec::new() }];
        while let Some(last) = open.last_mut() {
            let mounts = self.of.get(&last.router).map_or(&[][..], Vec::as_slice);
            let Some(at) = mounts.get(last.done) else {
                let Some(Open { router, ways, .. }) = open.pop() else { break };
                self.ways.insert(router, Some(Rc::new(ways)));
                continue;
            };
            let Registered { route: mount, met } = &self.routes[*at];
            let is_known = *at >= passed;
            let parent = met.receiver.clone().filter(|_| is_known).unwrap_or_default();
            let bases = match self.ways.get(&parent) {
                Some(Some(ways)) => ways.clone(),
                // A circle.
                Some(None) => unmounted(),
                None if !self.of.contains_key(&parent) => unmounted(),
                None => {
                    self.ways.insert(parent.clone(), None);
                    open.push(Open { router: parent, done: 0, ways: Vec::new() });
                    continue;
                }
            };
            let room = MAX_WAYS.saturating_sub(last.ways.len());
            last.ways.extend(bases.iter().take(room).map(|base| Base {
                prefix: join_prefix(&base.prefix, &mount.path),
                middleware: base.middleware.iter().chain(&mount.middleware).cloned().collect(),
                guards: base.guards.iter().chain(met.guards.iter().filter(|_| is_known)).cloned().collect(),
                declared_in: mount.declared_in.clone().or_else(|| base.declared_in.clone()),
            }));
            last.done += 1;
        }
        self.ways.get(router).cloned().flatten().unwrap_or_else(unmounted)
    }
}

/// `const api = Router(); api.get("/users", …); app.use("/api", api)`: the routes of `api` get the prefix and the guards of each
/// of its mounts, and the mounts go.
///
// port: src/extractors/plugins/javascript/routes/express.ts#composeLocalMounts@d0a8ebdd2356
fn compose_local_mounts(routes: Vec<Registered<'_>>) -> Vec<Registered<'_>> {
    let receivers: LookupSet<Text> = routes.iter().filter_map(|registered| registered.met.receiver.clone()).collect();
    let mut of: LookupMap<Text, Vec<usize>> = LookupMap::default();
    let mut is_mount = vec![false; routes.len()];
    for (at, Registered { route, met }) in routes.iter().enumerate().filter(|(_, registered)| registered.route.mount) {
        let Some(handler) = route.handler.as_deref().filter(|handler| is_name(handler)) else { continue };
        let router: Text = small(handler).into_owned().into();
        if receivers.contains(&router) && met.receiver.as_ref() != Some(&router) {
            is_mount[at] = true;
            of.entry(router).or_default().push(at);
        }
    }
    if of.is_empty() {
        return routes;
    }
    let mut mounts = Mounts { routes: &routes, of, ways: LookupMap::default() };
    let mut composed = Vec::with_capacity(routes.len());
    for (at, registered) in routes.iter().enumerate().filter(|(at, _)| !is_mount[*at]) {
        let Some(receiver) = registered.met.receiver.as_ref().filter(|receiver| mounts.of.contains_key(*receiver)) else {
            composed.push(registered.clone());
            continue;
        };
        let known = mounts.ways.get(receiver).cloned().flatten();
        for base in known.unwrap_or_else(|| mounts.ways_to(receiver, at)).iter() {
            let Registered { mut route, mut met } = registered.clone();
            route.path = join_prefix(&base.prefix, &route.path).into();
            route.middleware.splice(0..0, base.middleware.iter().cloned());
            if route.declared_in.is_none() && base.declared_in.is_some() {
                route.declared_in.clone_from(&base.declared_in);
                met.set("declaredIn");
            }
            met.mount_guards.splice(0..0, base.guards.iter().cloned());
            composed.push(Registered { route, met });
        }
    }
    composed
}
