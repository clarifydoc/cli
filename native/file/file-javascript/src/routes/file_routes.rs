//! Routes that follow from where a file lies, by the conventions of Next.js, Nuxt, SvelteKit, Astro, Expo Router, Remix and React
//! Router. Each counts only under its own framework: elsewhere `pages/` is a folder as any other.

use file_core::is_http_verb;
use js_regex::{dynamic, escape, js_regex};
use model::{closing, first_units, is_word_byte, trim, trim_start, Hidden, Writer};

use crate::index::Index;
use crate::records::{Analysis, Call, Export, Function, Json, LeadsTo, Route, RouteFact, Text, SETUP};

/// Where a file lies: its path in its part of the project, and the frameworks of that part.
#[derive(Clone, Copy)]
pub struct Place<'a> {
    pub path: &'a str,
    pub frameworks: &'a [&'a str],
}

impl Place<'_> {
    pub fn is_in(&self, framework: &str) -> bool {
        self.frameworks.contains(&framework)
    }
}

/// The address that a place gives, and whether a page or an endpoint is there.
pub struct Address {
    pub path: String,
    pub kind: &'static str,
}

pub const PAGE: &str = "frontend";
const ENDPOINT: &str = "api";

impl Address {
    fn new(directory: &str, kind: &'static str) -> Self {
        Address { path: route_from_segments(directory), kind }
    }

    /// The route at the first line, with nothing that handles it.
    ///
    // port: src/extractors/plugins/javascript/routes/file-routes.ts#route@21d43bb2e13f
    fn route<'t>(self) -> Route<'t> {
        Route { path: self.path.into(), kind: self.kind, line: 1, ..Route::default() }
    }
}

/// A page that says which component it shows, or that its file is the component.
fn page<'t>(path: String, component: Option<String>, line: u32) -> Route<'t> {
    Route { path: path.into(), kind: PAGE, component_path: Some(component.map(Text::Owned)), line, order: vec![("componentPath", "line")], ..Route::default() }
}

/// The address that a folder of routes serves: `users/[id]`, `(shop)/cart`, `blog/[[...slug]]`. A folder in parentheses and
/// one with `@` are not in the address, an `index` at the end is its parent.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#routeFromSegments@afaa6a6c348a
pub fn route_from_segments(directory: &str) -> String {
    let is_segment = |segment: &&str| !segment.is_empty() && !js_regex!(r"^\(.*\)$").test(*segment) && !segment.starts_with('@');
    let mut segments: Vec<&str> = directory.split('/').filter(is_segment).collect();
    if segments.last() == Some(&"index") {
        segments.pop();
    }
    let mut route = String::from("/");
    for (at, segment) in segments.into_iter().enumerate() {
        if at > 0 {
            route.push('/');
        }
        route.push_str(&mapped(segment));
    }
    route
}

fn mapped(segment: &str) -> String {
    if !segment.contains('[') {
        return segment.to_owned();
    }
    let mut segment = segment.replace("[...]", "*");
    for (pattern, to) in [
        (js_regex!(r"\[\[\.\.\.(\w+)\]\]", "g"), "*"),
        (js_regex!(r"\[\.\.\.(\w+)\]", "g"), "*"),
        (js_regex!(r"\[\[(\w+)\]\]", "g"), ":$1?"),
        (js_regex!(r"\[(\w+)\]", "g"), ":$1"),
    ] {
        segment = pattern.replace(&*segment, to);
    }
    segment
}

fn function<'a, 't>(analysis: &'a Analysis<'t>, name: &str) -> Option<&'a Function<'t>> {
    analysis.functions.iter().find(|function| function.name == name)
}

/// The function of this name at the top of the file, not one that stands in another.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#moduleFunction@a57f18b8876f
fn module_function<'a, 't>(analysis: &'a Analysis<'t>, name: &str) -> Option<&'a Function<'t>> {
    let functions = &analysis.functions;
    let holds = |outer: &Function, inner: &Function| outer.line <= inner.line && inner.end_line <= outer.end_line;
    let is_inside =
        |function: &Function| functions.iter().any(|outer| !std::ptr::eq(outer, function) && !outer.name.starts_with('<') && holds(outer, function));
    functions.iter().find(|function| function.name == name && !is_inside(function))
}

/// A route for each method of HTTP that the file exports a handler for: `export function GET`, `export { listClubs as GET }`.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#exportedMethods@29485b6c42cd
// port: src/extractors/plugins/javascript/routes/file-routes.ts#methodRoutes@25b36c183181
fn method_routes<'t>(path: &str, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    struct Handled<'t> {
        method: Text<'t>,
        handler: Text<'t>,
        line: u32,
    }
    let mut methods: Vec<Handled> = Vec::new();
    for function in analysis.functions.iter().filter(|function| is_http_verb(&function.name)) {
        if !methods.iter().any(|known| known.method == function.name) {
            methods.push(Handled { method: function.name.clone(), handler: function.name.clone(), line: function.line });
        }
    }
    for export in analysis.exports.iter().filter(|export| is_http_verb(&export.name)) {
        let is_of_file = export.source.as_ref().is_none_or(|source| source.is_empty());
        let own = export.source_name.as_ref().filter(|name| is_of_file && !name.is_empty()).and_then(|name| module_function(analysis, name));
        let known = methods.iter_mut().find(|known| known.method == export.name);
        let (handler, line) = match own {
            Some(own) => (own.name.clone(), own.line),
            None if known.is_some() => continue,
            None => (export.name.clone(), export.line),
        };
        let handled = Handled { method: export.name.clone(), handler, line };
        match known {
            Some(known) => *known = handled,
            None => methods.push(handled),
        }
    }
    let route = |handled: Handled<'t>| Route {
        path: path.to_string().into(),
        kind: ENDPOINT,
        http_method: Some(handled.method),
        handler: Some(handled.handler),
        line: handled.line,
        ..Route::default()
    };
    methods.into_iter().map(route).collect()
}

