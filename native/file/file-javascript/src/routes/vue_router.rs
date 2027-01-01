//! Routes that are written as objects, `{ path: "/clubs", component: Clubs }`: those of Vue Router, of Angular, and of the data
//! routers of React.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupMap;
use model::{without_space, Writer};

use crate::arg_origins::unwrap;
use crate::index::Index;
use crate::jsx::is_element;
use crate::records::{Json, PropFromRoute, PropsFromRoute, Route, RouteFact, Text};
use crate::routes::objects::{declared_at_top, key_of_text, pairs, property, untyped};
use crate::routes::react_router::{component_of, imported_module, is_capital, redirect_target_of, RouteMap, Shown};
use crate::routes::tanstack_router::is_tanstack_route_options;
use crate::shared::node_helpers::{strip_quotes, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// What stands in one pair of brackets, or the node itself.
fn without_brackets(node: Node<'_>) -> Option<Node<'_>> {
    if node.is(kinds().parenthesized_expression) {
        node.named_child(0)
    } else {
        Some(node)
    }
}

/// `<Page />`, perhaps in brackets.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#isJsxValue@6e67f758a860
fn is_jsx(value: Node) -> bool {
    without_brackets(value).is_some_and(is_element)
}

/// Whether a value counts for a key.
type Counts = fn(Node) -> bool;

/// The keys that make an object a route, and whether a value is one that the key takes there.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#ROUTE_CONFIG_KEYS@543b6758ee2b
// port: src/extractors/plugins/javascript/routes/vue-router.ts#keyCounts@b8e41f9f3f77
// port: src/extractors/plugins/javascript/routes/vue-router.ts#NON_COMPONENT_VALUES@fc1d04823005
const ROUTE_KEYS: [(&str, Counts); 11] = [
    ("component", can_be_component),
    ("components", can_be_component),
    ("redirect", |_| true),
    ("beforeEnter", |_| true),
    ("loadComponent", |_| true),
    ("loadChildren", |_| true),
    ("redirectTo", |_| true),
    ("canActivate", |_| true),
    ("element", is_jsx),
    ("Component", |value| value.is(kinds().identifier) && is_capital(value.text())),
    ("lazy", |value| value.is_one_of(&[kinds().arrow_function, kinds().function_expression]) && value.text().contains("import(")),
];

fn can_be_component(value: Node) -> bool {
    let k = kinds();
    !value.is_one_of(&[k.string, k.number, k.true_word, k.false_word, k.null, k.undefined, k.object, k.array])
}

/// Whether an object is a route: it shows something or leads somewhere, or it has routes as its children.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#isRouteRecord@b82d512793e8
fn is_route_record(object: Node, depth: usize) -> bool {
    /// How many levels of children are looked at.
    const LEVELS: usize = 8;
    if ROUTE_KEYS.iter().any(|(key, counts)| property(object, key).is_some_and(counts)) {
        return true;
    }
    let children = property(object, "children").filter(|children| children.is(kinds().array) && depth <= LEVELS);
    children.is_some_and(|children| children.named_children().any(|child| child.is(kinds().object) && is_route_record(child, depth + 1)))
}

fn has_hole(template: Node) -> bool {
    template.named_children().any(|child| child.is(kinds().template_substitution))
}

/// A path that is written, or that a constant of this file holds.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#literalPath@950113ccf776
pub fn literal_path<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Text<'t>> {
    let k = kinds();
    let written = || Some(strip_quotes(value.text()).into());
    if value.is(k.string) || (value.is(k.template_string) && !has_hole(value)) {
        return written();
    }
    if !value.is(k.template_string) {
        return constant_path(index, value).map(Text::Borrowed);
    }
    let mut path = unquoted(value.text()).to_string();
    for hole in value.named_children().filter(|child| child.is(k.template_substitution)) {
        let Some(constant) = hole.named_child(0).and_then(|inner| constant_path(index, inner)) else { return written() };
        // The first place that reads so, with the signs of a replacement in the constant.
        path = dynamic(&format!("(?:{})", escape(hole.text())), "").ok()?.replace(&*path, constant);
    }
    Some(path.into())
}

/// `club?.path` as `club.path`, if a value is a name or a chain of them.
fn dotted<'t>(value: Node<'t>) -> Option<Text<'t>> {
    let name = Some(value).filter(|value| value.is_one_of(&[kinds().identifier, kinds().member_expression]))?.text();
    Some(if name.contains("?.") { name.replace("?.", ".").into() } else { name.into() })
}

/// A path that a constant of another module holds, as a hole with its name: `${paths.clubs}`.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#pathHole@d42cfcaf0396
pub fn path_hole<'t>(value: Node<'t>) -> Option<Text<'t>> {
    let name = dotted(value).filter(|name| js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$").test(&**name))?;
    Some(["${", &name, "}"].concat().into())
}

