//! Fastify and hapi: routes that are declared as objects, and plugins that are registered with a prefix.
//!
//! ```text
//! fastify.route({ method: "GET", url: "/clubs", handler: listClubs });
//! fastify.register(clubRoutes, { prefix: "/api" });                       // Fastify
//! server.register({ plugin: clubRoutes, routes: { prefix: "/api" } });    // hapi
//! ```
//!
//! A plugin that is a function of this file serves its routes below the prefix. One of another file is a mount, which the project
//! follows by its name or by its module. `fastify.get("/clubs", …)` is read as a route of Express is.

use file_core::docs::one_spaced;
use file_core::Guard;
use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use super::express::{guard_of, handler_parameters, inline_handler_params, is_route_path, join_prefix, named_callees, receiver_name, validated_body};
use super::options::{option, string_value, strings_in};
use super::verb_shapes::is_no_router_or_client;
use crate::imports_exports::source_of_require;
use crate::index::Index;
use crate::records::{Lines, RequestParam, Route, Text};
use crate::responses::responses_of;
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::{declares_variables, first_given, given, is_function_expression};
use crate::shared::route_metadata::{apply_route_meta, filter_of};
use crate::syntax::{fields, kinds, Steps};

/// The lines of a plugin that are served below a prefix.
pub struct PrefixScope<'t> {
    pub lines: Lines,
    pub prefix: Text<'t>,
}

// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#mayDeclareRouteObjects@d0730ce944d5
pub fn may_declare_route_objects(text: &str) -> bool {
    js_regex!(r"\.route\s*\(\s*[[{]").test(text)
}

// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#mayRegisterPlugins@5780e092429f
pub fn may_register_plugins(text: &str) -> bool {
    text.contains(".register(") && text.contains("prefix")
}

/// `x.route({ … })` and `x.route([{ … }, …])`, where `x` is no client.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#visitRouteObjects@574551166238
pub fn visit_route_objects<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.call_expression) {
        return;
    }
    let Some(member) = node.child_of(f.function, k.member_expression).filter(|member| member.text_of(f.property) == Some("route")) else { return };
    if receiver_name(member).is_some_and(|receiver| is_no_router_or_client(&receiver)) {
        return;
    }
    let Some(given) = first_given(node) else { return };
    if given.is(k.object) {
        routes_of_object(index, given, routes);
    } else if given.is(k.array) {
        given.named_children().filter(|item| item.is(k.object)).for_each(|item| routes_of_object(index, item, routes));
    }
}

/// `{ method, url, handler, preHandler }`, and in hapi `{ method, path, options: { handler, auth } }`: a route for each method.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#routesOfObject@12b877394339
fn routes_of_object<'t>(index: &Index<'t>, object: Node<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let options = ["options", "config"].into_iter().filter_map(|key| option(object, key)).find(|options| options.is(k.object));
    let here_or_in_options = |key: &str| option(object, key).or_else(|| option(options?, key));

    let path = ["url", "path"].into_iter().find_map(|key| option(object, key).and_then(string_value));
    let Some(path) = path.filter(|path| is_route_path(path)) else { return };
    let methods = methods_of(option(object, "method"));
    let Some(given) = here_or_in_options("handler").filter(|_| !methods.is_empty()) else { return };
    let function = Some(given).filter(|given| is_function_expression(*given));
    let handler = Some(given.text()).filter(|name| given.is_one_of(&[k.identifier, k.member_expression]) && !name.is_empty());
    if function.is_none() && handler.is_none() {
        return;
    }

    // What runs before the handler.
    let mut before: Vec<Node> = Vec::new();
    for hook in ["onRequest", "preValidation", "preHandler"].into_iter().filter_map(here_or_in_options) {
        if hook.is(k.array) {
            before.extend(hook.named_children());
        } else {
            before.push(hook);
        }
    }
    before.retain(|step| step.is_one_of(&[k.identifier, k.member_expression, k.call_expression]));
    let mut guards: Vec<Guard> = before.iter().filter_map(|step| guard_of(*step)).collect();
    guards.extend(here_or_in_options("auth").and_then(hapi_auth));
    let middleware: Vec<Text> = before.iter().map(|step| one_spaced(step.text())).collect();
    let is_guard = |step: &Text| guards.iter().any(|guard| guard.text == *step);
    let filters = middleware.iter().filter(|step| !is_guard(step)).filter_map(|step| filter_of(Guard::of(&**step), false)).collect();

    let mut params = function.map(|function| inline_handler_params(path, function, &[])).unwrap_or_default();
    if let Some(schema) = validated_body(object).or_else(|| validated_body(options?)) {
        params.retain(|param| param.binding != Some("body"));
        params.insert(0, RequestParam { name: "body".into(), of: Some(schema.into()), binding: Some("body"), inferred: true });
    }
    let route = Route {
        path: path.into(),
        kind: "api",
        handler: handler.filter(|_| function.is_none()).map(Text::from),
        calls: function.map(|function| collect_call_names(index, function)).unwrap_or_default(),
        middleware,
        line: index.line(object),
        responses: function.map(|function| responses_of(index, &handler_parameters(function), function.child(f.body))).unwrap_or_default(),
        middleware_calls: named_callees(&before),
        params,
        filters,
        ..Route::default()
    };
    let route = apply_route_meta(route, Vec::new(), guards);
    routes.extend(methods.into_iter().map(|method| Route { http_method: Some(method.into()), ..route.clone() }));
}

