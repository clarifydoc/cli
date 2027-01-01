//! Servers that look at the method and the path themselves.
//!
//! ```text
//! http.createServer((req, res) => { if (req.url === "/clubs" && req.method === "GET") listClubs(res); });
//! ```
//!
//! Such an `if` is a route, and what it does the calls of it. In a listener of `createServer` a path is enough. A function
//! elsewhere is given a request as well, and there a route needs its method too. The last form is a table of paths, methods and
//! handlers that a loop goes through.

use std::rc::Rc;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::express::{is_route_path, method_of};
use super::options::option;
use crate::index::Index;
use crate::records::{Route, Text};
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::{declares_variables, first_given, given, strip_quotes, unwrap_parenthesized};
use crate::syntax::{fields, kinds, Steps};

mod more {
    file_tree::kinds! { crate::family(); kinds: switch_statement, string_fragment; fields: ; }
}

/// The parts of a text that is put together are not followed further. No path is that long.
const LONGEST_TEXT: usize = 16_384;

/// A file that may have such a server: a listener, a method and a path that are compared, or a table whose handlers are called.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#mayDispatchByHand@797a718998de
// port: src/extractors/plugins/javascript/routes/node-http.ts#VERB_COMPARE@7e47b007ea2f
// port: src/extractors/plugins/javascript/routes/node-http.ts#PATH_COMPARE@33c541bd39dc
pub fn may_dispatch_by_hand(text: &str) -> bool {
    let compares_method = || js_regex!(r#"\.method\s*[=!]==?\s*["'`][A-Za-z]+["'`]|["'`][A-Za-z]+["'`]\s*[=!]==?\s*\w+\.method\b"#).test(text);
    let compares_path = || {
        js_regex!(r#"\b(?:pathname|url|route|urlPath|reqPath|requestPath)\b\s*[=!]==?\s*(?:["'`]\/|`|[A-Z_][A-Z0-9_]*\b)|\.(?:match|test|exec)\(|["'`]\/[^"'`]*["'`]\s*[=!]==?\s*\w"#)
            .test(text)
    };
    text.contains("createServer(")
        || (compares_method() && compares_path())
        || (text.contains(".handler(") && js_regex!(r"\.method\b").test(text) && js_regex!(r"\.path\b").test(text))
}

// port: src/extractors/plugins/javascript/routes/node-http.ts#FUNCTION_TYPES@c4266ed5ebce
fn is_request_function(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.arrow_function, k.function_expression, k.function_declaration, k.method_definition])
}

/// The names that a file gives a text to.
type Constants<'t> = LookupMap<&'t str, Text<'t>>;

type Methods = Rc<[&'static str]>;

/// What a condition says of the request.
#[derive(Clone, Default)]
struct Told<'t> {
    /// Nothing where no method is named. An empty list where none can be the right one.
    methods: Option<Methods>,
    path: Option<Text<'t>>,
}

/// The function whose conditions are read.
struct Scope<'a, 't> {
    index: &'a Index<'t>,
    constants: &'a Constants<'t>,
    function: Node<'t>,
    /// The name that the request has there.
    request: &'t str,
    /// Whether a path without a method is a route.
    is_listener: bool,
}

