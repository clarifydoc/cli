//! The routes of AngularJS: `$routeProvider.when("/garage", { templateUrl, controller })` of ngRoute and
//! `$stateProvider.state("garage", { url: "/garage", templateUrl })` of ui-router. The page is the template.

use file_tree::Node;
use js_regex::js_regex;

use crate::index::Index;
use crate::records::{Route, Text};
use crate::routes::objects::pairs;
use crate::shared::node_helpers::{first_given, is_function_expression, unquoted, without_quote_marks};
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/routes/angularjs.ts#mayDeclareAngularJsRoutes@0a2648dec294
pub fn may_declare_angular_js_routes(text: &str) -> bool {
    text.contains("$routeProvider") || text.contains("$stateProvider")
}

/// The value of the first pair with this key, quoted or not.
fn value_of<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    pairs(object).find(|pair| pair.text_of(fields().key).map(without_quote_marks) == Some(key))?.child(fields().value)
}

fn literal(node: Option<Node<'_>>) -> Option<&str> {
    node.filter(|node| node.is(kinds().string)).map(|node| unquoted(node.text()))
}

/// The view is relative to the document that the application runs in, so it is told as a path from the root of the application.
///
// port: src/extractors/plugins/javascript/routes/angularjs.ts#visitAngularJsRoute@26d2d75c36c7
pub fn visit_angular_js_route<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    routes.extend(route_of(index, node));
}

fn route_of<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Route<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = Some(node).filter(|node| node.is(k.call_expression))?.child_of(f.function, k.member_expression)?;
    let method = callee.text_of(f.property).filter(|method| matches!(*method, "when" | "state"))?;
    let mut arguments = node.child(f.arguments)?.named_children();
    let (first, config) = (literal(arguments.next())?, arguments.next()?);
    // `angularAMD.route({ … })` hands its object on.
    let config = if config.is(k.call_expression) { first_given(config)? } else { config };
    if !config.is(k.object) {
        return None;
    }
    let name = (method == "state").then_some(first);
    let path = if method == "when" { Some(first) } else { literal(value_of(config, "url")) }.filter(|path| path.starts_with('/'))?;
    let template = value_of(config, "templateUrl");
    // Of a function the view that it returns last is its default.
    let computed = template.filter(|template| is_function_expression(*template));
    let view = literal(template).or_else(|| {
        let returned = js_regex!(r#"\breturn\s+['"]([^'"]+\.html?)['"]"#, "g").match_all(computed?.text()).last();
        returned.and_then(|returned| returned.get(1))
    });
    let view = view.filter(|view| !view.is_empty()).map(|view| Text::Owned(["/", js_regex!(r"^\.?\/+").strip_start(view)].concat()));
    let controller = literal(value_of(config, "controller"));
    Some(Route {
        path: path.into(),
        kind: "frontend",
        handler: Some(controller.or(name).unwrap_or(path).into()),
        component_path: Some(view),
        name: name.filter(|name| !name.is_empty()).map(Text::Borrowed),
        line: index.line(node),
        ..Route::default()
    })
}
