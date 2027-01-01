//! The routes of React Router as elements, `<Route path="/clubs" element={<Clubs />} />`: the page that each shows, those that
//! only send the reader on, and those that are made of a table by `map`, which may stand in another file.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupMap;
use model::{first_units, is_word_byte, trim, Writer};

use crate::index::Index;
use crate::jsx::{attribute, is_element, is_tag, jsx_kinds, tag_name, tag_of};
use crate::records::{Column, Json, Keyed, Route, RouteFact, Text};
use crate::routes::objects::{declared_at_top, pairs, untyped, Declared};
use crate::routes::vue_router::{literal_path, path_hole, path_of_record};
use crate::shared::node_helpers::{strip_quotes, unquoted};
use crate::shared::route_paths::join_route_path;
use crate::syntax::{fields, kinds, Steps};

/// The attributes that say what a route shows, the strongest first.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#RENDER_ATTRIBUTES@28ee2ccb294b
const SHOWN: [&str; 4] = ["component", "Component", "element", "render"];

/// Routes that are made of the elements of an array, or that stand under a route by the name of their array.
#[derive(Default)]
pub struct RouteMap<'t> {
    pub array: &'t str,
    /// What is written before the path of the element: `"/" + club.path`.
    pub head: &'t str,
    pub path_prop: &'t str,
    /// The property that names the page.
    pub component_prop: Option<&'t str>,
    /// The paths of the routes around it.
    pub prefix: Option<Text<'t>>,
}

impl<'t> RouteMap<'t> {
    pub fn fact(self, line: u32) -> RouteFact<'t> {
        let data = Writer::text_of(|out| {
            out.object(|out| {
                out.key("array").text(self.array);
                out.key("head").text(self.head);
                out.key("pathProp").text(self.path_prop);
                out.key("componentProp").text_or_null(self.component_prop);
                out.key("prefix").text_or_null(self.prefix.as_deref());
            });
        });
        RouteFact { kind: "react-router-map", line, owner: None, data: Json(data) }
    }
}

/// What a route shows: the name of a component, and where it is from, which is the module of one that is loaded late.
#[derive(Clone, Copy)]
pub struct Shown<'t> {
    pub name: &'t str,
    pub specifier: &'t str,
}

impl<'t> Shown<'t> {
    fn named(name: &'t str) -> Self {
        Shown { name, specifier: name }
    }

    pub fn loaded_from(specifier: &'t str) -> Self {
        Shown { name: name_of_module(specifier), specifier }
    }
}

impl Column for Shown<'_> {
    fn write(&self, out: &mut Writer) {
        out.object(|out| {
            out.key("name").text(self.name);
            out.key("specifier").text(self.specifier);
        });
    }
}

/// The module in `import("./club")`.
pub fn imported_module(text: &str) -> Option<&str> {
    js_regex!(r#"import\(\s*['"]([^'"]+)['"]\s*\)"#).exec(text, 0)?.get(1)
}

/// The last part of a specifier, without its ending.
fn name_of_module(specifier: &str) -> &str {
    let name = specifier.rsplit('/').next().unwrap_or(specifier);
    match name.rsplit_once('.') {
        Some((name, ending)) if !ending.is_empty() && ending.bytes().all(is_word_byte) => name,
        _ => name,
    }
}

pub fn is_capital(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_uppercase())
}

/// Whether a tag can be a component that a name of the file means: `<Club>`, neither `<h1>` nor `<League.Club>`.
fn is_component_name(tag: &str) -> bool {
    is_capital(tag) && tag.bytes().all(|byte| is_word_byte(byte) || byte == b'$')
}

fn is_redirect(tag: &str) -> bool {
    matches!(tag, "Navigate" | "Redirect")
}

/// The value of an attribute.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#routeAttrValue@7a2b3462295d
fn value_of<'t>(tag: Node<'t>, name: &str) -> Option<Node<'t>> {
    attribute(tag, name)?.child_at(2)
}

/// Whether an attribute is set: `index`, `index={true}`.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#hasAttr@97784fa35e4e
fn has(tag: Node, name: &str) -> bool {
    attribute(tag, name).is_some_and(|attribute| attribute.child_at(2).is_none_or(|value| value.text() != "{false}"))
}