/// The address of a page or of a handler of Next.js or Nuxt.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferFileBasedRoute@154998346924
pub fn file_address(place: Place) -> Option<Address> {
    if place.is_in("nuxt") {
        if let Some(page) = js_regex!(r"^(?:app\/|src\/)?pages\/(.+)\.vue$").first_group(place.path) {
            return Some(Address::new(page, PAGE));
        }
    }
    if !place.is_in("nextjs") {
        return None;
    }
    if let Some(file) = js_regex!(r"^(?:src\/)?pages\/(.+)\.(?:tsx?|jsx?)$").first_group(place.path) {
        if js_regex!(r"(?:^|\/)_(?:app|document|error)$").test(file) {
            return None;
        }
        let address = Address::new(file, PAGE);
        return match address.path.strip_prefix("/api") {
            Some("") => None,
            Some(below) if below.starts_with('/') => Some(Address { kind: ENDPOINT, ..address }),
            _ => Some(address),
        };
    }
    let found = js_regex!(r"^(?:src\/)?app\/(?:(.+)\/)?(page|route)\.(?:tsx?|jsx?)$").exec(place.path, 0)?;
    let folders = found.get(1).unwrap_or_default();
    // A private folder is no route, nor is one that shows another route inside this one: `(.)club`.
    if folders.split('/').any(|folder| folder.starts_with('_') || js_regex!(r"^\((?:\.\.\.|\.\.|\.)\)").test(folder)) {
        return None;
    }
    Some(Address::new(folders, if found.get(2) == Some("page") { PAGE } else { ENDPOINT }))
}

// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferNextRoutes@bdf8e373ed6a
pub fn next_routes<'t>(index: &Index<'t>, place: Place, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    let Some(address) = file_address(place) else { return Vec::new() };
    if address.kind == PAGE {
        return vec![address.route()];
    }
    if js_regex!(r"(?:^|\/)route\.(?:tsx?|jsx?)$").test(place.path) {
        let routes = method_routes(&address.path, analysis);
        if !routes.is_empty() {
            return routes;
        }
    }
    if index.text.is_empty() {
        return vec![address.route()];
    }
    pages_api_routes(index, address, analysis)
}

/// The methods that are keys of the object that opens at a place, not of one inside it.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#objectMethodKeys@8c3f74d8d516
// port: src/extractors/plugins/javascript/routes/file-routes.ts#METHOD_NAMES@510e0a5f827a
fn object_method_keys(text: &str, open: usize) -> Vec<&str> {
    /// How far the sign behind a key may be from the start of the key.
    const REACH: usize = 10;
    let bytes = text.as_bytes();
    let (mut keys, mut depth) = (Vec::new(), 0);
    for (at, byte) in bytes.iter().enumerate().skip(open) {
        match byte {
            b'{' | b'(' | b'[' => depth += 1,
            b'}' | b')' | b']' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            b'A'..=b'Z' if depth == 1 && !is_word_byte(bytes[at - 1]) => {
                let near = first_units(&text[at..], REACH);
                let (word, rest) = near.split_at(near.bytes().take_while(|byte| is_word_byte(*byte)).count());
                if is_http_verb(word) && trim_start(rest).starts_with([':', ',', '}', '(']) {
                    keys.push(word);
                }
            }
            _ => {}
        }
    }
    keys
}

/// Values without those that came before, in the order in which they come.
#[derive(Default)]
struct Distinct<'a>(Vec<&'a str>);

impl<'a> Distinct<'a> {
    fn add(&mut self, value: &'a str) {
        if !self.0.contains(&value) {
            self.0.push(value);
        }
    }
}

/// The methods that a file of `pages/api` states as a table: the calls of next-connect, an object that is given to what wraps
/// the default export, or one that is asked for the method of the request.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#declaredMethods@a2919e3e5e62
fn declared_methods(text: &str) -> Vec<&str> {
    let mut methods = Distinct::default();
    if js_regex!(r#"from\s+['"]next-connect['"]|require\(\s*['"]next-connect['"]"#).test(text) {
        for call in js_regex!(r"\.\s*(get|post|put|patch|delete|head|options)\s*\(", "g").match_all(text) {
            methods.add(verb_of(call.get(1).unwrap_or_default()));
        }
    }
    if let Some(wrapped) = js_regex!(r"\bexport\s+default\s+(?:[\w.$]+\s*\(\s*)+\{").exec(text, 0) {
        object_method_keys(text, wrapped.end() - 1).into_iter().for_each(|key| methods.add(key));
    }
    let asked = js_regex!(r"\b([A-Za-z_$][\w$]*)\s*\[\s*(?:\w+\.)?method(?:\s*\.\s*toUpperCase\s*\(\s*\))?\s*\]", "g");
    for table in asked.match_all(text) {
        let pattern = [r"\b(?:const|let|var)\s+", &*escape(table.get(1).unwrap_or_default()), r"\b[^=]*=\s*\{"].concat();
        if let Some(object) = dynamic(&pattern, "").ok().and_then(|pattern| pattern.exec(text, 0)) {
            object_method_keys(text, object.end() - 1).into_iter().for_each(|key| methods.add(key));
        }
    }
    methods.0
}

/// A method in capitals.
fn verb_of(method: &str) -> &'static str {
    let verbs = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
    verbs.into_iter().find(|verb| verb.eq_ignore_ascii_case(method)).unwrap_or_default()
}