/// Adds the routes that the file serves by hand.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#extractNodeHttpRoutes@ad1500621e30
pub fn extract_node_http_routes<'t>(index: &Index<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let mut listeners: Vec<Node> = Vec::new();
    let mut tables: Vec<&str> = Vec::new();
    let mut calls_handler = false;
    let mut functions: Option<LookupMap<&str, Node>> = None;
    for node in index.of_kinds(&[k.call_expression, k.for_in_statement]) {
        let walked = if node.is(k.for_in_statement) {
            walked_by_loop(index, node)
        } else {
            let Some(callee) = node.child(f.function) else { continue };
            let member = Some(callee).filter(|callee| callee.is(k.member_expression));
            match (member.is_some(), member.map_or(Some(callee.text()), |member| member.text_of(f.property))) {
                (_, Some("createServer")) => {
                    let listener = listener_of(node, functions.get_or_insert_with(|| functions_at_top(index)));
                    listeners.extend(listener.filter(|listener| !listeners.contains(listener)));
                    None
                }
                (true, Some("handler")) => {
                    calls_handler = true;
                    None
                }
                (true, Some("find")) => walked_by_find(index, node, callee),
                _ => None,
            }
        };
        tables.extend(walked.filter(|name| !tables.contains(name)));
    }

    let constants = file_constants(index);
    let mut rows: Vec<Route> = Vec::new();
    for function in &listeners {
        if let Some(request) = first_parameter(*function).filter(|name| !name.is_empty()) {
            Scope { index, constants: &constants, function: *function, request, is_listener: true }.read(&mut rows);
        }
    }
    let functions = index.of_kinds(&[k.arrow_function, k.function_expression, k.function_declaration, k.method_definition]);
    for function in functions.into_iter().filter(|function| !listeners.contains(function)) {
        let given = function.child(f.parameters).into_iter().flat_map(Node::named_children).take(3);
        for request in given.filter(|given| given.is(k.identifier)).map(Node::text) {
            if function.text().contains(&[request, ".method"].concat()) {
                Scope { index, constants: &constants, function, request, is_listener: false }.read(&mut rows);
            }
        }
    }
    if calls_handler && !tables.is_empty() {
        read_tables(index, &tables, &constants, &mut rows);
    }

    // A path that is served for one method is not served for all of them.
    let with_method: LookupSet<Text> = rows.iter().filter(|row| !is_for_all(row)).map(|row| row.path.clone()).collect();
    let mut seen: LookupSet<(Option<Text>, Text)> = LookupSet::default();
    rows.retain(|row| !(is_for_all(row) && with_method.contains(&row.path)) && seen.insert((row.http_method.clone(), row.path.clone())));
    routes.extend(rows);
}

fn is_for_all(row: &Route) -> bool {
    row.http_method.as_deref() == Some("ALL")
}

/// The functions that stand at the top of a file by name, the first of each.
fn functions_at_top<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut functions = LookupMap::default();
    for statement in index.tree.root().named_children() {
        // The first part of an `export`, a comment or a decorator too: not what `declared_by` answers.
        let Some(declaration) = (if statement.is(k.export_statement) { statement.named_child(0) } else { Some(statement) }) else { continue };
        if declaration.is(k.function_declaration) {
            declaration.text_of(f.name).into_iter().for_each(|name| _ = functions.entry(name).or_insert(declaration));
        } else if declares_variables(declaration) {
            for declarator in declaration.named_children() {
                let function = declarator.child(f.value).filter(|value| is_request_function(*value));
                if let Some((name, function)) = declarator.text_of(f.name).zip(function) {
                    functions.entry(name).or_insert(function);
                }
            }
        }
    }
    functions
}

/// What `createServer` is given to answer with: a function, or the name of one of the file.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#listenerOf@d9fb9b13004b
fn listener_of<'t>(call: Node<'t>, functions: &LookupMap<&'t str, Node<'t>>) -> Option<Node<'t>> {
    let named = || given(call).filter(|given| given.is(kinds().identifier)).last().and_then(|name| functions.get(name.text()).copied());
    given(call).find(|given| is_request_function(*given)).or_else(named)
}

// port: src/extractors/plugins/javascript/routes/node-http.ts#firstParamName@65a16088fec8
fn first_parameter<'t>(function: Node<'t>) -> Option<&'t str> {
    let f = fields();
    let first = match function.child(f.parameters) {
        Some(list) => list.named_child(0)?,
        None => function.child(f.parameter)?,
    };
    let name = if first.is(kinds().identifier) { first } else { first.child(f.pattern)? };
    name.is(kinds().identifier).then(|| name.text())
}