/// What stands in the braces of an attribute.
fn in_braces(value: Option<Node<'_>>) -> Option<Node<'_>> {
    value.filter(|value| value.is(kinds().jsx_expression))?.named_child(0)
}

/// The path of a route: a string, a constant of this file, or the name of one from elsewhere.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#routePathOf@de22ea59c211
fn path_of<'t>(index: &Index<'t>, tag: Node<'t>) -> Option<Text<'t>> {
    let value = value_of(tag, "path")?;
    if value.is(kinds().string) {
        return Some(strip_quotes(value.text()).into());
    }
    let inner = in_braces(Some(value))?;
    literal_path(index, inner).or_else(|| path_hole(inner))
}

/// The property that a path reads, and the text before it: `club.path`, `"/" + club.path`, `` `/clubs/${club.path}` ``.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#memberWithHead@85c9542e223e
fn member_with_head(path: Node<'_>) -> Option<(Node<'_>, &str)> {
    let (k, f) = (kinds(), fields());
    if path.is(k.member_expression) {
        return Some((path, ""));
    }
    if path.is(k.binary_expression) {
        let left = path.child_of(f.left, k.string).filter(|_| path.text_of(f.operator) == Some("+"))?;
        return Some((path.child_of(f.right, k.member_expression)?, strip_quotes(left.text())));
    }
    if !path.is(k.template_string) {
        return None;
    }
    let mut holes = path.named_children().filter(|child| child.is(k.template_substitution));
    let hole = holes.next().filter(|_| holes.next().is_none())?;
    let member = hole.named_child(0).filter(|member| member.is(k.member_expression))?;
    let head = path.text().strip_suffix('`')?.strip_suffix(hole.text())?;
    Some((member, head.get(1..).unwrap_or_default()))
}

/// The `map` in whose function a route stands: what the function calls an element, and what is gone through.
fn mapped_by(tag: Node<'_>) -> Option<(Node<'_>, Node<'_>)> {
    let (k, f) = (kinds(), fields());
    let function = tag.around().find(|node| node.is_one_of(&[k.arrow_function, k.function_expression]))?;
    let parameters = function.child(f.parameters).or_else(|| function.child(f.parameter))?;
    let first = if parameters.is(k.identifier) { parameters } else { parameters.named_child(0)? };
    let element = if first.is(k.required_parameter) { first.named_child(0)? } else { first };
    let call = function.parent().filter(|arguments| arguments.is(k.arguments))?.parent().filter(|call| call.is(k.call_expression))?;
    let map = call.child_of(f.function, k.member_expression).filter(|map| map.text_of(f.property) == Some("map"))?;
    Some((element, map.child(f.object)?))
}

/// The names that stand where a route says what it shows.
fn shown_names<'t>(tag: Node<'t>) -> impl Iterator<Item = &'t str> {
    let k = kinds();
    SHOWN.into_iter().filter_map(move |name| {
        let value = value_of(tag, name)?;
        let inner = if value.is(k.jsx_expression) { value.named_child(0)? } else { value };
        if is_element(inner) {
            tag_of(inner).and_then(tag_name)
        } else {
            Some(inner).filter(|inner| inner.is_one_of(&[k.member_expression, k.identifier])).map(Node::text)
        }
    })
}

/// `page` of `club.page`, for the name `club`.
fn member_of<'t>(name: &'t str, object: &str) -> Option<&'t str> {
    let member = name.strip_prefix(object)?.strip_prefix('.')?;
    let is_name = !member.is_empty() && member.bytes().all(|byte| is_word_byte(byte) || byte == b'$');
    is_name.then_some(member)
}

/// `Object.entries(pages).map(([path, page]) => <Route path={path} element={<page.component />} />)`: the keys are the paths,
/// and the page is a property of the value or the value itself.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#mappedEntry@5233bbc27e5a
fn mapped_entry<'t>(tag: Node<'t>) -> Option<RouteMap<'t>> {
    let (k, f) = (kinds(), fields());
    let path = in_braces(value_of(tag, "path")).filter(|path| path.is(k.identifier))?;
    let (element, source) = mapped_by(tag)?;
    let mut names = Some(element).filter(|element| element.is(k.array_pattern))?.named_children();
    names.next().filter(|key| key.is(k.identifier) && key.text() == path.text())?;
    let value = names.next().filter(|value| value.is(k.identifier)).map(Node::text);
    let entries = Some(source).filter(|source| source.is(k.call_expression) && source.text_of(f.function) == Some("Object.entries"))?;
    let array = entries.child(f.arguments)?.named_child(0).filter(|array| array.is(k.identifier))?.text();
    let property = |value| shown_names(tag).find_map(|name| if name == value { Some("$value") } else { member_of(name, value) });
    Some(RouteMap { array, path_prop: "$key", component_prop: value.and_then(property), ..RouteMap::default() })
}