// port: src/extractors/plugins/javascript/routes/file-routes.ts#hasDefaultExport@e61f8ed5c944
fn has_default_export(text: &str) -> bool {
    js_regex!(r"\bexport\s+default\b|\bexport\s*\{[^}]*\bdefault\b[^}]*\}|\bmodule\.exports\s*=|\bexports\.default\s*=|\bexport\s*\*\s*from").test(text)
}

/// The routes of a file of `pages/api`: one for each method that it states or that its handler tells apart, or one for all.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#pagesApiRoutes@5b74fe538a06
fn pages_api_routes<'t>(index: &Index<'t>, address: Address, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    let text = index.text;
    if !has_default_export(text) {
        return Vec::new();
    }
    let exported = js_regex!(r"\bexport\s+default\s+(?:async\s+)?(?:function\s+(\w+)|(?:[\w.]+\s*\(\s*)*(\w+)\s*\)*\s*;?\s*$)", "m").exec(text, 0);
    let name = exported.and_then(|found| found.get(1).or(found.get(2)));
    let handler = function(analysis, name.unwrap_or("default"));
    let row = |method: Option<&'t str>| Route {
        path: address.path.clone().into(),
        http_method: method.map(Text::Borrowed),
        kind: address.kind,
        handler: handler.map(|handler| handler.name.clone()).or(name.map(Text::Borrowed)),
        line: handler.map_or(1, |handler| handler.line),
        ..Route::default()
    };
    let declared = declared_methods(text);
    if !declared.is_empty() {
        return declared.into_iter().map(|method| row(Some(method))).collect();
    }
    let Some(handler) = handler else { return vec![address.route()] };
    let start = index.line_start(handler.line).unwrap_or(text.len());
    let end = index.line_start(handler.end_line + 1).map_or(text.len(), |next| next - 1);
    let body = text.get(start..end).unwrap_or_default();

    let (mut methods, mut compared) = (Distinct::default(), Distinct::default());
    for case in js_regex!(r#"\bcase\s+['"`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"`]\s*:"#, "g").match_all(body) {
        methods.add(case.get(1).unwrap_or_default());
    }
    for test in js_regex!(r#"\bmethod\s*([!=])==?\s*['"`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"`]"#, "g").match_all(body) {
        let method = test.get(2).unwrap_or_default();
        methods.add(method);
        if test.get(1) == Some("=") {
            compared.add(method);
        }
    }
    // The answer to a question about the methods is not what the handler serves.
    if methods.0.is_empty() || (methods.0 == ["OPTIONS"] && compared.0 == ["OPTIONS"]) {
        return vec![row(None)];
    }
    let compares_all = !compared.0.is_empty() && compared.0.len() == methods.0.len();
    let serves_others = compares_all && (js_regex!(r"\belse\b").test(body) || goes_on_past_methods(body));
    methods.0.into_iter().map(Some).chain(serves_others.then_some(None)).map(row).collect()
}

/// Whether what stands behind the last `if (method === "POST") { … }` serves the other methods, and does not only refuse them.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#continuesPastMethodBranches@de1b572a51a1
fn goes_on_past_methods(body: &str) -> bool {
    let branches = js_regex!(r#"\bif\s*\([^)]*\bmethod\s*===?\s*['"`][A-Z]+['"`][^)]*\)\s*\{"#, "g").match_all(body);
    let Some(end) = branches.map(|branch| block_end(body, branch.end() - 1)).max() else { return false };
    let after = js_regex!(r"\}\s*$").replace(&body[end..], "");
    let after = trim(&after);
    if after.is_empty() || after.starts_with("else") {
        return false;
    }
    !js_regex!(r"\b405\b|\bAllow\b|not allowed|\.status\(\s*4\d\d\s*\)|\bsendStatus\(\s*4\d\d", "i").test(after)
}

/// Behind the brace that closes the one at a place.
fn block_end(text: &str, open: usize) -> usize {
    closing(text, open, Hidden::NONE, "{}").map_or(text.len(), |end| end + 1)
}

/// A router of tRPC that is mounted at the place of the file: its name, and the path below which its procedures are.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferTrpcEndpointFacts@eb3338c8aa40
pub fn trpc_endpoint_fact<'t>(index: &Index<'t>, place: Place) -> Option<RouteFact<'t>> {
    let text = index.text;
    if !js_regex!(r"\b(?:createNextApiHandler|fetchRequestHandler|createHTTPHandler|createOpenApiNextHandler)\s*\(").test(text) {
        return None;
    }
    let address = file_address(place).filter(|address| address.kind == ENDPOINT)?;
    let named = js_regex!(r"\brouter\s*:\s*([A-Za-z_$][\w$]*)").first_group(text);
    let router = named.or_else(|| js_regex!(r"[{,]\s*router\s*[,}]").test(text).then_some("router"))?;
    let endpoint = js_regex!(r#"\bendpoint\s*:\s*['"`](\/[^'"`]*)['"`]"#).first_group(text);
    let of_place = || js_regex!(r"^(.*)\/(?::\w+\??|\*)$").first_group(&*address.path);
    let base = endpoint.or_else(of_place).filter(|base| !base.is_empty())?;
    let data = Writer::text_of(|out| {
        out.object(|out| {
            out.key("base").text(&[base.trim_end_matches('/'), "/"].concat());
            out.key("router").text(router);
            out.key("route").text(&address.path);
        });
    });
    Some(RouteFact { kind: "trpc-endpoint", line: 1, owner: None, data: Json(data) })
}