/// A path that a function makes of texts, as a hole with the call: `${clubUrl('players')}`.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#helperHole@89c30afbfccd
fn helper_hole<'t>(value: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let function = Some(value).filter(|value| value.is(k.call_expression))?.child_of(f.function, k.identifier)?;
    let mut texts = Vec::new();
    for argument in value.child(f.arguments)?.named_children().filter(|argument| !argument.is(k.comment)) {
        let is_text = argument.is(k.string) || (argument.is(k.template_string) && argument.named_child(0).is_none());
        let text = strip_quotes(argument.text());
        if !is_text || js_regex!(r#"['"`(){}\\]"#).test(text) {
            return None;
        }
        texts.push(["'", text, "'"].concat());
    }
    let is_given = !texts.is_empty();
    is_given.then(|| ["${", function.text(), "(", &texts.join(", "), ")}"].concat().into())
}

/// The path of a record, as far as this file says it.
pub fn path_of_record<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Text<'t>> {
    literal_path(index, value).or_else(|| helper_hole(value)).or_else(|| path_hole(value))
}

/// Whether a path stands for itself wherever it is: one from the root, or one that a function makes whole.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#isHelperHole@5075a71d4ed0
fn is_whole(path: &str) -> bool {
    path.starts_with('/') || js_regex!(r"^\$\{[A-Za-z_$][\w$]*\(").test(path)
}

/// The texts that the constants at the top of the file hold, by their names with dots: `PATHS.admin.users`.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#fileConsts@6177821e191a
pub fn route_constants_of<'t>(index: &Index<'t>) -> LookupMap<Text<'t>, &'t str> {
    let mut constants = LookupMap::new();
    for declared in declared_at_top(index).filter(|declared| declared.is_const) {
        let (name, value) = (declared.declarator.child_of(fields().name, kinds().identifier), declared.declarator.child(fields().value));
        if let (Some(name), Some(value)) = (name, value) {
            add_constants(&mut constants, name.text().into(), value, 0);
        }
    }
    constants
}

fn add_constants<'t>(constants: &mut LookupMap<Text<'t>, &'t str>, name: Text<'t>, value: Node<'t>, depth: usize) {
    /// How many objects stand in each other.
    const LEVELS: usize = 3;
    let k = kinds();
    let Some(value) = untyped(value) else { return };
    if value.is(k.string) || (value.is(k.template_string) && !has_hole(value)) {
        constants.insert(name, strip_quotes(value.text()));
    } else if value.is(k.object) && depth < LEVELS {
        for pair in pairs(value) {
            let key = pair.child(fields().key).filter(|key| key.is_one_of(&[k.property_identifier, k.string]));
            if let (Some(key), Some(value)) = (key, pair.child(fields().value)) {
                add_constants(constants, [&name, ".", strip_quotes(key.text())].concat().into(), value, depth + 1);
            }
        }
    }
}

// port: src/extractors/plugins/javascript/routes/vue-router.ts#constPath@3e46513334d2
fn constant_path<'t>(index: &Index<'t>, value: Node<'t>) -> Option<&'t str> {
    index.route_constants().get(&*dotted(value)?).copied()
}

/// The pair `children: […]` in whose array an object stands.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#isNested@efa7e3bffe14
fn children_pair<'t>(object: Node<'t>) -> Option<Node<'t>> {
    let pair = object.parent().filter(|array| array.is(kinds().array))?.parent()?;
    Some(pair).filter(|pair| pair.is(kinds().pair) && pair.text_of(fields().key) == Some("children"))
}

/// The path of the route among whose children an object stands, with the paths around that.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#parentPath@82ac9c5d6a5c
fn parent_path<'t>(index: &Index<'t>, object: Node<'t>) -> Option<Text<'t>> {
    let parent = children_pair(object)?.parent().filter(|parent| parent.is(kinds().object))?;
    let Some(value) = property(parent, "path") else {
        // A route without a path adds none. One that stands under no other is the root.
        return parent_path(index, parent).or_else(|| children_pair(parent).is_none().then(Text::default));
    };
    let own = path_of_record(index, value)?;
    if is_whole(&own) {
        return Some(own);
    }
    Some(match parent_path(index, parent) {
        Some(above) => join_child(above, own),
        None => own,
    })
}

/// The path that an object takes from a route of this file which it spreads: `{ ...clubRoute, children }`.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#spreadPath@f0bdb230c2ae
fn spread_path<'t>(index: &Index<'t>, object: Node<'t>) -> Option<&'t str> {
    let spreads = object.named_children().filter(|child| child.is(kinds().spread_element)).filter_map(|spread| spread.named_child(0));
    let mut names = spreads.filter(|name| name.is(kinds().identifier));
    names.find_map(|name| index.route_constants().get(&*[name.text(), ".path"].concat()).copied())
}