/// `clubs.map((club) => <Route path={club.path} element={<club.page />} />)`.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#mappedPath@dd99047d6384
// port: src/extractors/plugins/javascript/routes/react-router.ts#mappedComponentProp@4170cd1d1429
fn mapped_path<'t>(tag: Node<'t>) -> Option<RouteMap<'t>> {
    let (k, f) = (kinds(), fields());
    let (member, head) = member_with_head(in_braces(value_of(tag, "path"))?)?;
    let object = member.child_of(f.object, k.identifier)?.text();
    let path_prop = member.text_of(f.property).filter(|property| !property.is_empty())?;
    let (element, source) = mapped_by(tag)?;
    if !element.is(k.identifier) || element.text() != object || !source.is(k.identifier) {
        return None;
    }
    let component_prop = shown_names(tag).find_map(|name| member_of(name, object));
    Some(RouteMap { array: source.text(), head, path_prop, component_prop, prefix: None })
}

// port: src/extractors/plugins/javascript/routes/react-router.ts#visitReactRouterRoute@4dea4a916307
pub fn visit_react_router_route<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>, facts: &mut Vec<RouteFact<'t>>) {
    if !is_tag(node) || !(tag_name(node) == Some("Route") || (has(node, "path") && in_switch(node))) {
        return;
    }
    if let Some(map) = mapped_entry(node).or_else(|| mapped_path(node)) {
        facts.push(RouteMap { prefix: path_around(index, node), ..map }.fact(index.line(node)));
        return;
    }
    // `<Route index element={<Home />} />` is at the path of the route around it.
    let at_parent = || has(node, "index").then(|| path_around(index, node).unwrap_or("/".into()));
    let Some(mut path) = path_of(index, node).or_else(at_parent).filter(|path| !path.is_empty()) else { return };
    let page = rendered_component(node);
    let written = || value_of(node, "component").or_else(|| value_of(node, "element")).map(|value| without_marks(value.text()));
    let handler = page.map(|page| page.name.into()).or_else(written);
    if !path.starts_with('/') {
        if let Some(prefix) = path_around(index, node).filter(|prefix| !prefix.is_empty()) {
            path = join_route_path(&prefix, &path).into();
        }
    }
    let redirect = SHOWN.into_iter().find_map(|name| redirect_target_of(value_of(node, name)?));
    routes.push(Route {
        path,
        kind: "frontend",
        handler,
        component_path: Some(page.filter(|_| redirect.is_none()).map(|page| page.specifier.into())),
        redirect_to: redirect.map(Text::Borrowed),
        line: index.line(node),
        ..Route::default()
    });
}

/// `{<Club />}` as `Club`.
fn without_marks(value: &str) -> Text<'_> {
    let text = js_regex!(r"[{}< />]", "g").replace(value, "");
    trim(&text).to_string().into()
}

/// Whether an element is a child of `<Switch>`, which takes each of its children by its path, whatever it is.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#inSwitch@283e52550263
fn in_switch(tag: Node) -> bool {
    let element = if tag.is(jsx_kinds().jsx_self_closing_element) { Some(tag) } else { tag.parent() };
    let parent = element.and_then(|element| element.parent()).filter(|parent| parent.is(jsx_kinds().jsx_element));
    parent.and_then(|parent| parent.child(jsx_kinds().open_tag).or_else(|| parent.child_at(0))).and_then(tag_name) == Some("Switch")
}

