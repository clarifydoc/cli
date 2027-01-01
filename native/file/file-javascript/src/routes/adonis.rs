//! The routes of AdonisJS that no single call says: what is chained behind a route, a group or a resource.
//!
//! ```text
//! router.group(() => { router.get("/clubs", list).as("clubs") }).prefix("/league").use(middleware.auth())
//! router.resource("clubs", ClubsController).apiOnly()
//! ```
//!
//! A verb is read as in Express. What stands behind a group belongs to every route inside it, and a resource is the seven routes
//! of a controller.

use file_core::docs::one_spaced;
use file_tree::Node;
use js_regex::{dynamic, js_regex};
use model::trim;

use super::express::{adopt, guard_of, join_prefix, receiver_name};
use super::options::{string_value, strings_in};
use crate::index::Index;
use crate::records::{RequestParam, Route, Text};
use crate::shared::node_helpers::given;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/routes/adonis.ts#mayDeclareAdonisRoutes@a1ba70fd0a5f
pub fn may_declare_adonis_routes(text: &str) -> bool {
    js_regex!(r"adonis", "i").test(text) && js_regex!(r"\.(?:group|resource|shallowResource)\s*\(|\)\s*\.\s*(?:use|middleware|where|as)\s*\(").test(text)
}

/// What a chain begins with.
#[derive(Clone, Copy, PartialEq)]
enum Root {
    Verb,
    Group,
    Resource,
}

/// The call that a chain begins with, and what is called behind it.
struct Chain<'t> {
    call: Node<'t>,
    root: Root,
    steps: Vec<Step<'t>>,
}

struct Step<'t> {
    name: &'t str,
    given: Vec<Node<'t>>,
}

/// A route of a resource: the name of the action, its methods, what its path ends with, and whether an API has it.
struct Action {
    name: &'static str,
    methods: &'static [&'static str],
    end: &'static str,
    is_api: bool,
}

/// In the order of AdonisJS.
///
// port: src/extractors/plugins/javascript/routes/adonis.ts#RESOURCE_ACTIONS@69c7b655e3b7
const ACTIONS: [Action; 7] = [
    Action { name: "index", methods: &["GET"], end: "", is_api: true },
    Action { name: "create", methods: &["GET"], end: "/create", is_api: false },
    Action { name: "store", methods: &["POST"], end: "", is_api: true },
    Action { name: "show", methods: &["GET"], end: "/:id", is_api: true },
    Action { name: "edit", methods: &["GET"], end: "/:id/edit", is_api: false },
    Action { name: "update", methods: &["PUT", "PATCH"], end: "/:id", is_api: true },
    Action { name: "destroy", methods: &["DELETE"], end: "/:id", is_api: true },
];

// port: src/extractors/plugins/javascript/routes/adonis.ts#VERBS@b54a7d9055fd
// port: src/extractors/plugins/javascript/routes/adonis.ts#ROOTS@7e6e27237574
fn root_of(name: &str) -> Option<Root> {
    Some(match name {
        "get" | "post" | "put" | "patch" | "delete" | "any" | "route" => Root::Verb,
        "group" => Root::Group,
        "resource" | "shallowResource" => Root::Resource,
        _ => return None,
    })
}