/// `'GET'`, `['PUT', 'PATCH']`, and `'*'` for any. None where one of them is not written.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#methodsOf@d6606bfd5864
fn methods_of(node: Option<Node>) -> Vec<String> {
    let Some(node) = node else { return Vec::new() };
    let written: Option<Vec<&str>> =
        if node.is(kinds().array) { node.named_children().map(string_value).collect() } else { string_value(node).map(|one| vec![one]) };
    let mut methods: Vec<String> = Vec::new();
    for method in written.unwrap_or_default() {
        let method = if method == "*" { "ALL".to_string() } else { method.to_uppercase() };
        if !methods.contains(&method) {
            methods.push(method);
        }
    }
    methods
}

/// Who may call a route of hapi: `auth: 'jwt'`, `auth: { strategy: 'jwt', scope: ['coach'] }`, or `auth: false` for everyone.
/// Where signing in is only tried, nothing is said.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#hapiAuth@eb7ce378e5e8
fn hapi_auth(node: Node) -> Option<Guard> {
    let guard = Guard::of(["auth: ", &one_spaced(node.text())].concat());
    if node.is(kinds().false_word) {
        return Some(Guard { anonymous: true, ..guard });
    }
    if let Some(scheme) = string_value(node).filter(|scheme| !scheme.is_empty()) {
        return Some(Guard { schemes: vec![scheme.to_string()], ..guard });
    }
    if !node.is(kinds().object) || option(node, "mode").is_some_and(|mode| string_value(mode) != Some("required")) {
        return None;
    }
    let texts = |key: &str| {
        let value = option(node, key);
        let texts = value.into_iter().flat_map(|value| strings_in(value).chain(string_value(value)));
        texts.filter(|text| !text.is_empty()).map(str::to_string)
    };
    Some(Guard { schemes: texts("strategy").chain(texts("strategies")).collect(), roles: texts("scope").collect(), ..guard })
}

/// The plugins that are registered with a prefix. One of this file gives the lines it stands on, one of another file a mount.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#collectPluginPrefixes@ad25fe844557
pub fn collect_plugin_prefixes<'t>(index: &Index<'t>, mounts: &mut Vec<Route<'t>>) -> Vec<PrefixScope<'t>> {
    let (k, f) = (kinds(), fields());
    let mut scopes = Vec::new();
    let mut declared = None;
    for call in index.of(k.call_expression) {
        if call.child_of(f.function, k.member_expression).and_then(|member| member.text_of(f.property)) != Some("register") {
            continue;
        }
        for (plugin, prefix) in registered(call) {
            if !is_route_path(&prefix) {
                continue;
            }
            let module = source_of_require(plugin);
            let lines = if is_function_expression(plugin) {
                Some(lines_of(index, plugin))
            } else if module.is_none() && plugin.is(k.identifier) {
                declared.get_or_insert_with(|| declared_functions(index)).get(plugin.text()).copied()
            } else {
                None
            };
            if let Some(lines) = lines {
                scopes.push(PrefixScope { lines, prefix });
            } else if module.is_some() || plugin.is(k.identifier) {
                let (handler, mount_module) = (Some(plugin.text().into()), module.map(Text::from));
                mounts.push(Route { path: prefix, kind: "api", handler, line: index.line(call), mount: true, mount_module, ..Route::default() });
            }
        }
    }
    scopes
}

fn lines_of(index: &Index, node: Node) -> Lines {
    Lines { line: index.line(node), end_line: index.end_line(node) }
}