/// The one component that a route shows: what its attribute says, or its only child. None for markup, a choice, or several.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#renderedComponent@375e365d1c00
fn rendered_component(tag: Node<'_>) -> Option<Shown<'_>> {
    if let Some(value) = SHOWN.into_iter().find_map(|name| value_of(tag, name)) {
        return component_of(value);
    }
    let element = Some(tag).filter(|tag| tag.is(jsx_kinds().jsx_opening_element))?.parent();
    component_of(only_child(element.filter(|element| element.is(jsx_kinds().jsx_element))?)?)
}

/// The component that a value shows. What only wraps it is looked through: a guard around one element, a function that wraps
/// the component it is given last, a function that returns it.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#componentOf@5e4cea41957f
// port: src/extractors/plugins/javascript/routes/react-router.ts#componentNamed@e99827f844f7
pub fn component_of(node: Node<'_>) -> Option<Shown<'_>> {
    let (k, f) = (kinds(), fields());
    let mut node = node;
    loop {
        node = if node.is_one_of(&[k.jsx_expression, k.parenthesized_expression]) {
            node.named_child(0)?
        } else if node.is(k.identifier) {
            return Some(Shown::named(node.text()));
        } else if node.is(k.arrow_function) {
            node.child(f.body)?
        } else if node.is(k.call_expression) {
            if let Some(module) = imported_module(node.text()) {
                return Some(Shown::loaded_from(module));
            }
            node.child(f.arguments)?.named_children().last()?
        } else if node.is(jsx_kinds().jsx_element) && elements_in(node).next().is_some() {
            only_child(node)?
        } else if is_element(node) {
            return tag_of(node).and_then(tag_name).filter(|tag| is_component_name(tag)).map(Shown::named);
        } else {
            return None;
        };
    }
}

// port: src/extractors/plugins/javascript/routes/react-router.ts#elementChildren@0d9ae4ac13e6
fn elements_in<'t>(element: Node<'t>) -> impl Iterator<Item = Node<'t>> {
    element.named_children().filter(|child| is_element(*child))
}

/// The only element in an element, unless that is routing of its own.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#onlyChildComponent@74d462ca82c6
fn only_child(element: Node<'_>) -> Option<Node<'_>> {
    let mut elements = elements_in(element);
    let child = elements.next().filter(|_| elements.next().is_none())?;
    let is_routing = matches!(tag_of(child).and_then(tag_name), Some("Route" | "Routes" | "Switch"));
    (!is_routing).then_some(child)
}

/// Where a value sends the reader if it does nothing else, `<Navigate to="/home" />`: empty when the target is computed.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#redirectTargetOf@c74c050fb7f4
// port: src/extractors/plugins/javascript/routes/react-router.ts#REDIRECT_TAGS@349840b25d48
pub fn redirect_target_of(value: Node<'_>) -> Option<&str> {
    let k = kinds();
    let mut node = value;
    while node.is_one_of(&[k.jsx_expression, k.parenthesized_expression, k.arrow_function]) {
        node = if node.is(k.arrow_function) { node.child(fields().body)? } else { node.named_child(0)? };
    }
    let tag = Some(node).filter(|node| is_element(*node)).and_then(tag_of)?;
    tag_name(tag).filter(|name| is_redirect(name))?;
    Some(written_target(tag).unwrap_or_default())
}

fn written_target(tag: Node<'_>) -> Option<&str> {
    value_of(tag, "to").filter(|to| to.is(kinds().string)).map(|to| unquoted(to.text()))
}

/// The functions at the top of the file, by their names. The last one of a name counts.
fn functions_at_top<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut functions = LookupMap::new();
    for statement in index.tree.root().named_children() {
        let exported = || statement.named_children().find(|child| !child.is(k.comment));
        let Some(declaration) = (if statement.is(k.export_statement) { exported() } else { Some(statement) }) else { continue };
        if declaration.is(k.function_declaration) {
            if let Some(name) = declaration.text_of(f.name) {
                functions.insert(name, declaration);
            }
        } else if declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            for declarator in declaration.named_children().filter(|child| child.is(k.variable_declarator)) {
                let function = declarator.child(f.value).filter(|value| value.is_one_of(&[k.arrow_function, k.function_expression]));
                if let (Some(name), Some(function)) = (declarator.child_of(f.name, k.identifier), function) {
                    functions.insert(name.text(), function);
                }
            }
        }
    }
    functions
}

