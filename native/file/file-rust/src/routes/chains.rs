//! Routers that are built in chains (`Router::new().route(…).nest(…)`), over the ends of lines.

use std::rc::Rc;

use file_core::{joined_path, Guard};
use file_program::{Forms, Route};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::trim;

use super::attributes::declared;
use super::guards::guard;
use super::scopes::Scopes;
use super::told::Routers;
use super::{goes_on, Balanced, Found};
use crate::nest_spans::{enclosing_prefix, nest_spans, NestSpan};
use crate::syntax::leaf;

/// What is known of the routers of a file behind the lines that were read.
pub struct Reading<'t> {
    forms: &'t Forms<'t>,
    pub found: Vec<Found<'t>>,
    pub routers: Routers<'t>,
    /// What is laid around a router where it is nested.
    pub layers: LookupMap<&'t str, Vec<Rc<Guard>>>,
    /// Each router that a variable holds, with its function.
    pub bound: Vec<(&'t str, &'t str)>,
    pub scopes: Scopes<'t>,
    /// The function that is read. Empty: none was declared yet.
    function: &'t str,
    /// The variables of the function that hold routers.
    variables: LookupMap<&'t str, &'t str>,
    chain: Option<Chain<'t>>,
    /// The function that each line declares.
    declares: Vec<Option<&'t str>>,
    /// The modules that are written in the file, once one was asked for.
    modules: Option<LookupSet<&'t str>>,
    spans: Vec<NestSpan<'t>>,
    /// The spans that began on the lines above.
    passed: usize,
}

/// A statement that builds a router, as far as it was read.
struct Chain<'t> {
    /// The places of its routes among those that were found.
    routes: Vec<usize>,
    nested: Vec<&'t str>,
    owner: &'t str,
    /// The variable that holds it when the statement is over.
    variable: Option<&'t str>,
}

/// A router that a line nests or merges.
struct Nested<'t> {
    prefix: String,
    path: &'t str,
    is_value: bool,
}

/// A route of a chain and the place of its bracket in the line.
struct Call<'t> {
    path: &'t str,
    arguments: &'t str,
    at: usize,
}

impl<'t> Reading<'t> {
    pub fn new(forms: &'t Forms<'t>) -> Self {
        // port: src/extractors/plugins/rust/routes.ts#FN_DEF_RE@4bd7333433f9
        let declares = |text: &'t str| js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)").first_group(text);
        Reading {
            forms,
            found: Vec::new(),
            routers: Routers::default(),
            layers: LookupMap::new(),
            bound: Vec::new(),
            scopes: Scopes::default(),
            function: "",
            variables: LookupMap::new(),
            chain: None,
            declares: forms.kept_from(0).map(declares).collect(),
            modules: None,
            spans: nest_spans(forms.kept_text),
            passed: 0,
        }
    }

    // port: src/extractors/plugins/rust/routes.ts#extractRustRoutes@5a3b537d8351
    pub fn read_line(&mut self, row: usize) {
        let line = self.forms.kept(row);
        let from = self.passed;
        let is_last = row + 1 == self.forms.count();
        self.passed += self.spans[from..].iter().take_while(|span| is_last || span.at < self.forms.start_of(row + 1)).count();
        if let Some(name) = self.declares[row] {
            self.function = name;
            self.chain = None;
            self.variables.clear();
        }
        if let Some(declared) = declared(self.forms, row) {
            for route in declared.routes {
                self.routers.own(route.line, self.function);
                self.found.push(Found { route, owner: self.function, layers: Vec::new(), own: declared.guards.clone() });
            }
            return;
        }
        self.begin(row, line);
        self.nest(row, line, from);
        let (read, added) = self.add_routes(row, line);
        self.lay(line, added);
        self.read_scopes(&line[read..]);
        let trimmed = trim(line);
        if trimmed.ends_with(';') || trimmed.starts_with('}') {
            self.end_chain();
        }
    }

    fn end_chain(&mut self) {
        if let Some(Chain { variable: Some(variable), owner, .. }) = self.chain.take() {
            self.variables.insert(variable, owner);
        }
    }

