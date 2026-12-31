//! Routes that an attribute above their handler declares (`#[get("/clubs/{id}")]`), as actix-web and Rocket have them.

use std::rc::Rc;

use file_core::{inferred_param, path_param_names, Guard, RouteParam};
use file_program::{Forms, Route};
use js_regex::js_regex;
use model::trim;

use crate::params::params_without_comments;
use crate::request_schema::extracted;

/// What one attribute declares.
pub struct Declared<'t> {
    /// One for each method.
    pub routes: Vec<Route<'t>>,
    /// The parameters of the handler that let in only who may call it.
    pub guards: Vec<Rc<Guard>>,
}

/// The routes that the attribute on a line declares. None where there is no such attribute.
///
// port: src/extractors/plugins/rust/routes.ts#extractRustRoutes@3d01dfee3406
pub fn declared<'t>(forms: &'t Forms<'t>, row: usize) -> Option<Declared<'t>> {
    let line = forms.kept(row);
    // port: src/extractors/plugins/rust/routes.ts#ATTR_VERB_RE@a8c19d9b5bdb
    if let Some(found) = js_regex!(r#"^\s*#\[\s*(?:\w+::)*(get|post|put|patch|delete|head|options)\s*\(\s*"([^"]+)"([^)]*)\)"#).exec(line, 0) {
        let (path, rest) = (found.get(2)?, found.get(3)?);
        let served = path.split_once('?').map_or(path, |(served, _)| served);
        let behind = &line[found.end()..];
        return Some(of_handler(forms, row, Attribute { path, served, rest, behind }, vec![found.get(1)?.to_uppercase()]));
    }
    // port: src/extractors/plugins/rust/routes.ts#ATTR_ROUTE_RE@a3310e2efe92
    let found = js_regex!(r#"^\s*#\[\s*(?:\w+::)*route\s*\(\s*"([^"]+)"([^)]*)\)"#).exec(line, 0)?;
    let (path, rest) = (found.get(1)?, found.get(2)?);
    // port: src/extractors/plugins/rust/routes.ts#METHOD_ATTR_RE@4c16d8c48f75
    let methods = js_regex!(r#"method\s*=\s*"(\w+)""#, "g").match_all(rest).filter_map(|found| Some(found.get(1)?.to_uppercase())).collect();
    let behind = &line[found.end()..];
    Some(of_handler(forms, row, Attribute { path, served: path, rest, behind }, methods))
}

#[derive(Clone, Copy)]
struct Attribute<'t> {
    path: &'t str,
    /// The path without what it says of the query.
    served: &'t str,
    /// What stands behind the path.
    rest: &'t str,
    /// What stands behind the attribute on its line.
    behind: &'t str,
}

fn of_handler<'t>(forms: &'t Forms<'t>, row: usize, attribute: Attribute<'t>, methods: Vec<String>) -> Declared<'t> {
    let handler = function_below(forms, row, attribute.behind);
    let (params, guards) = handler.map(|(row, name)| params(forms, row, name, attribute)).unwrap_or_default();
    let route =
        Route { path: in_braces(attribute.served).into(), handler: handler.map(|(_, name)| name.into()), line: row as u32 + 1, params, ..Route::default() };
    let routes = match methods.is_empty() {
        true => vec![route],
        false => methods.into_iter().map(|method| Route { method: Some(method.into()), ..route.clone() }).collect(),
    };
    Declared { routes, guards }
}

/// A path with its parameters in braces. Rocket writes `<id>` and `<path..>`.
///
// port: src/extractors/plugins/rust/routes.ts#normalizeParams@85668039a83a
fn in_braces(path: &str) -> String {
    js_regex!(r"<([^>]+?)(?:\.\.)?>", "g").replace(path, "{$1}")
}

/// The function that an attribute stands before, with its line: on the line of the attribute or a few lines below.
///
// port: src/extractors/plugins/rust/routes.ts#fnBelow@76ee525c0924
// port: src/extractors/plugins/rust/routes.ts#FN_RE@e24b635e7750
fn function_below<'t>(forms: &'t Forms<'t>, row: usize, behind: &'t str) -> Option<(usize, &'t str)> {
    if let Some(name) = js_regex!(r"\bfn\s+(\w+)").first_group(behind) {
        return Some((row, name));
    }
    for (row, line) in (row + 1..).zip(forms.kept_from(row + 1)).take(6) {
        if js_regex!(r"^\s*#\[").test(line) || js_regex!(r"^\s*\/\/").test(line) {
            continue;
        }
        if let Some(name) = js_regex!(r"\bfn\s+(\w+)").first_group(line) {
            return Some((row, name));
        }
        if !trim(line).is_empty() && !js_regex!(r"^\s*(pub|async)\b").test(line) {
            return None;
        }
    }
    None
}

/// The parameters of a handler, by their types and by the names that the attribute gives to the body and the query.
///
// port: src/extractors/plugins/rust/routes.ts#attributeParams@38376e039f09
fn params<'t>(forms: &'t Forms<'t>, row: usize, name: &str, Attribute { path, rest, .. }: Attribute<'t>) -> (Vec<RouteParam<'t>>, Vec<Rc<Guard>>) {
    let body = js_regex!(r#"\bdata\s*=\s*"<(\w+)>""#).first_group(rest);
    let (served, query) = path.split_once('?').unwrap_or((path, ""));
    let query: Vec<&str> = js_regex!(r"<(\w+)(?:\.\.)?>", "g").match_all(query).filter_map(|found| found.get(1)).collect();
    let (in_path, named) = (path_param_names(&in_braces(served)), in_braces(path));
    let mut guards = Vec::new();
    let read = |(name, of): (&'t str, &'t str)| {
        if of.is_empty() {
            return RouteParam { name, ..RouteParam::default() };
        }
        let param = |of: &'t str, binding| RouteParam { name, kind: Some(of.into()), binding, ..RouteParam::default() };
        let from = extracted(of);
        if from.binding.is_some_and(|binding| binding != "services") {
            param(from.inner, from.binding)
        } else if body == Some(name) {
            param(of, Some("body"))
        } else if query.contains(&name) {
            param(of, Some("query"))
        } else if in_path.contains(&name.to_lowercase()) {
            inferred_param(name, Some(of.into()), &named, None)
        } else {
            guards.extend(from.guard.map(|guard| Rc::new(Guard { text: guard.into(), policies: vec![guard.into()], ..Guard::default() })));
            RouteParam { inferred: from.binding.is_some(), ..param(of, from.binding) }
        }
    };
    let params = params_without_comments(forms, row, name).into_iter().map(read).collect();
    (params, guards)
}