/// A handler of the server of Nuxt: `server/api/clubs/[id].put.ts`. One that hands the request to another service is no route.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferNuxtServerRoutes@17c9c9f9b9e1
pub fn nuxt_server_route<'t>(index: &Index<'t>, place: Place, analysis: &Analysis<'t>) -> Option<Route<'t>> {
    let text = index.text;
    if !place.is_in("nuxt") {
        return None;
    }
    let found = js_regex!(r"^(?:src\/)?server\/(api|routes)\/(.+)\.(?:[cm]?[tj]s)$").exec(place.path, 0)?;
    if !has_default_export(text) {
        return None;
    }
    // `clubs.dev.ts` is there in one environment only, which is no part of the path.
    let named = js_regex!(r"\.(?:dev|prod|prerender)$", "i").replace(found.get(2).unwrap_or_default(), "");
    let of_method = js_regex!(r"^(.*)\.(get|post|put|patch|delete|head|options)$", "i").exec(&*named, 0);
    let file = of_method.as_ref().and_then(|found| found.get(1)).unwrap_or(&*named);
    let method = of_method.as_ref().and_then(|found| found.get(2)).map(verb_of);
    let folder = if found.get(1) == Some("api") { "api/" } else { "" };

    let is_default = |export: &&Export| export.name == "default" || export.kind == "default";
    let line = analysis.exports.iter().find(is_default).map_or(1, |export| export.line);
    let handler = function(analysis, "default");
    let is_wrapper =
        |call: &Call| js_regex!(r"^(?:define(?:Cached|Lazy)?EventHandler|eventHandler|defineWebSocketHandler|defineCachedEventHandler)$").test(&*call.name);
    let of_module = function(analysis, SETUP).into_iter().flat_map(|setup| &setup.calls.list).filter(|call| call.line >= line);
    let calls = of_module.chain(handler.into_iter().flat_map(|handler| &handler.calls.list)).filter(|call| !is_wrapper(call));
    let calls: Vec<Call> = calls.cloned().collect();
    if calls.iter().any(|call| js_regex!(r"^(?:proxyRequest|sendProxy)$").test(&*call.name)) {
        return None;
    }
    let socket = || js_regex!(r"\bdefineWebSocketHandler\s*\(").test(text).then_some("GET");
    Some(Route {
        path: route_from_segments(&[folder, file].concat()).into(),
        http_method: method.or_else(socket).map(Text::Borrowed),
        kind: ENDPOINT,
        handler: handler.map(|_| "default".into()),
        calls,
        line,
        ..Route::default()
    })
}

/// The pages, endpoints and form actions of SvelteKit.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferSvelteKitRoutes@8ad138db2ed4
pub fn svelte_kit_routes<'t>(index: &Index<'t>, place: Place, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    if !place.is_in("sveltekit") {
        return Vec::new();
    }
    if let Some(folder) = js_regex!(r"^(?:src\/)?routes\/(.*)\+page\.svelte$").first_group(place.path) {
        return vec![page(route_from_segments(folder), None, 1)];
    }
    if let Some(folder) = js_regex!(r"^(?:src\/)?routes\/(.*)\+server\.(?:tsx?|jsx?)$").first_group(place.path) {
        return method_routes(&route_from_segments(folder), analysis);
    }
    match js_regex!(r"^(?:src\/)?routes\/(.*)\+page\.server\.(?:tsx?|jsx?)$").first_group(place.path) {
        Some(folder) => svelte_action_routes(index, &route_from_segments(folder), analysis),
        None => Vec::new(),
    }
}

/// The pages and the endpoints of Astro. The ending of an endpoint is not in its address: `feed.json.ts` serves `/feed.json`.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferAstroRoutes@3c4ed1ac8eb6
pub fn astro_routes<'t>(index: &Index<'t>, place: Place, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    if !place.is_in("astro") {
        return Vec::new();
    }
    let Some(found) = js_regex!(r"^(?:.*\/)?src\/pages\/(.+)\.(astro|[cm]?[tj]s)$").exec(place.path, 0) else { return Vec::new() };
    let file = found.get(1).unwrap_or_default();
    if file.split('/').any(|segment| segment.starts_with('_')) {
        return Vec::new();
    }
    let path = route_from_segments(file);
    if found.get(2) == Some("astro") {
        return vec![with_astro_redirects(page(path, None, 1), index.file.text)];
    }
    method_routes(&path, analysis)
}

/// `return Astro.redirect("/login")` in the code of a page. A page without a markup is that redirect and nothing else, and one
/// with a markup leads on to there. A target that is worked out says nothing.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#astroRedirects@cd9dcf4dd467
fn with_astro_redirects<'t>(mut route: Route<'t>, source: &'t str) -> Route<'t> {
    if !source.contains("Astro.redirect") {
        return route;
    }
    let parts = js_regex!(r"^---\s*$", "m").split(source, None);
    let [_, Some(code), markup @ ..] = &*parts else { return route };
    let mut targets: Vec<&str> = Vec::new();
    for found in js_regex!(r#"\bAstro\.redirect\(\s*(['"`])(\/[^'"`$]*)\1"#, "g").match_all(*code) {
        targets.extend(found.get(2).filter(|target| !targets.contains(target)));
    }
    // Without a second line that closes the code there is none.
    if markup.is_empty() || targets.is_empty() {
        return route;
    }
    let is_only_code = markup.len() == 1 && markup.iter().flatten().all(|markup| trim(markup).is_empty());
    if let ([target], true) = (&*targets, is_only_code) {
        route.redirect_to = Some((*target).into());
        route.order.push(("redirectTo", "line"));
    } else {
        route.leads_to = targets.into_iter().map(|path| LeadsTo { path: path.into(), on: Some("redirect".into()), redirect: true }).collect();
        route.order.push(("leadsTo", "line"));
    }
    route
}