// port: src/extractors/plugins/javascript/routes/vue-router.ts#joinChild@41649a7ab3aa
fn join_child<'t>(parent: Text<'t>, child: Text<'t>) -> Text<'t> {
    if is_whole(&child) {
        return child;
    }
    if child.is_empty() {
        return parent;
    }
    // Under a root without a path a child is written as it is, as at the top.
    match parent.trim_end_matches('/') {
        "" if parent != "/" => child,
        head => [head, "/", &child].concat().into(),
    }
}

/// What the pairs of an object say of a route.
#[derive(Default)]
struct Record<'t> {
    path: Option<Text<'t>>,
    handler: Option<&'t str>,
    component: Option<&'t str>,
    /// Whether it is at the path of the route around it.
    is_index: bool,
    /// Where it sends the reader: empty when that is computed.
    redirect: Option<&'t str>,
    /// The module whose routes stand under this one.
    children_module: Option<&'t str>,
    props: Option<PropsFromRoute<'t>>,
    name: Option<&'t str>,
}

impl<'t> Record<'t> {
    fn show(&mut self, shown: Shown<'t>) {
        self.handler = Some(shown.name);
        self.component = Some(shown.specifier);
    }

    /// Reads one key of the object.
    ///
    // port: src/extractors/plugins/javascript/routes/vue-router.ts#componentSpecifier@3df3c70bcce0
    fn read(&mut self, index: &Index<'t>, key: &str, value: Node<'t>) {
        let k = kinds();
        match key {
            "path" => self.path = path_of_record(index, value),
            "component" | "loadComponent" => {
                self.handler = Some(component_handler(value));
                self.component = imported_module(value.text()).or_else(|| value.is(k.identifier).then(|| value.text()));
            }
            "loadChildren" => self.children_module = imported_module(value.text()),
            "redirect" | "redirectTo" => self.redirect = Some(if value.is(k.string) { strip_quotes(value.text()) } else { "" }),
            "element" if is_jsx(value) => match redirect_target_of(value) {
                Some(target) => self.redirect = Some(target),
                None => component_of(value).into_iter().for_each(|shown| self.show(shown)),
            },
            "Component" if value.is(k.identifier) => self.show(Shown { name: value.text(), specifier: value.text() }),
            "lazy" if self.handler.is_none() => imported_module(value.text()).into_iter().for_each(|from| self.show(Shown::loaded_from(from))),
            "props" => self.props = props_from_route(index, value),
            "index" if value.text() == "true" => self.is_index = true,
            "name" => {
                let name = strip_quotes(value.text());
                if value.is(k.string) {
                    self.name = Some(name);
                }
                self.handler = self.handler.or(Some(name));
            }
            _ => {}
        }
    }
}

// port: src/extractors/plugins/javascript/routes/vue-router.ts#visitVueRouterRoute@63a18983cfd0
// port: src/extractors/plugins/javascript/routes/vue-router.ts#ANGULAR_LOAD_CHILDREN_FACT@f2227c832148
pub fn visit_vue_router_route<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>, facts: &mut Vec<RouteFact<'t>>) {
    if !node.is(kinds().object) || is_tanstack_route_options(node) {
        return;
    }
    let mut record = Record::default();
    for pair in pairs(node) {
        if let (Some(key), Some(value)) = (pair.text_of(fields().key), pair.child(fields().value)) {
            record.read(index, key, value);
        }
    }
    let is_at_parent = record.is_index && record.path.is_none();
    if is_at_parent && is_route_record(node, 0) {
        record.path = match parent_path(index, node) {
            Some(above) if !above.is_empty() => Some(above),
            None if children_pair(node).is_some() => None,
            _ => Some("/".into()),
        };
    }
    let line = index.line(node);
    if record.path.is_some() && is_route_record(node, 0) {
        if let Some(above) = if is_at_parent { None } else { parent_path(index, node) } {
            record.path = record.path.map(|path| join_child(above, path));
        }
        let has_component = record.component.is_some();
        routes.push(Route {
            path: record.path.clone().unwrap_or_default(),
            kind: "frontend",
            handler: record.handler.map(Text::Borrowed),
            component_path: Some(record.component.map(Text::Borrowed)),
            props_from_route: record.props.filter(|_| has_component),
            // One that shows something and sends the reader on is a page.
            redirect_to: record.redirect.filter(|_| !has_component).map(Text::Borrowed),
            name: record.name.filter(|name| !name.is_empty()).map(Text::Borrowed),
            line,
            ..Route::default()
        });
        if let Some(module) = record.children_module {
            let data = Json(Writer::text_of(|out| out.text(module)));
            facts.push(RouteFact { kind: "angular-load-children", line, owner: None, data });
        }
    }
    let arrays = property(node, "children").map(arrays_among).unwrap_or_default();
    if arrays.is_empty() {
        return;
    }
    let spread = spread_path(index, node);
    if record.path.is_some() || spread.is_some() || children_pair(node).is_some() || property(node, "element").is_some() {
        let above = record.path.or(spread.map(Text::Borrowed)).or_else(|| parent_path(index, node));
        let prefix = above.filter(|above| !above.is_empty());
        let map = |array| RouteMap { array, path_prop: "path", prefix: prefix.clone(), ..RouteMap::default() };
        facts.extend(arrays.into_iter().map(|array| map(array).fact(line)));
    }
}