/// What a small component of the same file stands for as the page of a route: `const ClubRoute = () => <ClubPage id={id} />`
/// shows `ClubPage`, and `const OldClub = () => <Navigate to="/clubs" />` only sends the reader on. One that chooses among
/// pages is the page itself.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#resolveRouteWrappers@db60051bfbf3
// port: src/extractors/plugins/javascript/routes/react-router.ts#WRAPPER_TAGS@27330e673edb
pub fn resolve_route_wrappers<'t>(index: &Index<'t>, routes: &mut Vec<Route<'t>>) {
    let functions = functions_at_top(index);
    for route in routes.iter_mut().filter(|route| route.redirect_to.is_none()) {
        let component = route.component_path.as_ref().and_then(|component| component.as_deref());
        let Some(&function) = component.and_then(|component| functions.get(component)) else { continue };
        let mut tags: Vec<_> = index.below(function, jsx_kinds().jsx_self_closing_element).collect();
        tags.extend(index.below(function, jsx_kinds().jsx_opening_element));
        tags.sort_by_key(|tag| tag.start());
        let is_page = |tag: &&str| is_component_name(tag) && !matches!(*tag, "Fragment" | "Suspense" | "StrictMode" | "ErrorBoundary" | "Outlet");
        let (redirects, others): (Vec<Node>, Vec<Node>) = tags.into_iter().partition(|tag| tag_name(*tag).is_some_and(is_redirect));
        let mut pages = others.into_iter().filter_map(tag_name).filter(is_page);
        match pages.next() {
            None if !redirects.is_empty() => {
                // Of a target that is computed, the path of the application that is written in the function.
                let spelled = || js_regex!(r#"["'`](\/[^"'`$\s]*)["'`]"#).exec(function.text(), 0)?.get(1);
                let target = redirects.into_iter().find_map(written_target).or_else(spelled).unwrap_or_default();
                route.redirect_to = Some(target.into());
                route.component_path = Some(None);
                route.order.push(("redirectTo", "line"));
            }
            Some(page) if redirects.is_empty() && pages.all(|other| other == page) => {
                route.component_path = Some(Some(page.into()));
                route.handler = Some(page.into());
            }
            _ => {}
        }
    }
}

/// The paths of the routes around a route, up to one that begins at the root.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#ancestorRoutePrefix@ccd3f0821681
fn path_around<'t>(index: &Index<'t>, tag: Node<'t>) -> Option<Text<'t>> {
    let mut paths = Vec::new();
    for element in tag.around().filter(|node| node.is(jsx_kinds().jsx_element)) {
        let opening = element.child_at(0).filter(|opening| opening.index() != tag.index() && opening.is(jsx_kinds().jsx_opening_element));
        let route = opening.filter(|opening| tag_name(*opening) == Some("Route"));
        let Some(path) = route.and_then(|route| path_of(index, route)).filter(|path| !path.is_empty()) else { continue };
        let is_rooted = path.starts_with('/');
        paths.push(path);
        if is_rooted {
            break;
        }
    }
    paths.into_iter().rev().reduce(|above, path| join_route_path(&above, &path).into())
}

/// A route of a table: its path and the components that its properties name. Which of them is the page, only the place that
/// makes the routes says.
struct RouteItem<'t> {
    path: Text<'t>,
    line: u32,
    props: Keyed<'t, Shown<'t>>,
}

impl Column for RouteItem<'_> {
    fn write(&self, out: &mut Writer) {
        out.object(|out| {
            out.key("path").text(&self.path);
            out.key("line").whole(self.line.into());
            self.props.write(out.key("props"));
        });
    }
}

/// The component that a property holds.
fn component_in(value: Node<'_>) -> Option<Shown<'_>> {
    let k = kinds();
    if value.is(k.identifier) {
        return is_capital(value.text()).then(|| Shown::named(value.text()));
    }
    let can_show = is_element(value) || value.is_one_of(&[k.arrow_function, k.call_expression]);
    can_show.then(|| component_of(value)).flatten()
}

/// The tables of routes at the top of a module, which a `map` or the `children` of a route refer to by their names, perhaps
/// in another file: arrays, single routes, and objects with the paths as keys.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#collectRouteArrays@44c9b85f7950
pub fn collect_route_arrays<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    let (k, f) = (kinds(), fields());
    for Declared { declarator, is_exported, .. } in declared_at_top(index) {
        let Some(name) = declarator.child_of(f.name, k.identifier).map(Node::text) else { continue };
        let Some(value) = declarator.child(f.value).and_then(untyped) else { continue };
        let is_object = value.is(k.object);
        if !is_object && !value.is(k.array) {
            continue;
        }
        let (mut items, mut spreads) = (Vec::new(), Vec::new());
        if is_object
            && is_keyed_by_paths(value)
            && dynamic(&format!(r"\bObject\.entries\(\s*{}\s*\)\s*\.map\b", escape(name)), "").is_ok_and(|pattern| pattern.test(index.text))
        {
            items.extend(pairs(value).filter_map(|pair| keyed_route(index, pair)));
        } else if is_object {
            let has_path = js_regex!(r"\bpath\s*:").test(first_units(value.text(), 2000));
            if has_path && (is_exported || index.text.matches(name).nth(1).is_some()) {
                items.extend(listed_route(index, value));
            }
        } else if is_exported || is_used_for_routes(index, name) {
            let spread = value.named_children().filter(|child| child.is(k.spread_element)).filter_map(|child| child.named_child(0));
            spreads.extend(spread.filter(|array| array.is(k.identifier)).map(Node::text));
            items.extend(value.named_children().filter(|child| child.is(k.object)).filter_map(|object| listed_route(index, object)));
        }
        if items.is_empty() && spreads.is_empty() {
            continue;
        }
        let data = Writer::text_of(|out| {
            out.object(|out| {
                out.key("name").text(name);
                items.write(out.key("items"));
                if !spreads.is_empty() {
                    spreads.write(out.key("spreads"));
                }
            });
        });
        facts.push(RouteFact { kind: "react-router-array", line: index.line(declarator), owner: None, data: Json(data) });
    }
}