/// The chain that a call ends.
///
// port: src/extractors/plugins/javascript/routes/adonis.ts#chainOf@87258eee8e91
fn chain_of(end: Node<'_>) -> Option<Chain<'_>> {
    let (k, f) = (kinds(), fields());
    let mut steps = Vec::new();
    let mut call = end;
    loop {
        let member = call.child_of(f.function, k.member_expression)?;
        let name = member.text_of(f.property).unwrap_or_default();
        let object = member.child(f.object);
        let next = object.filter(|object| object.is(k.call_expression));
        if let Some(root) = root_of(name).filter(|_| next.is_none()) {
            receiver_name(member).filter(|receiver| !receiver.is_empty())?;
            steps.reverse();
            return Some(Chain { call, root, steps });
        }
        steps.push(Step { name, given: given(call).collect() });
        call = next?;
    }
}

/// Puts what the chains of the file say into the routes that were read, and adds those of its resources.
///
// port: src/extractors/plugins/javascript/routes/adonis.ts#extractAdonisChains@92857ab07c15
pub fn extract_adonis_chains<'t>(index: &Index<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let is_last = |call: &Node<'t>| call.parent().is_none_or(|parent| !parent.is(k.member_expression) || parent.child(f.object) != Some(*call));
    let chains = index.of(k.call_expression).filter(is_last).filter_map(chain_of);
    let chains: Vec<Chain> = chains.filter(|chain| chain.root != Root::Verb || !chain.steps.is_empty()).collect();

    // The resources first, as a group around one belongs to its routes too.
    let mut targets: Vec<Vec<usize>> = Vec::with_capacity(chains.len());
    for chain in &chains {
        let line = index.line(chain.call);
        targets.push(match chain.root {
            Root::Group => Vec::new(),
            Root::Resource => add_resource(index, chain, routes),
            Root::Verb => places_in(routes, line, line),
        });
    }
    for (chain, targets) in chains.iter().zip(&mut targets) {
        let is_function = |given: &Node| given.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function]);
        if let Some(inside) = given(chain.call).find(is_function).filter(|_| chain.root == Root::Group) {
            *targets = places_in(routes, index.line(inside), index.end_line(inside));
        }
    }
    // The smallest group first: its prefix stands behind that of the group around it.
    let mut chains: Vec<(Chain, Vec<usize>)> = chains.into_iter().zip(targets).collect();
    chains.sort_by_key(|(chain, _)| if chain.root == Root::Group { index.end_line(chain.call) - index.line(chain.call) } else { 0 });
    for (chain, targets) in &chains {
        for step in &chain.steps {
            apply(index, chain.root, step, routes, targets);
        }
    }
}

/// The routes that are written on these lines. A mount is none.
fn places_in(routes: &[Route], first: u32, last: u32) -> Vec<usize> {
    let is_inside = |route: &Route| !route.mount && (first..=last).contains(&route.line);
    routes.iter().enumerate().filter(|(_, route)| is_inside(route)).map(|(at, _)| at).collect()
}

/// Puts what is called behind a route, a group or a resource into its routes.
fn apply<'t>(index: &Index<'t>, root: Root, step: &Step<'t>, routes: &mut [Route<'t>], targets: &[usize]) {
    let text = step.given.first().and_then(|given| string_value(*given));
    let mut met = index.express().met.borrow_mut();
    match (step.name, text) {
        ("prefix", Some(prefix)) => {
            for &at in targets {
                routes[at].path = join_prefix(prefix, &routes[at].path).into();
            }
        }
        // What a path can call a parameter. `.where("(", …)` names none.
        ("where", Some(name)) if js_regex!(r"^\w+$").test(name) => {
            let Some(of) = step.given.get(1).and_then(|matcher| type_of_matcher(matcher.text())) else { return };
            let Ok(part) = dynamic(&[":", name, r"\b"].concat(), "") else { return };
            for &at in targets {
                let route = &mut routes[at];
                if !part.test(&*route.path) {
                    continue;
                }
                if route.params.is_empty() {
                    let names: Vec<String> = js_regex!(r":(\w+)", "g").match_all(&*route.path).filter_map(|found| found.get(1)).map(String::from).collect();
                    let param = |name: String| RequestParam { name: name.into(), of: None, binding: Some("route"), inferred: true };
                    route.params = names.into_iter().map(param).collect();
                    met[at].set("params");
                }
                for param in route.params.iter_mut().filter(|param| param.name == name) {
                    param.of = Some(of.into());
                }
            }
        }
        // The name of a route, that of a resource, or what the names inside a group begin with.
        ("as", Some(name)) => {
            for &at in targets {
                let old = routes[at].name.take();
                let renamed: Option<Text> = match root {
                    Root::Group => old.map(|old| if old.is_empty() { old } else { [name, ".", &old].concat().into() }),
                    Root::Resource => Some([name, ".", old.as_deref().and_then(|old| old.rsplit('.').next()).unwrap_or_default()].concat().into()),
                    Root::Verb => {
                        if old.is_none() {
                            met[at].set("name");
                        }
                        Some(name.into())
                    }
                };
                routes[at].name = renamed;
            }
        }
        ("use" | "middleware", _) => {
            let k = kinds();
            let guards: Vec<Node> =
                step.given.iter().flat_map(|given| if given.is(k.array) { given.named_children().collect() } else { vec![*given] }).collect();
            for &at in targets {
                routes[at].middleware.extend(guards.iter().map(|guard| Text::from(one_spaced(guard.text()))));
                met[at].mount_guards.extend(guards.iter().filter_map(|guard| guard_of(*guard)));
            }
        }
        _ => {}
    }
}