/// An entry of an object, and the lines on which its value begins and ends.
struct ActionEntry<'t> {
    key: &'t str,
    from: u32,
    to: u32,
}

/// The entries of the object that opens at a place. What is in strings and comments counts for nothing.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#objectEntries@8207d4e3ad58
fn object_entries<'t>(index: &Index<'t>, open: usize) -> Vec<ActionEntry<'t>> {
    let (text, bytes) = (index.text, index.text.as_bytes());
    let mut entries = Vec::new();
    let mut add = |start: usize, end: usize| {
        let pattern = js_regex!(r#"^\s*(?:async\s+)?(?:(['"])(.+?)\1|([A-Za-z_$][\w$]*))\s*(?=[:(,]|$)"#);
        if let Some(found) = pattern.exec(&text[start..end], 0) {
            let key = found.get(2).or(found.get(3)).unwrap_or_default();
            entries.push(ActionEntry { key, from: index.line_of(start + found.end()), to: index.line_of(end) });
        }
    };
    let (mut depth, mut start, mut at) = (0, open + 1, open);
    while let Some(byte) = bytes.get(at) {
        let next = bytes.get(at + 1);
        match byte {
            b'"' | b'\'' | b'`' => {
                at += 1;
                while bytes.get(at).is_some_and(|inside| inside != byte) {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
            }
            b'/' if next == Some(&b'/') => at = text[at..].find('\n').map_or(text.len(), |end| at + end),
            b'/' if next == Some(&b'*') => at = text[at..].find("*/").map_or(text.len(), |end| at + end + 1),
            b'{' | b'(' | b'[' => depth += 1,
            b'}' | b')' | b']' => {
                depth -= 1;
                if depth == 0 {
                    add(start, at);
                    break;
                }
            }
            b',' if depth == 1 => {
                add(start, at);
                start = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    entries
}

/// The actions of a page: `export const actions = { rename: async … }` takes `POST /clubs?/rename`.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#svelteActionRoutes@f34c279b674a
fn svelte_action_routes<'t>(index: &Index<'t>, path: &str, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    let Some(object) = js_regex!(r"\bexport\s+const\s+actions\b[^=\n]*=\s*\{").exec(index.text, 0) else { return Vec::new() };
    let route = |ActionEntry { key, from, to }: ActionEntry<'t>| {
        let is_action = |name: &str| name == key || name.strip_prefix("actions.") == Some(key);
        let handler = analysis.functions.iter().find(|function| is_action(&function.name));
        // What an action does that is written in the object, the module does.
        let of_module = function(analysis, SETUP).filter(|_| handler.is_none()).into_iter().flat_map(|setup| &setup.calls.list);
        Route {
            path: if key == "default" { path.to_string() } else { [path, "?/", key].concat() }.into(),
            http_method: Some("POST".into()),
            kind: ENDPOINT,
            handler: handler.map(|handler| handler.name.clone()),
            calls: of_module.filter(|call| (from..=to).contains(&call.line)).cloned().collect(),
            line: handler.map_or(from, |handler| handler.line),
            ..Route::default()
        }
    };
    object_entries(index, object.end() - 1).into_iter().map(route).collect()
}

/// The screens and the endpoints (`clubs+api.ts`) of Expo Router. In a project of Next.js `app/` belongs to that.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferExpoRouterRoutes@bb4538335d71
pub fn expo_routes<'t>(place: Place, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    if !place.is_in("expo-router") || place.is_in("nextjs") {
        return Vec::new();
    }
    let Some(file) = js_regex!(r"^(?:src\/)?app\/(.+)\.(?:tsx?|jsx?)$").first_group(place.path) else { return Vec::new() };
    if let Some(endpoint) = js_regex!(r"^(.*)\+api$").first_group(file) {
        return method_routes(&route_from_segments(endpoint), analysis);
    }
    let name = file.rsplit('/').next().unwrap_or(file);
    if name.starts_with(['_', '+']) {
        return Vec::new();
    }
    vec![page(route_from_segments(file), None, 1)]
}

/// A part of a name with dots. One with brackets, `sitemap[.]xml`, is meant as it is written.
#[derive(Default)]
struct FlatSegment {
    text: String,
    is_literal: bool,
}

// port: src/extractors/plugins/javascript/routes/file-routes.ts#flatSegments@d7ed4a7ae29c
fn flat_segments(name: &str) -> Vec<FlatSegment> {
    let mut segments = Vec::new();
    let mut segment = FlatSegment::default();
    let mut is_escaped = false;
    for sign in name.chars() {
        match sign {
            '[' if !is_escaped => {
                is_escaped = true;
                segment.is_literal = true;
            }
            ']' if is_escaped => is_escaped = false,
            '.' if !is_escaped => segments.push(std::mem::take(&mut segment)),
            _ => segment.text.push(sign),
        }
    }
    segments.push(segment);
    segments
}

/// The address of a file whose name has dots for strokes: `clubs.$id.players` is `/clubs/:id/players`.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#flatRoutePath@68907615b157
fn flat_route_path(segments: Vec<FlatSegment>) -> String {
    let mut parts = Vec::new();
    for FlatSegment { text, is_literal } in segments {
        if is_literal {
            parts.push(text);
            continue;
        }
        if text == "index" || text.starts_with('_') {
            continue;
        }
        let name = text.strip_suffix('_').unwrap_or(&text);
        if name == "$" {
            parts.push("*".into());
        } else if let Some(optional) = js_regex!(r"^\(\$(\w+)\)$").first_group(name) {
            parts.push([":", optional, "?"].concat());
        } else if let Some(optional) = js_regex!(r"^\((\w[\w-]*)\)$").first_group(name) {
            parts.push([optional, "?"].concat());
        } else if let Some(parameter) = name.strip_prefix('$') {
            parts.push([":", parameter].concat());
        } else if !name.is_empty() {
            parts.push(name.into());
        }
    }
    ["/", &parts.join("/")].concat()
}

