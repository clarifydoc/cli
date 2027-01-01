//! The routes of Express, and of every server that is told of them in the same way: a verb of HTTP that is called on a router
//! with a path and a handler. Koa, Hono, Fastify, Polka and AdonisJS are written like that too.
//!
//! [`visit_express_route`] reads one call. What only the whole file says of a route, such as the prefix of its router or the
//! guards that are used before it, [`apply_router_level_guards`] adds. What the second step needs of the first is not a part of
//! the route: it stands beside it as a [`Met`].

mod chains;
mod middleware;
mod mounts;
mod paths;
mod registration;
mod router_use;
#[cfg(test)]
mod tests;

use std::borrow::Cow;
use std::cell::RefCell;

use file_core::{path_param_names, Guard};
use file_tree::Node;

use crate::block_scope::NameSet;
use crate::index::Index;
use crate::records::{RequestParam, Route, RouteFact, Text};
use crate::shared::node_helpers::{enclosing_function_node, param_names};
use crate::syntax::{fields, kinds, Steps};

pub use chains::is_hono;
pub use middleware::{composed_middleware, guard_of, is_authenticate, named_callees};
pub use paths::{is_route_path, join_prefix, regex_route_paths};
pub use registration::{handler_parameters, inline_handler_params, method_of, validated_body};

/// What a route was registered with, for the guards and the mounts of its router.
#[derive(Clone, Default)]
pub struct Met<'t> {
    /// What the verb was called on, in small letters.
    pub receiver: Option<Text<'t>>,
    pub guards: Vec<Guard>,
    params: Vec<RequestParam<'t>>,
    /// The guards of the mounts of this file that the route stands behind.
    pub mount_guards: Vec<Guard>,
    /// It has the shape of a request too, so it is a route only on what the file shows to be a router: its path is a constant, or
    /// its handler is what a call returns.
    needs_router: bool,
    /// Its router is a parameter with the type of one, or comes from a function of the project.
    router_known: bool,
    /// It is called on what reads as a client. That is a route only on a router as well.
    client_shaped: bool,
    /// Its path before the prefix of a mount was put in front.
    written_path: Option<Text<'t>>,
    path_parameter: Option<PathParameter<'t>>,
    /// The place of the call.
    call: Option<usize>,
    /// The keys that the route was given later than the others, in that order.
    pub late: Vec<&'static str>,
}

/// The parameter of a function that a route has as its path. The calls of the function give it.
#[derive(Clone)]
struct PathParameter<'t> {
    function: &'t str,
    at: usize,
    /// Whether the function is given its router too.
    has_router: bool,
}

impl Met<'_> {
    /// Notes that a key was set. One that is there already keeps its place.
    pub fn set(&mut self, key: &'static str) {
        if !self.late.contains(&key) {
            self.late.push(key);
        }
    }
}

/// A route and what it was registered with.
#[derive(Clone)]
struct Registered<'t> {
    route: Route<'t>,
    met: Met<'t>,
}

/// What is kept between the calls of a file and the reading of the whole of it.
#[derive(Default)]
pub struct Carried<'t> {
    /// Beside each route of the list, in its order.
    pub met: RefCell<Vec<Met<'t>>>,
    /// The calls that have stayed routes, as soon as that is known.
    kept: RefCell<Option<Vec<usize>>>,
}

/// Reads the call at a node, where it registers a route.
///
// port: src/extractors/plugins/javascript/routes/express.ts#visitExpressRoute@c3ec21ed4fc0
pub fn visit_express_route<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    if node.is(kinds().call_expression) {
        registration::read(index, node, &mut |Registered { route, met }| {
            routes.push(route);
            index.express().met.borrow_mut().push(met);
        });
    }
}

/// A row of a resource takes part in what the routers of the file say, like a route that was read here.
///
// port: src/extractors/plugins/javascript/routes/express.ts#adoptExpressRoute@8a98f5695e4b
pub fn adopt<'t>(index: &Index<'t>, route: &Route<'t>, receiver: Option<Text<'t>>) {
    index.express().met.borrow_mut().push(Met { receiver, params: path_parameters(&route.path), ..Met::default() });
}

/// The parts of a path that a request fills.
fn path_parameters<'t>(path: &str) -> Vec<RequestParam<'t>> {
    let names = path_param_names(path).into_iter();
    names.map(|name| RequestParam { name: name.into(), binding: Some("route"), inferred: true, ..RequestParam::default() }).collect()
}

/// Puts what the rest of the file says into the routes: the prefixes of their routers and mounts, what is used before them, and
/// who may call them.
///
// port: src/extractors/plugins/javascript/routes/express.ts#applyRouterLevelGuards@de6b7ec5cccf
pub fn apply_router_level_guards<'t>(index: &Index<'t>, routes: &mut Vec<Route<'t>>, facts: &mut Vec<RouteFact<'t>>) {
    let carried = index.express();
    let met = carried.met.take();
    let registered = std::mem::take(routes).into_iter().zip(met).map(|(route, met)| Registered { route, met }).collect();
    let registered = without_unproven(index, registered);
    *carried.kept.borrow_mut() = Some(registered.iter().filter_map(|registered| registered.met.call).collect());
    let mut registered = mounts::compose(index, registered, facts);
    if !registered.is_empty() {
        router_use::apply(index, &mut registered);
    }
    routes.extend(registered.into_iter().map(|Registered { mut route, met }| {
        route.order = met.late.into_iter().map(|key| (key, "responses")).collect();
        route
    }));
}