/// Adds the routes of `router.resource("clubs.players", PlayersController)`, and tells their places. One inside another stands
/// behind it: `/clubs/:club_id/players`.
///
// port: src/extractors/plugins/javascript/routes/adonis.ts#resourceRoutes@c8ac4d975e01
// port: src/extractors/plugins/javascript/routes/adonis.ts#stringList@5e013ad07f7c
fn add_resource<'t>(index: &Index<'t>, chain: &Chain<'t>, routes: &mut Vec<Route<'t>>) -> Vec<usize> {
    let (k, f) = (kinds(), fields());
    let first = routes.len();
    let given: Vec<Node> = given(chain.call).collect();
    let (Some(names), Some(controller)) = (given.first().and_then(|name| string_value(*name)), given.get(1)) else { return Vec::new() };
    let names: Vec<&str> = names.split('.').filter(|name| !name.is_empty()).collect();
    let Some((last, around)) = names.split_last().filter(|_| controller.is_one_of(&[k.identifier, k.member_expression])) else { return Vec::new() };
    let mut base = String::new();
    for name in around {
        base.extend(["/", name, "/:", name.strip_suffix('s').unwrap_or(name), "_id"]);
    }
    base.extend(["/", last]);
    let controller = controller.text().rsplit('.').next().unwrap_or_default();
    let step = |name: &str| chain.steps.iter().find(|step| step.name == name);
    let listed = |step: &Step<'t>, action: &str| step.given.first().is_some_and(|list| strings_in(*list).any(|name| name == action));
    let is_chosen = |action: &&Action| {
        (action.is_api || step("apiOnly").is_none())
            && step("only").is_none_or(|step| listed(step, action.name))
            && step("except").is_none_or(|step| !listed(step, action.name))
    };
    let receiver = chain.call.child(f.function).and_then(receiver_name);
    for action in ACTIONS.iter().filter(is_chosen) {
        for method in action.methods {
            let route = Route {
                path: [&base, action.end].concat().into(),
                http_method: Some((*method).into()),
                kind: "api",
                handler: Some([controller, ".", action.name].concat().into()),
                name: Some([&names.join("."), ".", action.name].concat().into()),
                line: index.line(chain.call),
                ..Route::default()
            };
            adopt(index, &route, receiver.clone());
            routes.push(route);
        }
    }
    (first..routes.len()).collect()
}