/// Whether the file makes routes of an array, or puts it under one: `children: clubs`, `[...clubs]`.
///
// port: src/extractors/plugins/javascript/routes/react-router.ts#childrenOf@217b7d22cc7f
fn is_used_for_routes(index: &Index, name: &str) -> bool {
    let name = &*escape(name);
    (index.text.contains("<Route") && dynamic(&format!(r"\b{name}\s*\.\s*map\s*\("), "").is_ok_and(|pattern| pattern.test(index.text)))
        || dynamic(&format!(r"\bchildren\s*:\s*{name}\b|\.\.\.\s*{name}\b"), "").is_ok_and(|pattern| pattern.test(index.text))
}

fn is_keyed_by_paths(object: Node) -> bool {
    pairs(object).any(|pair| pair.text_of(fields().key).is_some_and(|key| js_regex!(r#"^["'`]\/"#).test(key)))
}

/// The key of a property. The parser puts an empty one where none is written.
fn written_key(pair: Node<'_>) -> Option<&str> {
    pair.text_of(fields().key).filter(|key| !key.is_empty())
}

/// A route whose key is its path: `"/clubs": Clubs`, `"/clubs": { component: Clubs }`.
fn keyed_route<'t>(index: &Index<'t>, pair: Node<'t>) -> Option<RouteItem<'t>> {
    let (k, f) = (kinds(), fields());
    let (key, value) = (pair.child_of(f.key, k.string)?, pair.child(f.value)?);
    let mut props = Keyed::default();
    if value.is(k.identifier) && is_capital(value.text()) {
        props.set("$value", Shown::named(value.text()));
    } else if value.is(k.object) {
        props = pairs(value).filter_map(|pair| Some((written_key(pair)?, component_in(pair.child(f.value)?)?))).collect();
    }
    Some(RouteItem { path: strip_quotes(key.text()).into(), line: index.line(pair), props })
}

/// A route that states its path: `{ path: "/clubs", element: <Clubs /> }`.
fn listed_route<'t>(index: &Index<'t>, object: Node<'t>) -> Option<RouteItem<'t>> {
    let mut path = None;
    let mut props = Keyed::default();
    for pair in pairs(object) {
        let (Some(key), Some(value)) = (written_key(pair), pair.child(fields().value)) else { continue };
        if key == "path" {
            path = path_of_record(index, value);
        } else if let Some(component) = component_in(value) {
            props.set(key, component);
        }
    }
    Some(RouteItem { path: path?, line: index.line(object), props })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_property_without_a_key_shows_nothing() {
        with_tree("export const clubs = [{ path: '/clubs', : () => <Kit />, element: <Club /> }];", |index| {
            let mut facts = Vec::new();
            collect_route_arrays(index, &mut facts);
            let data = facts.iter().map(|fact| fact.data.0.as_ref()).collect::<Vec<&str>>();
            assert_eq!(data, [r#"{"name":"clubs","items":[{"path":"/clubs","line":1,"props":{"element":{"name":"Club","specifier":"Club"}}}]}"#]);
        });
    }

    #[test]
    fn a_module_is_called_as_its_file() {
        for specifier in ["./club.vue", "./pages/club", "club.page.tsx", "./club.", "./.club", "./club.é", "@/clubs/", "a.b-c"] {
            let last = specifier.split('/').next_back().unwrap();
            assert_eq!(name_of_module(specifier), js_regex!(r"\.\w+$").replace(last, ""), "{specifier}");
        }
    }
}