/// `routes.find((route) => route.method === req.method && route.path === pathname)`.
fn walked_by_find<'t>(index: &Index<'t>, call: Node<'t>, callee: Node<'t>) -> Option<&'t str> {
    let f = fields();
    let table = callee.child_of(f.object, kinds().identifier)?;
    let test = first_given(call).filter(|given| is_request_function(*given))?;
    let entry = first_parameter(test).filter(|name| !name.is_empty())?;
    compares_both(index, test, entry).then(|| table.text())
}

/// `for (const route of routes) if (route.method === req.method && route.path === pathname) …`.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#loopVariable@25f026302427
fn walked_by_loop<'t>(index: &Index<'t>, node: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let table = node.child_of(f.right, k.identifier).filter(|_| node.text_of(f.operator) == Some("of"))?;
    let left = node.child(f.left)?;
    let entry = if left.is(k.identifier) { left } else { left.named_children().find(|child| child.is(k.identifier))? };
    let body = node.child(f.body).filter(|_| !entry.text().is_empty())?;
    compares_both(index, body, entry.text()).then(|| table.text())
}

/// Whether the method of an entry is compared, and its path.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#comparesBothFields@2caffb6a3be5
fn compares_both<'t>(index: &Index<'t>, scope: Node<'t>, entry: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let is_equality = |node: &Node| matches!(node.text_of(f.operator), Some("===" | "=="));
    let sides = index.below(scope, k.binary_expression).filter(is_equality).flat_map(|node| [node.child(f.left), node.child(f.right)]);
    let compared = sides.flatten().filter(|side| side.is(k.member_expression) && side.text_of(f.object) == Some(entry));
    let (mut method, mut path) = (false, false);
    for name in compared.filter_map(|side| side.text_of(f.property)) {
        method |= name == "method";
        path |= name == "path";
    }
    method && path
}

/// The texts of the names that are declared once in the file.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#fileConstants@cb41d746eb8d
fn file_constants<'t>(index: &Index<'t>) -> Constants<'t> {
    let (k, f) = (kinds(), fields());
    let named = || index.of(k.variable_declarator).filter_map(|declarator| Some((declarator.child_of(f.name, k.identifier)?.text(), declarator)));
    let mut times: LookupMap<&str, usize> = LookupMap::default();
    named().for_each(|(name, _)| *times.entry(name).or_default() += 1);
    let mut constants = Constants::default();
    for (name, declarator) in named().filter(|(name, _)| times.get(name) == Some(&1)) {
        if let Some(text) = declarator.child(f.value).and_then(|value| resolve_string(value, &constants)) {
            constants.insert(name, text);
        }
    }
    constants
}

/// A text that the file states: a literal, a constant, and what `+` and a template put together of those.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#resolveString@d3e0674eb7f4
fn resolve_string<'t>(node: Node<'t>, constants: &Constants<'t>) -> Option<Text<'t>> {
    let (k, f, m) = (kinds(), fields(), more::kinds());
    let mut whole: Option<Text> = None;
    // Units of UTF-16, as TypeScript counts them.
    let mut length = 0;
    let mut waiting = vec![node];
    while let Some(node) = waiting.pop() {
        let node = unwrap_parenthesized(node)?;
        let part: Text = if node.is(k.string) {
            strip_quotes(node.text()).into()
        } else if node.is(k.identifier) {
            constants.get(node.text())?.clone()
        } else if node.is(m.string_fragment) {
            node.text().into()
        } else if node.is(k.template_string) {
            let first = waiting.len();
            for part in node.named_children().filter(|part| !part.is(k.comment)) {
                waiting.push(match part {
                    part if part.is(k.template_substitution) => part.named_child(0)?,
                    part if part.is(m.string_fragment) => part,
                    _ => return None,
                });
            }
            waiting[first..].reverse();
            "".into()
        } else if node.is(k.binary_expression) && node.text_of(f.operator) == Some("+") {
            waiting.extend([node.child(f.right)?, node.child(f.left)?]);
            continue;
        } else {
            return None;
        };
        length += part.encode_utf16().count();
        whole = Some(match whole {
            Some(whole) if part.is_empty() => whole,
            Some(whole) if !whole.is_empty() => {
                let mut whole = whole.into_owned();
                whole.push_str(&part);
                whole.into()
            }
            _ => part,
        });
        if !waiting.is_empty() && length > LONGEST_TEXT {
            return None;
        }
    }
    whole
}