    fn chain(&mut self) -> &mut Chain<'t> {
        let owner = self.function;
        self.chain.get_or_insert_with(|| Chain { routes: Vec::new(), nested: Vec::new(), owner, variable: None })
    }

    fn owner(&self) -> &'t str {
        self.chain.as_ref().map_or(self.function, |chain| chain.owner)
    }

    /// Begins a chain, one that a variable will hold where a `let` names it.
    fn start_chain(&mut self, row: usize, variable: Option<&'t str>) {
        self.end_chain();
        let mut owner = self.function;
        if let Some(name) = variable {
            owner = self.forms.hold(format!("{}#{name}:{}", self.function, row + 1));
            self.bound.push((owner, self.function));
        }
        self.chain = Some(Chain { routes: Vec::new(), nested: Vec::new(), owner, variable });
    }

    /// The chain that a line begins.
    fn begin(&mut self, row: usize, line: &'t str) {
        // port: src/extractors/plugins/rust/routes.ts#ROUTER_NEW_RE@14c003b7ccaf
        if js_regex!(r"\bRouter(?:::<[^>]*>)?::new\s*\(").test(line) {
            // port: src/extractors/plugins/rust/routes.ts#LET_ROUTER_RE@64b9d87cc3d7
            let variable = js_regex!(r"\blet\s+(?:mut\s+)?([a-z_]\w*)\s*(?::[^=;]+)?=\s*(?:\w+::)*Router(?:::<[^>]*>)?::new\s*\(").first_group(line);
            match &mut self.chain {
                // One inside another: its routes have the same owner, but what is laid around it covers none of those before it.
                Some(chain) if variable.is_none() => {
                    chain.routes.clear();
                    chain.nested.clear();
                }
                _ => self.start_chain(row, variable),
            }
            return;
        }
        if self.variables.is_empty() {
            return;
        }
        // port: src/extractors/plugins/rust/routes.ts#VALUE_HEAD_RE@b9689fa7a896
        let head = js_regex!(r"^\s*(?:let\s+(?:mut\s+)?([a-z_]\w*)\s*(?::[^=;]+)?=\s*|return\s+)?([a-z_]\w*)\s*(\.|$)").exec(line, 0);
        let Some(head) = head else { return };
        // Inside a chain a name that stands alone on a line is an argument.
        let is_statement = self.chain.is_none() || head.get(1).is_some() || js_regex!(r"^\s*return\b").test(line);
        let receiver = head.get(2).filter(|_| is_statement).and_then(|name| self.variables.get(name).copied());
        if let Some(receiver) = receiver.filter(|_| head.get(3) == Some(".") || goes_on(self.forms, row)) {
            self.start_chain(row, head.get(1));
            self.routers.nest(receiver, "", self.owner());
            self.chain().nested.push(receiver);
        }
    }

    /// A prefix below those of the routers that are written around a place.
    fn below(&self, at: usize, prefix: &str) -> String {
        let around = enclosing_prefix(&self.spans, at);
        if around.is_empty() {
            prefix.to_string()
        } else {
            joined_path(&around, prefix)
        }
    }

    /// The routers that a line puts into the one that it builds.
    fn nest(&mut self, row: usize, line: &'t str, first_span: usize) {
        let start = self.forms.start_of(row);
        let mut nested: Vec<Nested> = Vec::new();
        for span in &self.spans[first_span..self.passed] {
            if let Some(path) = span.callee {
                nested.push(Nested { prefix: self.below(span.at, span.prefix), path, is_value: span.is_value });
            }
        }
        if nested.is_empty() {
            // port: src/extractors/plugins/rust/routes.ts#MERGE_RE@51bb3ccb1ef1
            if let Some(merge) = js_regex!(r"\.\s*merge\s*\(\s*((?:\w+::)*\w+)\s*\(").exec(line, 0) {
                nested.push(Nested { prefix: self.below(start + merge.start(), ""), path: merge.get(1).unwrap_or_default(), is_value: false });
            }
        }
        let is_plain = nested.is_empty();
        if !self.variables.is_empty() {
            // port: src/extractors/plugins/rust/routes.ts#VALUE_MERGE_RE@176f70a615e9
            for merge in js_regex!(r"\.\s*merge\s*\(\s*([a-z_]\w*)\s*[).]", "g").match_all(line) {
                if let Some(path) = merge.get(1).filter(|name| self.variables.contains_key(*name)) {
                    nested.push(Nested { prefix: self.below(start + merge.start(), ""), path, is_value: true });
                }
            }
        }
        let owner = self.owner();
        for Nested { prefix, path, is_value } in nested {
            if let Some(router) = self.variables.get(path).copied().filter(|_| is_value) {
                self.routers.nest(router, &prefix, owner);
                self.chain().nested.push(router);
                continue;
            }
            let (head, name) = (path.split("::").next().unwrap_or(path), leaf(path));
            let is_elsewhere = path.contains("::") && !matches!(head, "self" | "Self") && !self.has_module(head);
            if !is_elsewhere {
                self.routers.nest(name, &prefix, owner);
                self.chain().nested.push(name);
            }
            if is_elsewhere || !self.declares_function(name) {
                self.routers.nest_elsewhere(path, prefix, owner);
            }
        }
        if is_plain && !self.function.is_empty() {
            self.extend_other(row, line);
        }
    }

    /// Whether a module of the name is written in the file.
    fn has_module(&mut self, name: &str) -> bool {
        let text = self.forms.kept_text;
        let read = || js_regex!(r"\bmod\s+(\w+)\s*\{", "g").match_all(text).filter_map(|found| found.get(1)).collect();
        self.modules.get_or_insert_with(read).contains(name)
    }

    // port: src/extractors/plugins/rust/routes.ts#definesFn@612bfa47908a
    fn declares_function(&self, name: &str) -> bool {
        self.declares.contains(&Some(name))
    }

    /// A function that gives the router of another module, with more routes: `league::clubs::routes().route(…)`. The router is
    /// nested in it below no prefix.
    fn extend_other(&mut self, row: usize, line: &'t str) {
        // port: src/extractors/plugins/rust/routes.ts#WRAPPED_ROUTER_RE@657013eb983b
        let Some(found) = js_regex!(r"(?:^\s*(return\s+)?|\{\s*)((?:\w+::)+\w+)\s*\(\s*\)\s*(\.|$)").exec(line, 0) else { return };
        let (Some(callee), Some(place)) = (found.get(2), found.span(2)) else { return };
        if callee.starts_with("self::") || callee.starts_with("Self::") {
            return;
        }
        let start = self.forms.start_of(row);
        let is_given = is_given_back(self.forms.kept_text, start + place.start, found.get(1).is_some());
        if is_given && (found.get(3) == Some(".") || goes_on(self.forms, row)) {
            let prefix = self.below(start + found.start(), "");
            self.routers.nest_elsewhere(callee, prefix, self.function);
        }
    }

    /// The routes that a line adds. The part of the line that the scopes were read of already, and the place of the bracket of
    /// each route.
    fn add_routes(&mut self, row: usize, line: &'t str) -> (usize, Vec<usize>) {
        // port: src/extractors/plugins/rust/routes.ts#ROUTE_CALL_RE@b4175195796a
        let calls: Vec<_> = js_regex!(r"\.\s*route\s*\(", "g").match_all(line).map(|call| (call.start(), call.end() - 1)).collect();
        let Some(&(read, _)) = calls.first() else { return (0, Vec::new()) };
        // A scope that the line opens before its first route is one of that route.
        self.read_scopes(&line[..read]);
        let calls = calls.into_iter().map(|(_, open)| open).collect::<Vec<_>>();
        let text = self.whole(row, line, &calls);
        let calls: Vec<Call> = calls.into_iter().filter_map(|open| self.call(text, open)).collect();
        if calls.is_empty() {
            return (read, Vec::new());
        }
        let owner = self.chain().owner;
        let (prefix, layers) = (self.scopes.prefix(), self.scopes.guards());
        let line_number = row as u32 + 1;
        let mut added = Vec::new();
        for call in &calls {
            let prefix = self.below(self.forms.start_of(row) + call.at, &prefix);
            for (method, handler) in handlers(call.arguments) {
                let path = if prefix.is_empty() { call.path.into() } else { joined_path(&prefix, call.path).into() };
                let route =
                    Route { path, method: Some(method.to_ascii_uppercase().into()), handler: handler.map(Into::into), line: line_number, ..Route::default() };
                let place = self.found.len();
                self.chain().routes.push(place);
                self.routers.own(line_number, owner);
                self.found.push(Found { route, owner, layers: layers.clone(), own: Vec::new() });
                added.push(call.at);
            }
        }
        (read, added)
    }

    /// A line with those below it that the calls at these places need: handlers written in a call have their code there.
    fn whole(&self, row: usize, line: &'t str, calls: &[usize]) -> &'t str {
        let is_whole = |text: &str| calls.iter().all(|&open| Balanced::of(text, open).is_closed);
        let through = |count: usize| {
            let text = &self.forms.kept_text[self.forms.start_of(row)..];
            if row + count < self.forms.count() {
                &text[..self.forms.start_of(row + count) - self.forms.start_of(row)]
            } else {
                text
            }
        };
        // port: src/extractors/plugins/rust/routes.ts#ROUTE_LINES@a66089425907
        // port: src/extractors/plugins/rust/routes.ts#OPEN_ROUTE_LINES@3c16c8338ec7
        [line, through(200)].into_iter().find(|text| is_whole(text)).unwrap_or_else(|| through(6))
    }

    /// The path and the rest of a call of `route`. One without a path is at the path of its scope.
    fn call(&self, text: &'t str, open: usize) -> Option<Call<'t>> {
        let inside = Balanced::of(text, open).inside;
        // port: src/extractors/plugins/rust/routes.ts#ROUTE_ARGS_RE@5203651d83c0
        if let Some(found) = js_regex!(r#"^\s*"([^"]*)"\s*,([\s\S]*)$"#).exec(inside, 0) {
            return Some(Call { path: found.get(1)?, arguments: found.get(2)?, at: open });
        }
        let is_bare = !self.scopes.is_empty() && js_regex!(r"^\s*(?:web::)?(?:get|post|put|patch|delete|head)\s*\(\s*\)\s*\.\s*to\s*\(").test(inside);
        is_bare.then_some(Call { path: "", arguments: inside, at: open })
    }

    /// The layers of a line. One covers what its chain has before it, so none of the routes that the line adds behind it.
    fn lay(&mut self, line: &'t str, added: Vec<usize>) {
        let first = self.found.len() - added.len();
        let mut from = 0;
        // port: src/extractors/plugins/rust/routes.ts#LAYER_RE@77c3a4366a63
        while let Some(layer) = js_regex!(r"\.\s*(?:route_layer|layer)\s*\(", "g").exec(line, from) {
            let Balanced { inside, end, .. } = Balanced::of(line, layer.end() - 1);
            from = end.max(layer.end());
            let Some(chain) = &self.chain else { continue };
            let guard = Rc::new(guard(inside));
            for &place in &chain.routes {
                if place < first || added[place - first] < layer.start() {
                    self.found[place].layers.push(guard.clone());
                }
            }
            for router in &chain.nested {
                self.layers.entry(router).or_default().push(guard.clone());
            }
        }
    }

    fn read_scopes(&mut self, line: &'t str) {
        for (function, prefix) in self.scopes.read(line) {
            let is_here = !function.contains("::") && self.declares_function(function);
            if is_here {
                self.routers.nest(function, &prefix, self.function);
            }
            if !prefix.is_empty() {
                self.routers.nest_elsewhere(function, prefix, self.function);
            }
        }
    }
}

/// The method and the handler of each route that the arguments of a call make. A block that is given as the argument chooses one
/// by feature (`{ #[cfg(…)] { get(home) } #[cfg(…)] { get(|| async { NOT_FOUND }) } }`): the handler with a name is told.
fn handlers<'t>(arguments: &'t str) -> Vec<(&'t str, Option<&'t str>)> {
    // port: src/extractors/plugins/rust/routes.ts#ACTIX_TO_RE@e17e94099a8c
    let to = js_regex!(r"\b(?:web::)?(get|post|put|patch|delete|head)\s*\(\s*\)\s*\.\s*to\s*\(\s*(?:\w+::)*(\w+)", "g");
    let actix: Vec<_> = to.match_all(arguments).filter_map(|found| Some((found.get(1)?, found.get(2)))).collect();
    if !actix.is_empty() {
        return actix;
    }
    let told = methods(arguments);
    let is_named = |method: &str| told.iter().any(|(other, handler)| *other == method && handler.is_some());
    told.iter().filter(|(method, handler)| handler.is_some() || !is_named(method)).copied().collect()
}

