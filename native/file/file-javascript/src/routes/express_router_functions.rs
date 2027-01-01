//! Functions that register routes on a router they are given.
//!
//! ```text
//! function mountClubs(router) { router.get("/list", listClubs); }
//! const clubs = express.Router();
//! mountClubs(clubs);
//! app.use("/clubs", clubs);          // GET /clubs/list
//! ```
//!
//! A route on such a parameter belongs to its function. Each call that gives a router to a function is told of here with the
//! prefix and the guards that the router has there, and the project puts the two together.

use file_core::Guard;
use lookup::{LookupMap, LookupSet};
use model::Writer;

use super::express::{is_authenticate, method_of, small};
use super::path_helpers::{enclosing_function, is_no_helper, is_router_argument, passes_a_router};
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{Json, Route, RouteFact, Text};
use crate::syntax::{fields, kinds, Steps};

/// Where a router of this file is mounted.
struct Mount<'r, 't> {
    route: &'r Route<'t>,
    guards: &'r [Guard],
}

/// Tells of the calls that hand on a router. `mounts` are the mounts that are left, each with its own guards.
///
// port: src/extractors/plugins/javascript/routes/express-router-functions.ts#collectRouterCalls@b8d18580092e
pub fn collect_router_calls<'r, 't: 'r>(index: &Index<'t>, mounts: impl Iterator<Item = (&'r Route<'t>, &'r [Guard])>, facts: &mut Vec<RouteFact<'t>>) {
    let (k, f) = (kinds(), fields());
    let mut mounted: LookupMap<&str, Vec<Mount>> = LookupMap::default();
    for (route, guards) in mounts.filter(|(route, _)| route.mount_module.is_none()) {
        if let Some(router) = route.handler.as_deref().filter(|handler| is_name(handler)) {
            mounted.entry(router).or_default().push(Mount { route, guards });
        }
    }
    if mounted.is_empty() && !passes_a_router(index.text) {
        return;
    }
    let made = index.made_routers();
    let mut own: Vec<(&str, RouteFact)> = Vec::new();
    let mut at_root: Vec<(&str, RouteFact)> = Vec::new();
    for call in index.of(k.call_expression) {
        let Some(function) = call.child(f.function) else { continue };
        let name = if function.is(k.member_expression) {
            function.child_of(f.object, k.identifier).and_then(|_| function.text_of(f.property))
        } else {
            function.is(k.identifier).then(|| function.text())
        };
        if !name.is_some_and(|name| !name.is_empty() && !is_no_helper(name) && method_of(&small(name)).is_none()) {
            continue;
        }
        let given: Vec<&str> = call
            .child(f.arguments)
            .into_iter()
            .flat_map(|list| list.named_children())
            .filter(|given| given.is(k.identifier))
            .map(|given| given.text())
            .collect();
        if !given.iter().any(|given| mounted.contains_key(given) || made.has_app(given) || is_router_argument(given)) {
            continue;
        }
        let around = enclosing_function(index, call);
        let callee = function.text();
        let told = |data: String, owner: Option<Text<'t>>| (callee, RouteFact { kind: "router-call", line: index.line(call), owner, data: Json(data) });
        for given in given {
            if let Some(around) = around.as_ref().filter(|around| around.has_parameter(given)) {
                if is_router_argument(given) {
                    own.push(told(data_of(callee, true, "", &[], None), Some(around.name.into())));
                }
            } else if let Some(mounts) = mounted.get(given) {
                for Mount { route, guards } in mounts {
                    own.push(told(data_of(callee, false, &route.path, guards, Some((given, route.line))), None));
                }
            } else if made.has_app(given) {
                at_root.push(told(data_of(callee, false, "", &[], None), None));
            }
        }
    }
    // An application says something only beside a router that the same function is given: alone the paths stay as they are.
    let beside: LookupSet<&str> = own.iter().map(|(callee, _)| *callee).collect();
    at_root.retain(|(callee, _)| beside.contains(callee));
    facts.extend(own.into_iter().chain(at_root).map(|(_, fact)| fact));
}

fn data_of(callee: &str, is_relative: bool, prefix: &str, guards: &[Guard], mounted: Option<(&str, u32)>) -> String {
    Writer::text_of(|out| {
        out.object(|out| {
            out.key("callee").text(callee);
            out.key("relative").boolean(is_relative);
            out.key("guards").list(guards, |out, guard| {
                out.object(|out| write_guard(out, guard));
            });
            out.key("prefix").text(prefix);
            if let Some((router, line)) = mounted {
                out.key("mounted").object(|out| {
                    out.key("router").text(router);
                    out.key("line").whole(line.into());
                });
            }
        });
    })
}

/// A guard as it was read. One that signs in says both of its lists, also an empty one.
fn write_guard(out: &mut Writer, guard: &Guard) {
    let signs_in = !guard.schemes.is_empty() || (guard.text.ends_with(')') && guard.policies.first().is_some_and(|callee| is_authenticate(callee)));
    out.key("text").text(&guard.text);
    for (key, texts, is_there) in [("schemes", &guard.schemes, signs_in), ("roles", &guard.roles, false), ("policies", &guard.policies, signs_in)] {
        if is_there || !texts.is_empty() {
            out.key(key).list(texts, |out, text| out.text(text));
        }
    }
}