/// The type of what `where` lets through: `matchers.number()`, or a pattern of digits.
///
// port: src/extractors/plugins/javascript/routes/adonis.ts#matcherType@ac91e19cb94d
fn type_of_matcher(text: &str) -> Option<&str> {
    if let Some(named) = js_regex!(r"\bmatchers\s*\.\s*(number|uuid|slug)\s*\(").first_group(text) {
        return Some(named);
    }
    let written = js_regex!(r"\bmatch\s*:\s*(\/.+\/[a-z]*)|^(\/.+\/[a-z]*)$", "s").exec(trim(text), 0)?;
    let pattern = written.first_of(1..=2)?;
    js_regex!(r"^\/\^?(?:\\d|\[0-9\])[+*]?\$?\/[a-z]*$").test(pattern).then_some("number")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::express::{apply_router_level_guards, visit_express_route};
    use crate::testkit::with_tree;

    fn routes<R>(text: &str, ask: impl FnOnce(&[Route]) -> R) -> R {
        with_tree(text, |index| {
            let mut routes = Vec::new();
            index.tree.nodes().for_each(|node| visit_express_route(index, node, &mut routes));
            extract_adonis_chains(index, &mut routes);
            apply_router_level_guards(index, &mut routes, &mut Vec::new());
            ask(&routes)
        })
    }

    /// The method, the path, the handler and the name of each route.
    fn told(text: &str) -> Vec<String> {
        let told = |route: &Route| {
            let parts = [route.http_method.as_deref(), Some(&*route.path), route.handler.as_deref(), route.name.as_deref()];
            parts.map(|part| part.unwrap_or("-")).join(" ")
        };
        routes(text, |routes| routes.iter().map(told).collect())
    }

    #[test]
    fn a_file_may_have_chains() {
        let texts = ["// Adonis\nr.group(() => 1)", "adonis; r.get('/a', b)\n  .as('a')", "adonis; r.get('/a', b)", "r.group(() => 1)"];
        assert_eq!(texts.map(may_declare_adonis_routes), [true, true, false, false]);
    }

    #[test]
    fn a_resource_is_the_routes_of_a_controller() {
        let expected = [
            "GET /clubs Clubs.index clubs.index",
            "GET /clubs/create Clubs.create clubs.create",
            "POST /clubs Clubs.store clubs.store",
            "GET /clubs/:id Clubs.show clubs.show",
            "GET /clubs/:id/edit Clubs.edit clubs.edit",
            "PUT /clubs/:id Clubs.update clubs.update",
            "PATCH /clubs/:id Clubs.update clubs.update",
            "DELETE /clubs/:id Clubs.destroy clubs.destroy",
        ];
        assert_eq!(told("router.resource('clubs', league.Clubs);"), expected);
        assert_eq!(told("router.resource('clubs', Clubs).apiOnly().except(['update', 'destroy']);"), [expected[0], expected[2], expected[3]]);
        let inner = "router.shallowResource('clubs.cars', Cars).only(['index']).as('garage');";
        assert_eq!(told(inner), ["GET /clubs/:club_id/cars Cars.index garage.index"]);
        assert!(told("router.resource('clubs', 'Clubs');\nrouter.resource(name, Clubs);\nrouter.resource('.', Clubs);").is_empty());
    }

    #[test]
    fn what_stands_behind_a_group_belongs_to_its_routes() {
        let text = "router.group(() => {\n  router.get('/a', list).as('a').use(middleware.auth());\n  router.group(function () {\n    router.post('/b', add).as('b');\n    router.get('/c', list);\n  }).prefix('/inner').as('deep');\n}).prefix('league').as('top').middleware([requireFan, log]);\nrouter.get('/d', list);\nrouter.group(list).prefix('/no');";
        assert_eq!(told(text), ["GET league/a list top.a", "POST league/inner/b add top.deep.b", "GET league/inner/c list -", "GET /d list -"]);
        routes(text, |routes| {
            assert_eq!(routes[0].middleware, ["middleware.auth()", "requireFan", "log"]);
            assert_eq!(routes[0].auth.as_ref().unwrap().policies, ["middleware.auth", "requireFan"]);
            assert!(routes[3].middleware.is_empty() && routes[3].auth.is_none());
        });
    }

    #[test]
    fn a_part_of_a_path_has_the_type_that_it_is_matched_with() {
        let types = |matcher: &str| {
            let text = format!("router.get('/clubs/:id/:idle', list).where('id', {matcher});");
            routes(&text, |routes| routes[0].params.iter().map(|param| [&*param.name, param.of.as_deref().unwrap_or("-")].join(" ")).collect::<Vec<_>>())
        };
        for (matcher, of) in [("router.matchers.uuid()", "uuid"), ("matchers . slug ()", "slug"), ("/^\\d+$/", "number"), ("{ match: /[0-9]*/i }", "number")] {
            assert_eq!(types(matcher), [["id", of].join(" "), "idle -".into()], "{matcher}");
        }
        assert_eq!([types("/^[a-z]+$/"), types("check"), types("'(' + /\\d/")], [const { Vec::<String>::new() }; 3]);
        // A name that is no pattern leaves the routes as they are.
        assert_eq!(told("router.get('/a/:id', list).where('(', /\\d/);"), ["GET /a/:id list -"]);
    }

    #[test]
    fn a_chain_of_many_steps_is_read() {
        assert_eq!(told(&["router.get('/a', list)", &".as('b')".repeat(20_000)].concat()), ["GET /a list b"]);
    }
}