/// The functions at the top of the file by name.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#declaredFunctions@085b5976f8f3
fn declared_functions<'t>(index: &Index<'t>) -> LookupMap<&'t str, Lines> {
    let (k, f) = (kinds(), fields());
    let mut functions = LookupMap::default();
    for statement in index.tree.root().named_children() {
        // Unlike `declared_by`, what an `export` without a declaration gives counts too.
        let declaration = if statement.is(k.export_statement) { statement.child(f.declaration).or_else(|| statement.named_child(0)) } else { Some(statement) };
        let Some(declaration) = declaration else { continue };
        if declaration.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
            if let Some(name) = declaration.text_of(f.name) {
                functions.insert(name, lines_of(index, declaration));
            }
        } else if declares_variables(declaration) {
            for declarator in declaration.named_children() {
                let function = declarator.child(f.value).filter(|value| is_function_expression(*value));
                if let (Some(name), Some(function)) = (declarator.child_of(f.name, k.identifier), function) {
                    functions.insert(name.text(), lines_of(index, function));
                }
            }
        }
    }
    functions
}

/// What one `register(…)` registers, each with its prefix.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#registrations@e1690aa4dac2
fn registered<'t>(call: Node<'t>) -> Vec<(Node<'t>, Text<'t>)> {
    let k = kinds();
    let mut given = given(call);
    let Some(first) = given.next() else { return Vec::new() };
    let outer = given.next().and_then(prefix_in);
    let plugins = if first.is(k.array) { first.named_children().collect() } else { vec![first] };
    let with_prefix = plugins.into_iter().filter_map(|plugin| {
        if plugin.is(k.object) {
            Some((option(plugin, "plugin")?, prefix_in(plugin).or_else(|| outer.clone())?))
        } else {
            Some((plugin, outer.clone()?))
        }
    });
    with_prefix.filter(|(_, prefix)| !prefix.is_empty()).collect()
}

/// The prefix in `{ prefix }` or `{ routes: { prefix } }`. Fastify puts the first `/` before one that is written without it.
fn prefix_in<'t>(options: Node<'t>) -> Option<Text<'t>> {
    let object = |node: Node<'t>| Some(node).filter(|node| node.is(kinds().object));
    let written = |options: Node<'t>| option(options, "prefix").and_then(string_value);
    let options = object(options)?;
    let prefix = written(options).or_else(|| written(object(option(options, "routes")?)?))?;
    Some(if prefix.is_empty() || prefix.starts_with('/') { prefix.into() } else { ["/", prefix].concat().into() })
}