/// The path of a pattern from its start to its end, whose groups are one part each: `^\/clubs\/([^/]+)$` is `/clubs/{param}`.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#regexPath@bac9f536e985
// port: src/extractors/plugins/javascript/routes/node-http.ts#SEGMENT_GROUP@3da8a3651352
fn regex_path(pattern: &str) -> Option<String> {
    let inner = pattern.strip_prefix('^').filter(|inner| inner.starts_with("\\/") || inner.starts_with('/'))?;
    let body = js_regex!(r"\\?\/\?\$$").replace(inner, "");
    let body = body.strip_suffix('$').unwrap_or(&body);
    if body == inner {
        return None;
    }
    let mut path = String::new();
    let mut rest = body;
    while let Some(first) = rest.chars().next() {
        let taken = if first == '(' {
            path.push_str("{param}");
            js_regex!(r"^\((?:\?:)?(?:\[\^\\?\/\]|\\[dw]|\[(?!\^)[^\]/.]*\])[+*]?\)").exec(rest, 0)?.end()
        } else if rest.starts_with("\\/") || rest.starts_with("\\.") {
            path.push_str(&rest[1..2]);
            2
        } else if first.is_ascii_alphanumeric() || matches!(first, '_' | '-' | '/') {
            path.push(first);
            1
        } else {
            return None;
        };
        rest = &rest[taken..];
    }
    Some(path).filter(|path| path.starts_with('/') && path != "/")
}

/// The pattern of `/…/`.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#regexOf@b4cb93b9244f
fn pattern_of(node: Node<'_>) -> Option<&str> {
    unwrap_parenthesized(node).filter(|node| node.is(kinds().regex))?.text_of(fields().pattern)
}

/// Which side of an `if` or a `case` is read next, and the methods that the conditions around it let through.
type Waiting<'t> = (Node<'t>, Option<Methods>);