/// The routes of Remix and of React Router's `flatRoutes()`: a module with a default export is a page, one without serves
/// what its `loader` and its `action` do. In a folder only `route.tsx` is a route.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferFlatRoutes@383884984e52
pub fn flat_routes<'t>(place: Place, analysis: &Analysis<'t>) -> Vec<Route<'t>> {
    let Some(file) = js_regex!(r"^(?:app|src)\/routes\/(.+)\.(?:tsx?|jsx?|mdx?)$").first_group(place.path) else { return Vec::new() };
    let name = if file.contains('/') { js_regex!(r"^([^/]+)\/route$").first_group(file) } else { Some(file) };
    let Some(segments) = name.map(flat_segments) else { return Vec::new() };
    // A layout has no address of its own.
    if segments.last().is_some_and(|last| !last.is_literal && last.text.starts_with('_') && last.text != "_index") {
        return Vec::new();
    }
    let path = flat_route_path(segments);
    if analysis.exports.iter().any(|export| export.kind == "default" || export.name == "default") {
        return vec![page(path, None, 1)];
    }
    let is_exported = |name: &str| {
        analysis.exports.iter().any(|export| export.name == name) || analysis.functions.iter().any(|function| function.name == name && function.is_exported)
    };
    let served = [("loader", "GET"), ("action", "POST")].into_iter().filter(|(name, _)| is_exported(name));
    let route = |(name, method): (&'static str, &'static str)| Route {
        path: path.clone().into(),
        http_method: Some(method.into()),
        kind: ENDPOINT,
        handler: Some(name.into()),
        line: function(analysis, name).map_or(1, |function| function.line),
        ..Route::default()
    };
    served.map(route).collect()
}

/// The routes that React Router's `app/routes.ts` lists: `route("clubs/:id", "pages/club.tsx", [index("pages/players.tsx")])`.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#inferReactRouterConfig@b1634295098b
pub fn react_router_config<'t>(index: &Index<'t>, place: Place) -> Vec<Route<'t>> {
    let is_config = place.is_in("react-router-framework") && js_regex!(r"^(?:app|src)\/routes\.(?:ts|js|mts|mjs)$").test(place.path);
    if !is_config {
        return Vec::new();
    }
    let list = js_regex!(r"export\s+default\s*\[").exec(index.text, 0);
    list.map(|list| RouteList { index, text: index.text, routes: Vec::new() }.read(list.end())).unwrap_or_default()
}

/// A list of routes that is being read.
struct RouteList<'i, 't> {
    index: &'i Index<'t>,
    text: &'t str,
    routes: Vec<Route<'t>>,
}

/// The arguments of a call up to its children: the texts, and where the list of the children opens.
struct RouteArguments<'t> {
    texts: Vec<&'t str>,
    children: Option<usize>,
    end: usize,
}

impl<'t> RouteList<'_, 't> {
    fn rest(&self, at: usize) -> &'t str {
        self.text.get(at..).unwrap_or_default()
    }

    /// Reads the list that is open here, with all below it.
    fn read(mut self, start: usize) -> Vec<Route<'t>> {
        // The paths under which the lists that are open stand.
        let mut open = vec![String::from("/")];
        let mut at = start;
        while at < self.text.len() {
            let Some(base) = open.last() else { break };
            let space = js_regex!(r"^[\s,]*(?:\/\/[^\n]*\n[\s,]*|\/\*[\s\S]*?\*\/[\s,]*)*").exec(self.rest(at), 0);
            at += space.map_or(0, |space| space.end());
            if self.rest(at).starts_with(']') {
                at = self.close(&mut open, at + 1);
                continue;
            }
            let call = js_regex!(r"^(?:\.\.\.\s*)?(?:await\s+)?(route|index|layout|prefix|flatRoutes)\s*\(").exec(self.rest(at), 0);
            let Some(call) = call else {
                at = self.item_end(at);
                at = if self.rest(at).starts_with(']') { self.close(&mut open, at + 1) } else { at + 1 };
                continue;
            };
            let arguments = self.arguments(at + call.end());
            let text = |at: usize| arguments.texts.get(at).copied();
            let (below, component) = match call.get(1) {
                Some("route") => (joined(base, text(0).unwrap_or_default()), text(1)),
                Some("index") => (base.clone(), text(0)),
                Some("prefix") => (joined(base, text(0).unwrap_or_default()), None),
                _ => (base.clone(), None),
            };
            if let Some(file) = component.filter(|file| !file.is_empty()) {
                let component = ["./", file.strip_prefix("./").unwrap_or(file)].concat();
                self.routes.push(page(below.clone(), Some(component), self.index.line_of(at)));
            }
            at = match arguments.children {
                Some(children) => {
                    open.push(below);
                    children + 1
                }
                None => arguments.end,
            };
        }
        self.routes
    }

    /// Behind a list that has ended, and behind the bracket of the call whose children it holds.
    fn close(&self, open: &mut Vec<String>, at: usize) -> usize {
        open.pop();
        let rest = self.rest(at);
        let behind = trim_start(rest);
        if !open.is_empty() && behind.starts_with(')') {
            at + rest.len() - behind.len() + 1
        } else {
            at
        }
    }

    /// The end of an item that is none of the calls: the comma behind it, or the bracket that closes the list.
    fn item_end(&self, from: usize) -> usize {
        let mut depth = 0;
        for (at, byte) in self.text.bytes().enumerate().skip(from) {
            match byte {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' if depth == 0 => return at,
                b')' | b']' | b'}' => depth -= 1,
                b',' if depth == 0 => return at,
                _ => {}
            }
        }
        self.text.len()
    }

    fn arguments(&self, from: usize) -> RouteArguments<'t> {
        let mut read = RouteArguments { texts: Vec::new(), children: None, end: from };
        loop {
            let rest = self.rest(read.end);
            if let Some((text, end)) = string_at(rest) {
                read.texts.push(text);
                read.end += end;
            } else {
                let inner = trim_start(rest);
                let at = read.end + rest.len() - inner.len();
                read.end = at + 1;
                match inner.chars().next() {
                    Some('[') => {
                        read.children = Some(at);
                        return read;
                    }
                    Some(')') | None => return read,
                    Some('{') => read.end = block_end(self.text, at),
                    Some(sign) => read.end = at + sign.len_utf8(),
                }
            }
            let rest = self.rest(read.end);
            let behind = trim_start(rest);
            let behind = trim_start(behind.strip_prefix(',').unwrap_or(behind));
            read.end += rest.len() - behind.len();
            if behind.starts_with(')') {
                read.end += 1;
                return read;
            }
        }
    }
}