/// The methods that the arguments name, each with its handler. The code of a handler that is written in a call
/// (`get(|| async { client.get(url) })`) names none. Inside brackets a member call is a method only in a chain that begins with
/// one: `wrap(get(club).post(add))`, never `.layer(cache(store.get(key)))`.
///
// port: src/extractors/plugins/rust/routes.ts#methodHandlers@35c64e857087
fn methods<'t>(text: &'t str) -> Vec<(&'t str, Option<&'t str>)> {
    // port: src/extractors/plugins/rust/routes.ts#ROUTE_PART_RE@611871fc35e2
    let parts = js_regex!(r#""(?:[^"\\]|\\[\s\S])*"?|(\.\s*)?((?:\w+\s*::\s*)*\w+)\s*(\()?|[()[\]{};,=|]"#, "g");
    let mut told = Vec::new();
    // For each open bracket, whether the chain around it began with a method, and how many of them are round.
    let (mut around, mut calls) = (Vec::new(), 0);
    let mut is_begun = false;
    let mut from = 0;
    while let Some(part) = parts.exec(text, from) {
        from = part.end();
        let mut bracket = part.as_str();
        if let Some(path) = part.get(2) {
            let is_member = part.get(1).is_some();
            if !is_member {
                // port: src/extractors/plugins/rust/routes.ts#CHAIN_HEAD_RE@dee71b0eee19
                is_begun = js_regex!(r"\b(?:(?:get|post|put|patch|delete|head|options|trace|any|on)(?:_service)?$|MethodRouter\b)").test(path);
            }
            let Some(open) = part.get(3) else { continue };
            bracket = open;
            // port: src/extractors/plugins/rust/routes.ts#VERB_NAME_RE@218e1414735c
            let method = js_regex!(r"\b(get|post|put|patch|delete|head|options)$").first_group(path);
            if let Some(method) = method.filter(|_| !is_member || is_begun || around.is_empty()) {
                // port: src/extractors/plugins/rust/routes.ts#HANDLER_NAME_RE@f10ca98f108c
                let handler = js_regex!(r"^\s*(?:(?:move|async)\b|([\w:#]+))?").first_group(&text[from..]);
                told.push((method, handler.map(|path| js_regex!(r"^r#").strip_start(leaf(path.trim_start_matches(':'))))));
            }
        }
        match bracket {
            "{" if calls > 0 => from = Balanced::of(text, part.start()).end,
            "(" | "[" | "{" => {
                around.push(is_begun);
                calls += i32::from(bracket == "(");
                is_begun = false;
            }
            ")" | "]" | "}" => {
                is_begun = around.pop().unwrap_or(false);
                if bracket == ")" && calls > 0 {
                    calls -= 1;
                }
            }
            // A string, or what ends a chain.
            _ => is_begun = false,
        }
    }
    told
}

/// Whether what begins at a place is what its block gives: no `;` ends it, or it is a `return`.
///
// port: src/extractors/plugins/rust/routes.ts#isReturnedValue@4383532b634a
fn is_given_back(text: &str, from: usize, is_return: bool) -> bool {
    let mut depth = 0;
    for (_, byte) in model::outside(text, from, model::Hidden::strings("\"", "\"")) {
        depth += model::depth_of(byte);
        if depth < 0 {
            return true;
        }
        if byte == b';' && depth == 0 {
            return is_return;
        }
    }
    true
}
