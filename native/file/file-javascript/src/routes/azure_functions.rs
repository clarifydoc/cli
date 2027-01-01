//! Functions of Azure that answer a request: `app.http("getCar", { methods: ["GET"], route: "cars/{id}", handler })`.
//!
//! Without a path a function is served at its name, and without a method at each. `host.json` has the prefix of all of them.

use file_tree::Node;
use js_regex::js_regex;
use model::trim;

use super::express::{handler_parameters, inline_handler_params};
use super::options::{option, string_value, strings_in};
use super::verb_shapes::is_function_value;
use crate::index::Index;
use crate::records::{Auth, Route, Text};
use crate::responses::responses_of;
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::given;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/routes/azure-functions.ts#mayDeclareAzureFunctions@d7bfb8d337c1
pub fn may_declare_azure_functions(text: &str) -> bool {
    text.contains("@azure/functions") && text.contains(".http(")
}

// port: src/extractors/plugins/javascript/routes/azure-functions.ts#visitAzureFunction@b6a48754e2d5
pub fn visit_azure_function<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.call_expression) || node.child_of(f.function, k.member_expression).and_then(|member| member.text_of(f.property)) != Some("http") {
        return;
    }
    let mut given = given(node);
    let (Some(name), Some(options)) = (given.next().and_then(string_value), given.next().filter(|options| options.is(k.object))) else { return };
    let Some(handler) = option(options, "handler") else { return };
    let route = option(options, "route");
    let written = route.and_then(string_value);
    let function = Some(handler).filter(|handler| is_function_value(*handler));
    let is_named = handler.is_one_of(&[k.identifier, k.member_expression]) && !handler.text().is_empty();
    if (route.is_some() && written.is_none()) || (function.is_none() && !is_named) {
        return;
    }
    let mut methods = methods_of(option(options, "methods").into_iter().flat_map(strings_in));
    if methods.is_empty() {
        methods.push("ALL".to_string());
    }
    let path = path_of(written.unwrap_or(name));
    let level = option(options, "authLevel").and_then(string_value).filter(|level| !level.is_empty());
    let auth = level.map(|level| {
        let is_open = level == "anonymous";
        let schemes = if is_open { Vec::new() } else { vec![["function-key:", level].concat().into()] };
        Auth { schemes, anonymous: is_open, ..Auth::default() }
    });
    let route = Route {
        kind: "api",
        handler: function.is_none().then(|| handler.text().into()),
        calls: function.map(|function| collect_call_names(index, function)).unwrap_or_default(),
        middleware: level.map(|level| ["authLevel: ", level].concat().into()).into_iter().collect(),
        line: index.line(node),
        name: Some(name.into()),
        params: function.map(|function| inline_handler_params(&path, function, &[])).unwrap_or_default(),
        responses: function.map(|function| responses_of(index, &handler_parameters(function), function.child(f.body))).unwrap_or_default(),
        auth,
        path: path.into(),
        order: vec![("name", "line"), ("params", "line"), ("responses", "line")],
        ..Route::default()
    };
    routes.extend(methods.into_iter().map(|method| Route { http_method: Some(Text::from(method)), ..route.clone() }));
}

/// `cars/{id}` is served at `/cars/{id}`.
///
// port: src/extractors/plugins/shared/azure-functions.ts#azureFunctionPath@0e9a0c225139
fn path_of(route: &str) -> String {
    ["/", trim(route).trim_start_matches('/')].concat()
}

/// `get` and `HttpMethod.Get` are `GET`. Each stands once.
///
// port: src/extractors/plugins/shared/azure-functions.ts#azureMethods@ffaca89eb24e
fn methods_of<'t>(verbs: impl Iterator<Item = &'t str>) -> Vec<String> {
    let mut methods: Vec<String> = Vec::new();
    for verb in verbs {
        let method = js_regex!(r"^.*\.").replace(verb, "").to_uppercase();
        if !methods.contains(&method) {
            methods.push(method);
        }
    }
    methods
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_function_is_served_at_its_path_or_its_name() {
        let text = "import { app } from '@azure/functions';\napp.http('getCar', { methods: ['get', 'HttpMethod.Get', 'POST'], route: ' /cars/{id}', authLevel: 'function', handler: cars.get });\napp.http('ping', { authLevel: 'anonymous', handler: async (request) => answer(), methods: [] });\napp.http('no', { route: path, handler: cars.get });\napp.http('no', { handler: 'cars' });\napp.http('no', { route: 'no' });\napp.http(name, { handler: get });";
        assert!(may_declare_azure_functions(text));
        with_tree(text, |index| {
            let mut routes = Vec::new();
            index.tree.nodes().for_each(|node| visit_azure_function(index, node, &mut routes));
            let told = |route: &Route| {
                let parts = [route.http_method.as_deref(), Some(&*route.path), route.handler.as_deref(), route.name.as_deref()];
                parts.map(|part| part.unwrap_or("-").to_string()).join(" ")
            };
            let expected = ["GET /cars/{id} cars.get getCar", "POST /cars/{id} cars.get getCar", "ALL /ping - ping"];
            assert_eq!(routes.iter().map(told).collect::<Vec<_>>(), expected);
            let auth = |route: &Route| {
                let auth = route.auth.as_ref().unwrap();
                (route.middleware.join(" "), auth.schemes.join(" "), auth.anonymous)
            };
            assert_eq!(auth(&routes[0]), ("authLevel: function".into(), "function-key:function".into(), false));
            assert_eq!(auth(&routes[2]), ("authLevel: anonymous".into(), String::new(), true));
            assert_eq!(routes[2].calls.len(), 1);
        });
    }
}
