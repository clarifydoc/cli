//! The routes of TanStack Router. A file route says its whole path, `createFileRoute("/posts/$postId")({ component: Post })`.
//! A route in code says a path relative to its parent, `createRoute({ getParentRoute: () => users, path: "$userId" })`; one
//! whose parents are not all in the file is left out.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::index::Index;
use crate::records::{Route, Text};
use crate::routes::objects::pairs;
use crate::routes::react_router::is_capital;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// A folder that is only there for the reader: `(league)`.
fn is_group(segment: &str) -> bool {
    js_regex!(r"^\(.*\)$").test(segment)
}

/// A path as the map of the routes writes it: `/posts/:postId`, `/files/*`.
///
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#tanstackPath@97ec81c8b941
fn tanstack_path(written: &str) -> String {
    let mut path = String::new();
    for segment in written.split('/').filter(|segment| !segment.is_empty() && !segment.starts_with('_') && !is_group(segment)) {
        path.push('/');
        if let Some(name) = js_regex!(r"^\{-\$(\w+)\}$").first_group(segment) {
            path.extend([":", name, "?"]);
        } else if segment == "$" {
            path.push('*');
        } else if let Some(name) = segment.strip_prefix('$') {
            path.extend([":", name]);
        } else {
            path.push_str(segment);
        }
    }
    if path.is_empty() {
        "/".into()
    } else {
        path
    }
}

/// Whether the last part of a path adds nothing to it (`/_auth`): that is a layout, no page.
///
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#isLayoutOnly@66e9e87d40aa
fn is_layout_only(written: &str) -> bool {
    written.split('/').rfind(|segment| !segment.is_empty()).is_some_and(|last| last.starts_with('_') || is_group(last))
}

/// The name of the function that is called, also of `createRootRouteWithContext<Context>()(…)`.
///
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#calleeName@088d031d30bf
fn callee_name(call: Node<'_>) -> Option<&str> {
    let callee =
        std::iter::successors(call.child(fields().function), |callee| if callee.is(kinds().call_expression) { callee.child(fields().function) } else { None });
    callee.last().filter(|callee| callee.is(kinds().identifier)).map(Node::text)
}

// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#firstArg@804e55192640
fn first_argument(call: Node<'_>) -> Option<Node<'_>> {
    call.child(fields().arguments)?.named_child(0)
}

// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#prop@183604e4c69a
fn option<'t>(options: Node<'t>, name: &str) -> Option<Node<'t>> {
    pairs(options).find(|pair| pair.text_of(fields().key).map(strip_quotes) == Some(name))?.child(fields().value)
}

/// The page of a route: the name of its component, or the module of `lazyRouteComponent(() => import("./club"))`. One that is
/// written in place has none: the file is the screen.
///
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#componentOf@63443869b545
fn component_of<'t>(options: Option<Node<'t>>) -> Option<&'t str> {
    let component = option(options.filter(|options| options.is(kinds().object))?, "component")?;
    if component.is(kinds().identifier) {
        return Some(component.text()).filter(|name| is_capital(name));
    }
    if !component.is(kinds().call_expression) || callee_name(component) != Some("lazyRouteComponent") {
        return None;
    }
    js_regex!(r#"import\(\s*(['"`])([^'"`]+)\1\s*\)"#).exec(component.text(), 0)?.get(2)
}

/// Whether an object holds the options of a `createRoute(…)`, whose path is relative.
///
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#isTanstackRouteOptions@13a101bdf0c3
pub fn is_tanstack_route_options(object: Node) -> bool {
    let call = object.parent().filter(|arguments| arguments.is(kinds().arguments)).and_then(|arguments| arguments.parent());
    call.is_some_and(|call| call.is(kinds().call_expression) && callee_name(call) == Some("createRoute"))
}

fn page_route<'t>(written: &str, component: Option<&'t str>, line: u32) -> Route<'t> {
    let handler = component.filter(|component| !component.contains('/')).unwrap_or_default();
    Route {
        path: tanstack_path(written).into(),
        kind: "frontend",
        handler: Some(handler.into()),
        component_path: Some(component.map(Text::Borrowed)),
        line,
        ..Route::default()
    }
}

// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#visitTanstackFileRoute@6119b7a7d789
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#FILE_ROUTE_FNS@ecefd692d511
pub fn visit_tanstack_file_route<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let inner = Some(node).filter(|node| node.is(k.call_expression)).and_then(|node| node.child_of(f.function, k.call_expression));
    let Some(inner) = inner else { return };
    let maker = inner.child_of(f.function, k.identifier).map(Node::text);
    if !matches!(maker, Some("createFileRoute" | "createLazyFileRoute")) {
        return;
    }
    let path = first_argument(inner).filter(|path| path.is_one_of(&[k.string, k.template_string])).map(|path| strip_quotes(path.text()));
    if let Some(path) = path.filter(|path| path.starts_with('/') && !path.contains("${") && !is_layout_only(path)) {
        routes.push(page_route(path, component_of(first_argument(node)), index.line(node)));
    }
}

struct CodeRoute<'t> {
    name: &'t str,
    parent: Option<&'t str>,
    /// What is written. A route without a path has only an `id`.
    path: Option<&'t str>,
    component: Option<&'t str>,
    line: u32,
    is_root: bool,
}

/// The routes that are written in code, by their names. The last one of a name counts, at the place of the first.
#[derive(Default)]
struct CodeRoutes<'t> {
    routes: Vec<CodeRoute<'t>>,
    by_name: LookupMap<&'t str, usize>,
    /// The whole path of each route that was asked for.
    full: LookupMap<&'t str, Option<String>>,
}

impl<'t> CodeRoutes<'t> {
    fn add(&mut self, route: CodeRoute<'t>) {
        match self.by_name.get(route.name) {
            Some(at) => self.routes[*at] = route,
            None => {
                self.by_name.insert(route.name, self.routes.len());
                self.routes.push(route);
            }
        }
    }

    /// The whole path that a route has, unless its parents leave the file.
    fn full_path(&mut self, at: usize, depth: usize) -> Option<String> {
        /// How many parents are followed. Of routes that are parents of each other none has a path.
        const PARENTS: usize = 32;
        let CodeRoute { name, parent, path, is_root, .. } = self.routes[at];
        if is_root {
            return Some(String::new());
        }
        if let Some(known) = self.full.get(name) {
            return known.clone();
        }
        let parent = parent.and_then(|parent| self.by_name.get(parent)).copied().filter(|_| depth < PARENTS);
        let above = parent.and_then(|parent| self.full_path(parent, depth + 1));
        let own = js_regex!(r"^\/+|(?<!\/)\/+$", "g").replace(path.unwrap_or_default(), "");
        let full = above.map(|above| if own.is_empty() { above } else { [&above, "/", &own].concat() });
        self.full.insert(name, full.clone());
        full
    }
}

fn code_route<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<CodeRoute<'t>> {
    let (k, f) = (kinds(), fields());
    let name = declarator.child_of(f.name, k.identifier)?.text();
    let value = declarator.child_of(f.value, k.call_expression)?;
    match callee_name(value)? {
        "createRootRoute" | "createRootRouteWithContext" => {
            Some(CodeRoute { name, parent: None, path: Some(""), component: None, line: index.line(declarator), is_root: true })
        }
        "createRoute" => {
            let options = first_argument(value).filter(|options| options.is(k.object))?;
            let parent = option(options, "getParentRoute").filter(|parent| parent.is(k.arrow_function));
            let parent = parent.and_then(|parent| parent.child_of(f.body, k.identifier)).map(Node::text);
            let path = option(options, "path").filter(|path| path.is(k.string)).map(|path| strip_quotes(path.text()));
            Some(CodeRoute { name, parent, path, component: component_of(Some(options)), line: index.line(value), is_root: false })
        }
        _ => None,
    }
}

// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#collectTanstackCodeRoutes@8ba4064ce01f
// port: src/extractors/plugins/javascript/routes/tanstack-router.ts#ROOT_FNS@fa0d299752ed
pub fn collect_tanstack_code_routes<'t>(index: &Index<'t>, routes: &mut Vec<Route<'t>>) {
    if !index.text.contains("createRoute(") {
        return;
    }
    let mut own = CodeRoutes::default();
    index.of(kinds().variable_declarator).filter_map(|declarator| code_route(index, declarator)).for_each(|route| own.add(route));
    let parents: LookupSet<&str> = own.routes.iter().filter_map(|route| route.parent).collect();
    for at in 0..own.routes.len() {
        let CodeRoute { name, path, component, line, is_root, .. } = own.routes[at];
        // One with children and without a component is a layout.
        if is_root || path.is_none() || (component.is_none() && parents.contains(name)) {
            continue;
        }
        if let Some(path) = own.full_path(at, 0) {
            routes.push(page_route(&path, component, line));
        }
    }
}