/// The arrays and the routes that stand under a route by their names: `children: clubs`, `children: [...clubs, playerRoute]`.
fn arrays_among<'t>(children: Node<'t>) -> Vec<&'t str> {
    let k = kinds();
    if children.is(k.identifier) {
        return vec![children.text()];
    }
    let listed = Some(children).filter(|children| children.is(k.array)).into_iter().flat_map(Node::named_children);
    let named = listed.filter_map(|child| if child.is(k.spread_element) { child.named_child(0) } else { Some(child) });
    named.filter(|name| name.is(k.identifier)).map(Node::text).collect()
}

/// What a route gives its component from the address: each parameter under its own name with `true`, or what a function reads,
/// `route => ({ clubId: Number(route.params.id) })`.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#routeProps@fa2a9b1e14c4
fn props_from_route<'t>(index: &Index<'t>, value: Node<'t>) -> Option<PropsFromRoute<'t>> {
    let (k, f) = (kinds(), fields());
    if value.is(k.true_word) {
        return Some(PropsFromRoute::All);
    }
    if !value.is_one_of(&[k.arrow_function, k.function_expression]) {
        return None;
    }
    let listed = || value.child(f.parameters)?.named_children().find(|parameter| !parameter.is(k.comment));
    let first = value.child(f.parameter).or_else(listed)?;
    let pattern = first.child(f.pattern).unwrap_or(first);
    // What the values of the address are read from: `route.params`, or `params` alone when the function takes it apart.
    let is_taken = |name: &str| pattern.named_children().any(|part| part.is(k.shorthand_property_identifier_pattern) && part.text() == name);
    let kind_of = |head: &str| {
        let part = if pattern.is(k.identifier) {
            head.strip_prefix(pattern.text())?.strip_prefix('.')?
        } else {
            Some(head).filter(|head| pattern.is(k.object_pattern) && is_taken(head))?
        };
        match part {
            "params" => Some("route-param"),
            "query" => Some("query-param"),
            _ => None,
        }
    };
    let object = returned_by(value).filter(|object| object.is(k.object))?;
    let mut props = Vec::new();
    for pair in pairs(object) {
        let (Some(prop), Some(value)) = (pair.text_of(f.key).map(key_of_text), pair.child(f.value)) else { continue };
        let source = unwrap(index, value).0.text();
        let read = without_space(source);
        let Some((kind, name)) = read.rsplit_once('.').and_then(|(head, name)| Some((kind_of(head)?, name))) else { continue };
        if js_regex!(r"^[\w$]+$").test(prop) {
            props.push(PropFromRoute { prop: prop.into(), kind, name: name.to_string().into() });
        }
    }
    let has_props = !props.is_empty();
    has_props.then_some(PropsFromRoute::These(props))
}

/// What a function returns first, without the brackets around it.
fn returned_by(function: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let body = without_brackets(function.child(fields().body)?)?;
    if !body.is(k.statement_block) {
        return Some(body);
    }
    without_brackets(body.named_children().find(|child| child.is(k.return_statement))?.named_child(0)?)
}

/// The name of the component of a route: the class in `import("./club").then((m) => m.ClubPage)`, the file of one that is
/// loaded late, or what is written.
///
// port: src/extractors/plugins/javascript/routes/vue-router.ts#componentHandler@0dddbd3cfa16
fn component_handler(value: Node<'_>) -> &str {
    let text = value.text();
    let class = js_regex!(r"\.then\s*\(\s*\(?\s*(?:\w+|\{[^}]*\})\s*\)?\s*=>\s*[\w$]*\.?([A-Z][\w$]*)").exec(text, 0);
    let class = class.and_then(|class| class.get(1));
    class.or_else(|| imported_module(text).map(|from| Shown::loaded_from(from).name)).unwrap_or(text)
}