/// The places of the calls that are kept as routes. The routes of a file with tests are not read: there a call is one only on
/// what is proven to be a router, as a request has its shape.
///
// port: src/extractors/plugins/javascript/routes/express.ts#unprovenRegistrations@8b73674a22e4
pub fn kept_calls(index: &Index) -> Vec<usize> {
    if let Some(kept) = &*index.express().kept.borrow() {
        return kept.clone();
    }
    let mut registered: Vec<Registered> = Vec::new();
    for call in index.of(kinds().call_expression) {
        registration::read(index, call, &mut |route| registered.push(route));
    }
    let receivers = registered.iter().filter_map(|registered| registered.met.receiver.as_deref());
    let (mut seen, mut twice) = (NameSet::default(), NameSet::default());
    for receiver in receivers {
        if !seen.insert(receiver) {
            twice.insert(receiver);
        }
    }
    let is_unproven = |met: &Met| {
        let Some(receiver) = met.receiver.as_deref().filter(|_| !met.router_known) else { return false };
        let head = receiver.split(['.', '[']).next().unwrap_or_default();
        !index.made_routers().has(receiver)
            && !twice.contains(receiver)
            && !super::verb_shapes::is_server_router(head)
            && !super::verb_shapes::is_named_router(head)
    };
    let unproven: Vec<usize> = registered.iter().filter(|registered| is_unproven(&registered.met)).filter_map(|registered| registered.met.call).collect();
    let kept = without_unproven(index, registered).into_iter().filter_map(|registered| registered.met.call);
    // The places are in the order of the text.
    kept.filter(|call| unproven.binary_search(call).is_err()).collect()
}

/// The routes without those that have the shape of a request and stand on nothing that the file shows to be a router: one that
/// is made as a router, or one that registers a route with a written path.
///
// port: src/extractors/plugins/javascript/routes/express.ts#dropUnprovenConstantRoutes@237bfbe20a94
fn without_unproven<'t>(index: &Index<'t>, mut routes: Vec<Registered<'t>>) -> Vec<Registered<'t>> {
    let is_doubtful = |met: &Met| met.needs_router || met.client_shaped;
    if routes.iter().any(|registered| is_doubtful(&registered.met)) {
        let mut proven: lookup::LookupSet<Text> = lookup::LookupSet::default();
        for registered in routes.iter().filter(|registered| !is_doubtful(&registered.met)) {
            registered.met.receiver.iter().for_each(|receiver| _ = proven.insert(receiver.clone()));
        }
        routes.retain(|Registered { met, .. }| {
            let is_router = || met.receiver.as_ref().is_some_and(|receiver| proven.contains(receiver) || index.made_routers().has(receiver));
            let is_given = met.router_known || met.path_parameter.as_ref().is_some_and(|parameter| parameter.has_router);
            (!met.client_shaped || is_router()) && (!met.needs_router || is_given || is_router())
        });
    }
    routes
}

/// What a member is called on, in small letters. Of `req.app.get(…)` that is `app`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#receiverName@a2de8a8f6839
pub fn receiver_name<'t>(member: Node<'t>) -> Option<Text<'t>> {
    let object = member.child(fields().object)?;
    if object.is(kinds().identifier) {
        return Some(small(object.text()));
    }
    object.text_of(fields().property).filter(|_| object.is(kinds().member_expression)).map(small)
}

pub fn small(text: &str) -> Cow<'_, str> {
    let is_small = text.bytes().all(|byte| byte.is_ascii() && !byte.is_ascii_uppercase());
    if is_small {
        text.into()
    } else {
        text.to_lowercase().into()
    }
}

/// Whether a function has a parameter of this name with the type of a router: `function registerClubs(router: Router)`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#typedRouterParam@d70cadbfc59d
fn is_typed_router<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> bool {
    let f = fields();
    let list = enclosing_function_node(index, call).and_then(|function| function.child(f.parameters));
    let is_router = |written: &str| js_regex::js_regex!(r"^\??\s*:\s*(?:express\.)?I?Router$").test(written);
    list.is_some_and(|list| list.named_children().any(|given| given.text_of(f.pattern) == Some(name) && given.text_of(f.type_name).is_some_and(is_router)))
}

/// Whether a function of the project hands over what is called: `const router = kit.init("player"); …; return router`, or the
/// parameter of a function that is given to such a call. `kit` comes from a file beside this one, which loads Express.
///
// port: src/extractors/plugins/javascript/routes/express.ts#heldFromImportedCall@70586fa190da
fn is_held_from_import<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(function) = enclosing_function_node(index, call).filter(|_| *index.reads_as_express()) else { return false };
    let is_imported_call = |call: Node<'t>| {
        let Some(callee) = call.child(f.function).filter(|_| call.is(k.call_expression)) else { return false };
        let head = if callee.is(k.member_expression) { callee.child(f.object) } else { Some(callee) };
        head.is_some_and(|head| head.is(k.identifier) && index.relative_bindings().names.contains(head.text()))
    };
    if let Some(arguments) = function.parent().filter(|holder| holder.is(k.arguments) && super::verb_shapes::is_function_value(function)) {
        return param_names(index, function).iter().any(|parameter| parameter == name) && arguments.parent().is_some_and(is_imported_call);
    }
    let held = index.held_routers().of(function, || {
        let is_own = |node: &Node<'t>| enclosing_function_node(index, *node).is_some_and(|around| around == function);
        let returns = index.below(function, k.return_statement).filter(is_own);
        let returned: NameSet = returns.filter_map(|statement| statement.named_child(0)).filter(|value| value.is(k.identifier)).map(Node::text).collect();
        let mut held = NameSet::default();
        for declarator in index.below(function, k.variable_declarator).filter(is_own) {
            let name = declarator.text_of(f.name).filter(|name| returned.contains(*name));
            if let Some(name) = name.filter(|_| declarator.child(f.value).is_some_and(is_imported_call)) {
                held.insert(name);
            }
        }
        held
    });
    held.contains(name)
}