/// Puts the prefixes of the plugins around a route before its path, the outermost one first. A plugin that is registered twice
/// serves its routes below both of its prefixes.
///
// port: src/extractors/plugins/javascript/routes/fastify-hapi.ts#applyPrefixScopes@2ed5621b846e
pub fn apply_prefix_scopes<'t>(scopes: &[PrefixScope<'t>], routes: &mut Vec<Route<'t>>) {
    let mut plugins: Vec<(Lines, Vec<&str>)> = Vec::new();
    for scope in scopes {
        match plugins.iter_mut().find(|(lines, _)| *lines == scope.lines) {
            Some((_, prefixes)) => prefixes.push(&scope.prefix),
            None => plugins.push((scope.lines, vec![&scope.prefix])),
        }
    }
    if plugins.is_empty() {
        return;
    }
    plugins.sort_by_key(|(lines, _)| (lines.line, std::cmp::Reverse(lines.end_line)));
    for route in std::mem::take(routes) {
        let mut prefixes = vec![String::new()];
        for (_, own) in plugins.iter().filter(|(lines, _)| lines.line <= route.line && route.line <= lines.end_line) {
            prefixes = prefixes.iter().flat_map(|outer| own.iter().map(|prefix| join_prefix(outer, prefix))).collect();
        }
        if prefixes == [""] {
            routes.push(route);
        } else {
            routes.extend(prefixes.iter().map(|prefix| Route { path: join_prefix(prefix, &route.path).into(), ..route.clone() }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn objects<R>(text: &str, ask: impl FnOnce(&[Route]) -> R) -> R {
        with_tree(text, |index| {
            assert!(may_declare_route_objects(text));
            let mut routes = Vec::new();
            index.tree.nodes().for_each(|node| visit_route_objects(index, node, &mut routes));
            ask(&routes)
        })
    }

    #[test]
    fn an_object_is_a_route_for_each_method() {
        let text = "app.route({ method: ['put', 'PATCH', 'put'], url: '/clubs/:id', handler: club.save });\nserver.route([{ method: '*', path: '/fans', options: { handler: (request) => list() } }, { method: 'GET', path: 'no', handler: list }]);\nclient.route({ method: 'GET', url: '/no', handler: list });\napp.route({ method: GET, url: '/no', handler: list });\napp.route({ method: 'GET', url: '/no', handler: 'list' });\napp.route({ method: 'GET', url: '/no' });";
        objects(text, |routes| {
            let told = |route: &Route| {
                (
                    route.http_method.clone().unwrap().into_owned(),
                    route.path.to_string(),
                    route.handler.clone().map(Text::into_owned),
                    route.calls.len(),
                    route.line,
                )
            };
            let save = Some("club.save".to_string());
            let expected = [
                ("PUT".into(), "/clubs/:id".into(), save.clone(), 0, 1),
                ("PATCH".into(), "/clubs/:id".into(), save, 0, 1),
                ("ALL".into(), "/fans".into(), None, 1, 2),
            ];
            assert_eq!(routes.iter().map(told).collect::<Vec<_>>(), expected);
        });
    }

    #[test]
    fn what_runs_before_the_handler_guards_and_filters() {
        let text = "app.route({ method: 'POST', url: '/clubs', schema: { body: Club }, preHandler: [app.requireCoach, rateLimit(5), () => 1], onRequest: log, handler: save, config: { auth: 'jwt' } });";
        objects(text, |routes| {
            let route = &routes[0];
            assert_eq!(route.middleware, ["log", "app.requireCoach", "rateLimit(5)", "app.requireCoach", "auth: 'jwt'"]);
            assert_eq!(route.middleware_calls, ["log", "app.requireCoach", "rateLimit"]);
            let auth = route.auth.as_ref().unwrap();
            assert_eq!((auth.policies.join(" "), auth.schemes.join(" "), auth.anonymous), ("app.requireCoach".into(), "jwt".into(), false));
            assert_eq!(route.filters.iter().map(|filter| &*filter.text).collect::<Vec<_>>(), ["rateLimit(5)"]);
            assert_eq!(route.params.iter().map(|param| (&*param.name, param.of.as_deref())).collect::<Vec<_>>(), [("body", Some("Club"))]);
        });
    }

    #[test]
    fn hapi_says_who_may_call() {
        let auth = |written: &str| {
            objects(&format!("s.route({{ method: 'GET', path: '/', handler: list, auth: {written} }})"), |routes| {
                routes[0].auth.as_ref().map(|auth| (auth.schemes.join(" "), auth.roles.join(" "), auth.anonymous))
            })
        };
        assert_eq!(auth("false"), Some((String::new(), String::new(), true)));
        let written = "{ mode: 'required', strategies: ['jwt', key], strategy: 'cup', scope: 'coach' }";
        assert_eq!(auth(written), Some(("cup jwt".into(), "coach".into(), false)));
        assert_eq!([auth("{ mode: 'try', strategy: 'jwt' }"), auth("jwt"), auth("''")], [None, None, None]);
    }

    #[test]
    fn a_plugin_serves_its_routes_below_its_prefix() {
        let text = "app.register(clubs, { prefix: 'api' });\napp.register(clubs, { prefix: '/v2' });\nasync function clubs(app) {\n  app.register((app) => {\n    one;\n  }, { prefix: '/fans/' });\n}\napp.register(require('./kit'), { prefix: '/kit' });\nserver.register([{ plugin: cups, routes: { prefix: '/cups' } }, { plugin: goals }, make()], { prefix: '/all' });\napp.register(none, { prefix: '' });\napp.register(none);";
        assert!(may_register_plugins(text));
        with_tree(text, |index| {
            let mut mounts = Vec::new();
            let scopes = collect_plugin_prefixes(index, &mut mounts);
            let told: Vec<_> = mounts.iter().map(|mount| (&*mount.path, mount.handler.as_deref().unwrap(), mount.mount_module.as_deref())).collect();
            assert_eq!(told, [("/kit", "require('./kit')", Some("./kit")), ("/cups", "cups", None), ("/all", "goals", None)]);
            let mut routes = [("/list", 5), ("/", 5), ("/out", 8)].map(|(path, line)| Route { path: path.into(), line, ..Route::default() }).to_vec();
            apply_prefix_scopes(&scopes, &mut routes);
            assert_eq!(routes.iter().map(|route| &*route.path).collect::<Vec<_>>(), ["/api/fans/list", "/v2/fans/list", "/api/fans", "/v2/fans", "/out"]);
        });
    }
}