/// A string at the start of a text, behind space: what it holds, and where it ends.
///
// port: src/extractors/plugins/javascript/routes/file-routes.ts#stringAt@d1ebe8273753
fn string_at(text: &str) -> Option<(&str, usize)> {
    let found = js_regex!(r#"^\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1"#).exec(text, 0)?;
    Some((found.get(2)?, found.end()))
}

fn joined(base: &str, path: &str) -> String {
    let whole = if path.starts_with('/') { path.to_string() } else { [base.strip_suffix('/').unwrap_or(base), "/", path].concat() };
    js_regex!(r"\/+", "g").replace(&*whole, "/")
}

#[cfg(test)]
mod tests {
    use file_core::File;

    use super::*;
    use crate::records::{Call, Calls};
    use crate::{read, Grammar};

    fn function_at(name: &'static str, line: u32, end_line: u32) -> Function<'static> {
        Function { name: name.into(), line, end_line, ..Function::default() }
    }

    /// Calls by their names and lines.
    fn calls(of: &[(&'static str, u32)]) -> Calls<'static> {
        let mut calls = Calls::default();
        calls.list.extend(of.iter().map(|&(name, line)| Call { name: name.into(), line, ..Call::default() }));
        calls
    }

    /// The routes that a reader finds: method, path, handler and line, with the names of their calls.
    fn routes_of(text: &str, functions: Vec<Function<'static>>, find: impl for<'t> Fn(&Index<'t>, &Analysis<'t>) -> Vec<Route<'t>>) -> Vec<String> {
        let (file, tree) = (File::default(), read(Grammar::TypeScript, text).unwrap());
        let index = Index::new(&file, &tree, "typescript", false);
        let said = |route: &Route| {
            let calls: Vec<_> = route.calls.iter().map(|call| &*call.name).collect();
            let method = route.http_method.as_deref().unwrap_or("any");
            format!("{method} {} {} {} {}", route.path, route.handler.as_deref().unwrap_or("-"), route.line, calls.join(",")).trim_end().to_string()
        };
        find(&index, &Analysis { functions, ..Analysis::default() }).iter().map(said).collect()
    }

    fn api_routes(text: &str, functions: Vec<Function<'static>>) -> Vec<String> {
        let place = Place { path: "pages/api/clubs.ts", frameworks: &["nextjs"] };
        routes_of(text, functions, |index, analysis| next_routes(index, place, analysis))
    }

    #[test]
    fn a_table_of_methods_has_its_own_keys_only() {
        let text = "{ GET: { POST: 1 }, PUT(req) {}, xGET: 1, DELETE, PATCHED: 2, HEAD   : 1, é: [OPTIONS], PATCH\n, OPTIONS } GET: 1";
        assert_eq!(object_method_keys(text, 0), ["GET", "PUT", "DELETE", "HEAD", "PATCH", "OPTIONS"]);
        assert_eq!(object_method_keys("{ OPTIONS   : 1, GET         : 1 }", 0), Vec::<&str>::new());
    }

    #[test]
    fn a_file_states_its_methods() {
        assert_eq!(declared_methods("import connect from 'next-connect'; connect().get(a) . post (b).get(c)"), ["GET", "POST"]);
        assert_eq!(declared_methods("connect().get(a).post(b)"), Vec::<&str>::new());
        assert_eq!(declared_methods("export default league.withMethods(wrap({ GET, POST: add }))"), ["GET", "POST"]);
        assert_eq!(declared_methods("const doors: Doors = { PUT: a };\ndoors[req.method.toUpperCase()](req); doors[method]"), ["PUT"]);
        // The word before the bracket begins at a letter, so a name with a sign in front is another one.
        assert_eq!(declared_methods("const $doors = { PUT: a };\n$doors[req.method](req)"), Vec::<&str>::new());
    }

    #[test]
    fn a_handler_serves_the_methods_that_it_tells_apart() {
        let of = |body: &str| {
            api_routes(&["export default function club(req, res) {\n", body, "\n}\n"].concat(), vec![function_at("club", 1, 2 + body.lines().count() as u32)])
        };
        assert_eq!(of("switch (req.method) { case 'GET': return a(); case `POST`: return b(); }"), ["GET /api/clubs club 1", "POST /api/clubs club 1"]);
        assert_eq!(of("if (req.method === 'POST') { if (kit) { save(); } return; }\nres.json(kit);"), ["POST /api/clubs club 1", "any /api/clubs club 1"]);
        assert_eq!(of("if (req.method === 'POST') { return; }\nres.status(405).end();"), ["POST /api/clubs club 1"]);
        assert_eq!(of("if (req.method !== 'POST') return;\nres.json(kit);"), ["POST /api/clubs club 1"]);
        assert_eq!(of("if (req.method == 'PUT') save(); else res.json(kit);"), ["PUT /api/clubs club 1", "any /api/clubs club 1"]);
        assert_eq!(of("if (req.method === 'OPTIONS') return res.end();\nres.json(kit);"), ["any /api/clubs club 1"]);
        assert_eq!(of("res.json(kit);"), ["any /api/clubs club 1"]);
    }

    #[test]
    fn a_handler_that_is_not_there_is_named() {
        assert_eq!(api_routes("export default withClub(kit(club));\n", vec![]), ["any /api/clubs - 1"]);
        assert_eq!(api_routes("export default withClub(club);\nconst doors = { GET: a };\ndoors[req.method]", vec![]), ["GET /api/clubs club 1"]);
        assert_eq!(
            api_routes("export default withClub(() => {\n  a(req.method === 'PUT');\n});\n", vec![function_at("default", 1, 3)]),
            ["PUT /api/clubs default 1"]
        );
        assert_eq!(api_routes("export function club() {}\n", vec![function_at("club", 1, 1)]), Vec::<String>::new());
    }

    #[test]
    fn what_follows_a_method_serves_the_others_or_refuses_them() {
        let branch = |rest: &str| goes_on_past_methods(&["function club() { if (kit && req.method === \"POST\") { if (é) {} }", rest].concat());
        assert!(branch(" res.json(kit); }"));
        for rest in [
            " }",
            " else { a(); } }",
            " res.status( 403 ).end(); }",
            " res.setHeader('allow', 'POST'); }",
            " throw 'Method Not Allowed'; }",
            " res.sendStatus(400) }",
        ] {
            assert!(!branch(rest), "{rest}");
        }
        assert!(!goes_on_past_methods("if (req.method === 'POST') save(); res.json(kit);"));
        assert!(!goes_on_past_methods("if (req.method === 'POST') { save("));
    }

    #[test]
    fn an_action_takes_the_calls_of_its_lines() {
        let text = "export const actions: Actions = {\n  default: async (event) => {\n    save(event, '}');\n  },\n  rename, 'move-in': async () => {\n    park({ a: \"\\\",\" }); // }\n  },\n  // The next one is not seen: a comment stands before it.\n  away: async () => {},\n  async remove({ é }) { drop(é); },\n  ...others,\n};\n";
        let functions = vec![function_at("rename", 20, 22), Function::setup(calls(&[("save", 3), ("park", 6), ("drop", 10)]))];
        assert_eq!(
            routes_of(text, functions, |index, analysis| svelte_action_routes(index, "/clubs", analysis)),
            ["POST /clubs - 2 save", "POST /clubs?/rename rename 20", "POST /clubs?/move-in - 5 park", "POST /clubs?/remove - 10 drop"]
        );
    }

    #[test]
    fn a_file_of_the_server_takes_what_its_handler_calls() {
        let of = |path: &str, text: &str, inner: &[(&'static str, u32)]| {
            let functions = vec![Function { calls: calls(inner), ..function_at("default", 1, 3) }];
            let place = Place { path, frameworks: &["nuxt"] };
            routes_of(text, functions, |index, analysis| nuxt_server_route(index, place, analysis).into_iter().collect())
        };
        let text = "export default defineEventHandler(async (event) => {\n  save(event);\n});\n";
        assert_eq!(of("server/api/clubs/[id].put.ts", text, &[("defineEventHandler", 1), ("save", 2)]), ["PUT /api/clubs/:id default 1 save"]);
        assert_eq!(of("server/routes/feed.dev.ts", text, &[("save", 2)]), ["any /feed default 1 save"]);
        assert_eq!(of("server/api/[...].ts", text, &[("proxyRequest", 2)]), Vec::<String>::new());
        assert_eq!(of("server/kit/club.ts", text, &[]), Vec::<String>::new());
    }

    #[test]
    fn the_name_of_a_file_is_a_path() {
        let of = |name| flat_route_path(flat_segments(name));
        assert_eq!(of("clubs.$id_.edit"), "/clubs/:id/edit");
        assert_eq!(of("($lang).sitemap[.]xml"), "/:lang?/sitemap.xml");
        assert_eq!(of("_auth.cars.(old).$"), "/cars/old?/*");
        assert_eq!(of("[_kit]._index"), "/_kit");
        assert_eq!(of("clubs[.é"), "/clubs.é");
    }

    #[test]
    fn a_configuration_nests_its_routes() {
        let text = "export default [\n  index('./home.tsx'), // the first\n  route('/clubs', \"clubs/all.tsx\", { id: 'a' }, [\n    route(':id', 'clubs/one.tsx'),\n    ...(live ? [route('x', 'y')] : []), ...prefix('kit/', [layout('kit.tsx', [route('a', './a.tsx')])]),\n  ]),\n  ...cars, route('open', 'open.tsx'";
        let place = Place { path: "app/routes.ts", frameworks: &["react-router-framework"] };
        let found = routes_of(text, vec![], |index, _| react_router_config(index, place));
        assert_eq!(found, ["any / - 2", "any /clubs - 3", "any /clubs/:id - 4", "any /clubs/kit/a - 5", "any /open - 7"]);
    }
}