impl<'t> Scope<'_, 't> {
    /// Reads the conditions of the function. A function inside it answers no request of its own.
    ///
    // port: src/extractors/plugins/javascript/routes/node-http.ts#scanFunction@117b9e9a88ca
    fn read(&self, rows: &mut Vec<Route<'t>>) {
        let (k, f, m) = (kinds(), fields(), more::kinds());
        let mut waiting: Vec<Waiting> = vec![(self.function, None)];
        while let Some((node, around)) = waiting.pop() {
            if node != self.function && is_request_function(node) {
                continue;
            }
            if node.is(k.if_statement) {
                let told = node.child(f.condition).map(|condition| self.told_by(condition)).unwrap_or_default();
                let methods = told.methods.or_else(|| around.clone());
                let consequence = node.child(f.consequence);
                if let Some(path) = &told.path {
                    self.add(path, methods.as_deref(), consequence, node, rows);
                }
                // The `else` is not for the method of the `if`.
                waiting.extend(node.child(f.alternative).map(|alternative| (alternative, around)));
                waiting.extend(consequence.map(|consequence| (consequence, methods)));
                continue;
            }
            if node.is(m.switch_statement) && node.child(f.value).and_then(unwrap_parenthesized).is_some_and(|value| self.is_path(value)) {
                for case in node.child(f.body).into_iter().flat_map(Node::named_children).filter(|case| case.is(k.switch_case)) {
                    if let Some(path) = case.child(f.value).and_then(|value| resolve_string(value, self.constants)) {
                        self.add(&path, around.as_deref(), Some(case), case, rows);
                    }
                }
            }
            let first = waiting.len();
            waiting.extend(node.named_children().map(|child| (child, around.clone())));
            waiting[first..].reverse();
        }
    }

    /// Adds a route for each of the methods. `/` alone is none: too much else is compared with it.
    ///
    // port: src/extractors/plugins/javascript/routes/node-http.ts#route@a8d52c0d2f1a
    // port: src/extractors/plugins/javascript/routes/node-http.ts#servable@820ffe1e0c0c
    fn add(&self, path: &Text<'t>, methods: Option<&[&'static str]>, body: Option<Node<'t>>, at: Node<'t>, rows: &mut Vec<Route<'t>>) {
        let methods = methods.unwrap_or(if self.is_listener { &["ALL"] } else { &[] });
        if methods.is_empty() || !is_served(path) {
            return;
        }
        let calls = body.map(|body| collect_call_names(self.index, body)).unwrap_or_default();
        rows.extend(methods.iter().map(|method| Route {
            path: path.clone(),
            http_method: Some((*method).into()),
            kind: "api",
            calls: calls.clone(),
            line: self.index.line(at),
            ..Route::default()
        }));
    }

    /// `req.url`, or a value with the name of a path. `path` alone is mostly the module of Node.
    ///
    // port: src/extractors/plugins/javascript/routes/node-http.ts#isPathExpr@c3dfaecd9894
    // port: src/extractors/plugins/javascript/routes/node-http.ts#PATH_NAME@b3b3af62a2dd
    fn is_path(&self, node: Node) -> bool {
        let (k, f) = (kinds(), fields());
        if node.is(k.identifier) {
            return matches!(node.text(), "pathname" | "url" | "route" | "urlPath" | "reqPath" | "requestPath");
        }
        node.is(k.member_expression)
            && match node.text_of(f.property) {
                Some("url") => node.text_of(f.object) == Some(self.request),
                name => name == Some("pathname"),
            }
    }

    // port: src/extractors/plugins/javascript/routes/node-http.ts#isMethodExpr@a8a312f0e761
    fn is_method(&self, node: Node) -> bool {
        let f = fields();
        node.is(kinds().member_expression) && node.text_of(f.object) == Some(self.request) && node.text_of(f.property) == Some("method")
    }

    /// What a condition says: with `&&` both sides count, with `||` only methods on both sides, and `!` turns a comparison round.
    ///
    // port: src/extractors/plugins/javascript/routes/node-http.ts#factsOf@6b62a8b361cd
    fn told_by(&self, condition: Node<'t>) -> Told<'t> {
        enum Step<'t> {
            Read(Node<'t>),
            Both,
            Either,
        }
        let (k, f) = (kinds(), fields());
        let mut steps = vec![Step::Read(condition)];
        let mut told: Vec<Told> = Vec::new();
        while let Some(step) = steps.pop() {
            let Step::Read(node) = step else {
                let (right, left) = (told.pop().unwrap_or_default(), told.pop().unwrap_or_default());
                told.push(if matches!(step, Step::Both) { both(left, right) } else { either(left, right) });
                continue;
            };
            let mut node = unwrap_parenthesized(node);
            let mut is_turned = false;
            while let Some(negation) = node.filter(|node| node.is(k.unary_expression)) {
                node = negation.child(f.argument).filter(|_| negation.text_of(f.operator) == Some("!")).and_then(unwrap_parenthesized);
                is_turned = !is_turned;
            }
            let Some(node) = node else {
                told.push(Told::default());
                continue;
            };
            let joins = if node.is(k.binary_expression) { node.text_of(f.operator).filter(|operator| matches!(*operator, "&&" | "||")) } else { None };
            if let (Some(operator), Some(left), Some(right), false) = (joins, node.child(f.left), node.child(f.right), is_turned) {
                steps.push(if operator == "&&" { Step::Both } else { Step::Either });
                steps.extend([Step::Read(right), Step::Read(left)]);
            } else {
                told.push(self.told_by_one(node, is_turned).unwrap_or_default());
            }
        }
        told.pop().unwrap_or_default()
    }

    /// What a comparison or a pattern says.
    fn told_by_one(&self, node: Node<'t>, is_turned: bool) -> Option<Told<'t>> {
        let (k, f) = (kinds(), fields());
        if node.is(k.call_expression) {
            let path = self.path_of_pattern(node).filter(|_| !is_turned)?;
            return Some(Told { methods: None, path: Some(path.into()) });
        }
        let is_equality = match node.text_of(f.operator).filter(|_| node.is(k.binary_expression))? {
            "===" | "==" => true,
            "!==" | "!=" => false,
            _ => return None,
        };
        if is_equality == is_turned {
            return None;
        }
        let (left, right) = (node.child(f.left)?, node.child(f.right)?);
        [(left, right), (right, left)].into_iter().find_map(|(asked, value)| {
            let value = resolve_string(value, self.constants)?;
            let asked = unwrap_parenthesized(asked)?;
            if self.is_method(asked) {
                return Some(Told { methods: Some(method_of(&value.to_lowercase()).into_iter().collect()), path: None });
            }
            self.is_path(asked).then_some(Told { methods: None, path: Some(value) })
        })
    }

    /// `pathname.match(/^\/clubs$/)`, `/^\/clubs$/.test(pathname)`.
    ///
    // port: src/extractors/plugins/javascript/routes/node-http.ts#pathOfRegexCall@e162e8953542
    fn path_of_pattern(&self, call: Node<'t>) -> Option<String> {
        let f = fields();
        let callee = call.child_of(f.function, kinds().member_expression)?;
        let (object, given) = (callee.child(f.object)?, first_given(call)?);
        let (asked, pattern) = match callee.text_of(f.property)? {
            "match" => (object, given),
            "test" | "exec" => (given, object),
            _ => return None,
        };
        unwrap_parenthesized(asked).filter(|asked| self.is_path(*asked))?;
        regex_path(pattern_of(pattern)?)
    }
}

fn is_served(path: &str) -> bool {
    is_route_path(path) && path != "/"
}

/// Two conditions that both hold. Two paths, or methods without a common one, leave nothing.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#intersect@bef2a7d052a0
fn both<'t>(left: Told<'t>, right: Told<'t>) -> Told<'t> {
    if left.path.is_some() && right.path.is_some() && left.path != right.path {
        return Told { methods: Some(Rc::new([])), path: None };
    }
    let methods = match (left.methods, right.methods) {
        (Some(left), Some(right)) => Some(left.iter().copied().filter(|method| right.contains(method)).collect()),
        (left, right) => left.or(right),
    };
    Told { methods, path: left.path.or(right.path) }
}

/// Two conditions of which one holds: that says something only of methods.
fn either<'t>(left: Told<'t>, right: Told<'t>) -> Told<'t> {
    let (Told { methods: Some(left), path: None }, Told { methods: Some(right), path: None }) = (left, right) else { return Told::default() };
    let more = right.iter().filter(|method| !left.contains(method));
    Told { methods: Some(left.iter().chain(more).copied().collect()), path: None }
}

/// The entries of the tables that a loop goes through: `{ path: "/clubs", method: "GET", handler: listClubs }`.
///
// port: src/extractors/plugins/javascript/routes/node-http.ts#tableEntries@6c8f3f43582e
fn read_tables<'t>(index: &Index<'t>, tables: &[&'t str], constants: &Constants<'t>, rows: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    // The list of each name, nothing for a name that is declared twice.
    let mut lists: LookupMap<&str, Option<Node>> = LookupMap::default();
    for declarator in index.of(k.variable_declarator) {
        let Some(name) = declarator.child_of(f.name, k.identifier).map(Node::text) else { continue };
        let list = declarator.child_of(f.value, k.array).filter(|_| !lists.contains_key(name));
        lists.insert(name, list);
    }
    for list in tables.iter().filter_map(|name| *lists.get(name)?) {
        for entry in list.named_children().filter(|entry| entry.is(k.object)) {
            let text = |key| option(entry, key).and_then(|value| resolve_string(value, constants));
            let handler = option(entry, "handler").and_then(|handler| match handler {
                handler if handler.is(k.identifier) => Some(handler.text()),
                handler if handler.is(k.member_expression) => handler.text_of(f.property),
                _ => None,
            });
            let method = text("method").and_then(|method| method_of(&method.to_lowercase()));
            let (Some(path), Some(method), Some(handler)) = (text("path").filter(|path| is_served(path)), method, handler) else { continue };
            if handler.is_empty() {
                continue;
            }
            rows.push(Route {
                path,
                http_method: Some(method.into()),
                kind: "api",
                handler: Some(handler.into()),
                line: index.line(entry),
                ..Route::default()
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// The method and the path of each route, with its handler or the calls that it makes.
    fn told(text: &str) -> Vec<String> {
        assert!(may_dispatch_by_hand(text), "{text}");
        with_tree(text, |index| {
            let mut routes = Vec::new();
            extract_node_http_routes(index, &mut routes);
            let does = |route: &Route| {
                route.handler.as_deref().map_or_else(|| route.calls.iter().map(|call| &*call.name).collect::<Vec<_>>().join("+"), str::to_string)
            };
            routes.iter().map(|route| [route.http_method.as_deref().unwrap_or("-"), &*route.path, &does(route)].join(" ")).collect()
        })
    }

    /// What a listener with this body serves.
    fn served(body: &str) -> Vec<String> {
        told(&format!("const BASE = '/api', CARS = `${{BASE}}/cars`;\nhttp.createServer((req, res) => {{ {body} }});"))
    }

    #[test]
    fn a_file_may_look_at_requests() {
        let texts = [
            "createServer(serve)",
            "if (req.method === 'GET' && pathname == '/clubs') {}",
            "if ('GET' === req.method && /a/.test(url)) {}",
            "for (const a of b) if (a.method === c && a.path) a.handler(d);",
            "if (req.method === 'GET') {}",
            "if (pathname === '/clubs') {}",
        ];
        assert_eq!(texts.map(may_dispatch_by_hand), [true, true, true, true, false, false]);
    }

    #[test]
    fn a_condition_of_a_listener_is_a_route() {
        for (body, routes) in [
            ("if (req.url === '/clubs' && req.method === 'get') list();", vec!["GET /clubs list"]),
            ("if (CARS == pathname) { cars(); wash(); }", vec!["ALL /api/cars cars+wash"]),
            ("if (pathname === (BASE + `/x`) && (req.method === 'PUT' || 'PATCH' === req.method)) x();", vec!["PUT /api/x x", "PATCH /api/x x"]),
            ("if (req.method === 'POST') { if (url === '/a') a(); } else if (url === '/b') b();", vec!["POST /a a", "ALL /b b"]),
            ("if (req.method !== 'GET' || url === '/a') a();", vec![]),
            ("if (!(req.method !== 'GET') && url === '/a') a();", vec!["GET /a a"]),
            ("if (url === '/a' && pathname === '/b') a();", vec![]),
            ("if (req.method === 'GET' && req.method === 'PUT' && url === '/a') a();", vec![]),
            ("if (url === '/' || url === 'a' || other.url === '/b') a(); if (url === name) b();", vec![]),
            ("switch (pathname) { case '/a': a(); break; case BASE: b(); default: c(); }", vec!["ALL /a a", "ALL /api b"]),
            ("if (url === '/a') a(); if (url === '/a' && req.method === 'GET') b(); if (url === '/a' && req.method === 'GET') c();", vec!["GET /a b"]),
            (
                "if (/^\\/clubs\\/([^/]+)\\/?$/.test(pathname)) a(); if (url.match(/^\\/cars$/)) b(); if (/^\\/x$/.exec(name)) c();",
                vec!["ALL /clubs/{param} a", "ALL /cars b"],
            ),
            ("load((req) => { if (req.url === '/a') a(); });", vec![]),
        ] {
            assert_eq!(served(body), routes, "{body}");
        }
    }

    #[test]
    fn a_listener_may_have_a_name() {
        let text = "const serve = async (request) => { if (request.url === '/a') a(); };\nhttps.createServer({ key }, serve);\nexport function other(req) { if (req.method === 'GET' && req.url === '/b') b(); if (req.url === '/c') c(); }";
        let routes = told(text);
        // The parameters of TypeScript are no plain names, so only a listener is read there.
        assert_eq!(routes, ["ALL /a a"]);
    }

    #[test]
    fn a_table_that_a_loop_goes_through_is_routes() {
        let text = "const PRE = '/api';\nconst routes: Route[] = [\n  { method: 'get', path: '/clubs', handler: listClubs },\n  { method: 'POST', path: PRE + '/clubs', handler: club.add },\n  { method: 'PUT', path: name, handler: no }, { method: 'NONE', path: '/no', handler: no }, { path: '/no', handler: no }, ...more,\n];\nconst twice = [];\n{ const twice = [{ method: 'GET', path: '/no', handler: no }]; }\nfor (const row of routes) if (row.method === req.method && pathname == row.path) row.handler(req);\nfor (const row of twice) if (row.method === req.method && pathname == row.path) row.handler(req);";
        assert_eq!(told(text), ["GET /clubs listClubs", "POST /api/clubs add"]);
        let found = text.replacen(
            "for (const row of routes) if (row.method === req.method && pathname == row.path)",
            "const row = routes.find((row) => row.path === url && req.method === row.method);",
            1,
        );
        assert_eq!(told(&found).len(), 2);
        assert!(told(&found.replace("row.path === url", "row.path !== url").replace("for (", "while (")).is_empty());
    }

    #[test]
    fn a_pattern_is_the_path_of_its_parts() {
        for (pattern, path) in [
            (r"^\/clubs\/([^/]+)$", Some("/clubs/{param}")),
            (r"^\/v1\.0\/(\d+)\/?$", Some("/v1.0/{param}")),
            (r"^/a_b/(?:[a-z]+)/c$", Some("/a_b/{param}/c")),
            (r"^\/clubs", None),
            (r"\/clubs$", None),
            (r"^\/clubs\/(a|b)$", None),
            (r"^\/clubs\/.*$", None),
            (r"^\/$", None),
        ] {
            assert_eq!(regex_path(pattern).as_deref(), path, "{pattern}");
        }
    }

    #[test]
    fn a_condition_of_many_parts_is_read() {
        let many = 20_000;
        let condition = ["if (", &"req.method === 'GET' && ".repeat(many), "url === '/a') a();"].concat();
        assert_eq!(served(&condition), ["GET /a a"]);
        let turned = ["if (", &"!".repeat(many), "(req.method === 'GET') && url === '/a') a();"].concat();
        assert_eq!(served(&turned), ["GET /a a"]);
        let nested = ["if (req.method === 'GET') ".repeat(many / 10).as_str(), "if (url === '/a') a();"].concat();
        assert_eq!(served(&nested), ["GET /a a"]);
        // A path that is put together of so many parts is none.
        let long = ["const A = ", &"'/a' + ".repeat(many), "'/b';\ncreateServer((req) => { if (req.url === A) a(); });"].concat();
        assert!(told(&long).is_empty());
    }
}
