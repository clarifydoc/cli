//! The servers that a test starts itself (`src/extractors/plugins/rust/own-servers.ts`): no route of the project answers there.
//!
//! ```rust,ignore
//! let app = Router::new().route("/v1/matches", get(handler));
//! let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
//! let address = listener.local_addr().unwrap();
//! tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
//! fetch_matches(&client, &format!("http://{address}")).await // answered by `handler`
//! ```
//!
//! Only what the test says in full counts: each name between the address and the server has one `let`, the listener is served
//! once, and every handler is the test's own and asks nobody else ([`crate::own_handlers`]).

use std::borrow::Cow;
use std::cell::{OnceCell, RefCell};

use file_program::{BaseRef, DataSource, Forms, PathCall};
use js_regex::{built, dynamic, js_regex, JsRegex};
use lookup::LookupMap;
use model::{trim, trim_end, trim_start};

use crate::bindings::{Binding, Names};
use crate::format_text::render_format;
use crate::inline_tests::is_test_attribute;
use crate::rust_code::RustCode;
use crate::syntax::{arguments, closing, closing_in_code};
use crate::test_modules::is_for_tests;
use crate::text::{first_units, last_units};

/// How many names there can be between an address and its server, and how many functions deep a handler is read.
///
// port: src/extractors/plugins/rust/own-servers.ts#MAX_HOPS@a21db655c9dc
pub const MOST_STEPS: u32 = 5;

/// What can stand between a server and the text of its address.
///
// port: src/extractors/plugins/rust/own-servers.ts#SAME_VALUE@a8a035cf73f4
const SAME_VALUE: &str = r#"(?:\?|\.await|\.(?:unwrap|port|ip|to_string|to_owned|clone|as_str|as_ref|into)\(\)|\.expect\("[^"]*"\))"#;

/// Marks the requests that go to such a server.
///
// port: src/extractors/plugins/rust/own-servers.ts#markOwnServerRequests@383cfd6c7d24
pub fn mark_requests<'t>(forms: &'t Forms<'t>, sources: &mut [DataSource<'t>]) {
    let servers = Lazy::new(forms);
    for source in sources.iter_mut().filter(|source| source.kind == "api-call" && source.base.is_none()) {
        source.base = source.target.as_deref().and_then(|address| servers.server_of(address, source.line));
    }
}

/// Marks the arguments that are an address of such a server.
///
// port: src/extractors/plugins/rust/own-servers.ts#markOwnServerArguments@9a513ce1340c
pub fn mark_arguments<'t>(forms: &'t Forms<'t>, calls: &mut [PathCall<'t>]) {
    let servers = Lazy::new(forms);
    for call in calls {
        let bases: Vec<_> = call.arguments.iter().map(|argument| servers.server_of(argument.as_deref()?, call.line)).collect();
        if bases.iter().any(Option::is_some) {
            call.bases = bases;
        }
    }
}

/// The servers of a file, which is read for the first address whose host is no text.
struct Lazy<'t> {
    forms: &'t Forms<'t>,
    servers: OnceCell<Option<OwnServers<'t>>>,
}

impl<'t> Lazy<'t> {
    fn new(forms: &'t Forms<'t>) -> Self {
        Lazy { forms, servers: OnceCell::new() }
    }

    /// The server that an address on a line stands for, by the first name in it.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#ownServerRefs@ee720e2dd4a7
    // port: src/extractors/plugins/rust/own-servers.ts#OWN_SERVER@5989a9ca0551
    fn server_of(&self, address: &str, line: u32) -> Option<BaseRef<'t>> {
        let holes = host_holes(address)?;
        let servers = self.servers.get_or_init(|| OwnServers::of(self.forms)).as_ref()?;
        servers.has_all(&holes, line).then(|| BaseRef { kind: "own-server", key: Cow::Owned(holes[0].to_string()) })
    }
}

/// What the host of an address is made of: `ip` and `port` of `http://${ip}:${port}/x`, `base` of `${base}/x`. None: a text, or
/// something that nobody knows.
///
// port: src/extractors/plugins/rust/own-servers.ts#baseHoles@caec41449f6c
fn host_holes(address: &str) -> Option<Vec<&str>> {
    let mut at = js_regex!(r"^[a-z][a-z0-9+.-]*:\/\/", "i").exec(address, 0).map_or(0, |scheme| scheme.end());
    let has_scheme = at > 0;
    let mut holes = Vec::new();
    while let Some(byte) = address.as_bytes().get(at).filter(|byte| !matches!(byte, b'/' | b'?' | b'#')) {
        if *byte == b'{' {
            return None;
        }
        if address.as_bytes()[at..].starts_with(b"${") {
            let close = closing(address, at + 1)?;
            holes.push(&address[at + 2..close]);
            at = close;
        }
        if !has_scheme {
            break;
        }
        at += 1;
    }
    (!holes.is_empty()).then_some(holes)
}

/// A file with a test that can start a server.
pub struct OwnServers<'t> {
    pub code: RustCode<'t>,
    /// The names of each function, once they are asked for.
    names: Vec<OnceCell<Names<'t>>>,
    /// What was found of a listener, by the place of its function, and of a function.
    listeners: RefCell<LookupMap<(usize, String), bool>>,
    pub handlers: RefCell<LookupMap<usize, bool>>,
    by_name: LookupMap<&'t str, Vec<usize>>,
    /// The function that each function stands in, and those that stand in it.
    parents: Vec<Option<usize>>,
    inner: Vec<Vec<usize>>,
    modules: Vec<Module>,
    /// The paths of the `use` declarations.
    used: Vec<&'t str>,
}

/// A module that is written out in the file.
struct Module {
    from: usize,
    to: usize,
    is_for_tests: bool,
}

impl<'t> OwnServers<'t> {
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.of@f27ffe7d4336
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.constructor@a63aa2e75a48
    fn of(forms: &'t Forms<'t>) -> Option<Self> {
        if !js_regex!(r"\bserve\s*\(|\bMockServer\b|\bmockito\b").test(forms.text)
            || !js_regex!(r"\baxum\b|\bwiremock\b|\bhttpmock\b|\bmockito\b").test(forms.text)
        {
            return None;
        }
        let code = RustCode::of(forms);
        let text = forms.code_text;
        let modules = js_regex!(r"\bmod\s+\w+\s*\{", "g").match_all(text).filter_map(|found| {
            let from = found.end() - 1;
            Some(Module { from, to: closing_in_code(text, from)?, is_for_tests: attributes_before(text, found.start()).any(is_for_tests) })
        });
        let modules = modules.collect();
        let count = code.functions.len();
        let (mut parents, mut inner, mut by_name) = (vec![None; count], vec![Vec::new(); count], LookupMap::<_, Vec<usize>>::new());
        let mut open: Vec<usize> = Vec::new();
        for (index, function) in code.functions.iter().enumerate() {
            while open.last().is_some_and(|around| code.functions[*around].to < function.at) {
                open.pop();
            }
            if let Some(around) = open.last() {
                parents[index] = Some(*around);
                inner[*around].push(index);
            }
            open.push(index);
            // The name alone means no method.
            if !code.types.iter().any(|block| block.from < function.at && function.at < block.to) {
                by_name.entry(function.name).or_default().push(index);
            }
        }
        let used = js_regex!(r"\buse\s+(?:::)?([^;]*);", "g").match_all(text).filter_map(|found| found.get(1)).collect();
        let names = (0..count).map(|_| OnceCell::new()).collect();
        Some(OwnServers { code, names, listeners: RefCell::default(), handlers: RefCell::default(), by_name, parents, inner, modules, used })
    }

    /// Whether the line is in a test that starts the server of these names itself.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.serverOf@9e78b0584a40
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.holesAreOwn@6b66fe3fa458
    fn has_all(&self, holes: &[&str], line: u32) -> bool {
        let forms = self.code.forms;
        let row = line as usize - 1;
        if row >= forms.count() {
            return false;
        }
        let text = first_units(&forms.text[forms.start_of(row)..], 400);
        let at = forms.start_of(row) + (text.len() - trim_start(text).len());
        self.code.index_at(at).is_some_and(|function| self.is_test(function) && holes.iter().all(|hole| self.is_address(function, hole, at, 0)))
    }

    /// Whether a name means what one of these crates has: the file imports it from there and from nowhere else, and does not
    /// declare it.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.imported@906a595a4768
    pub fn is_from(&self, name: &str, crates: &[&str]) -> bool {
        let binds = dynamic(&[r"\b", name, r"\b(?!\s*(?:::|as\b))"].concat(), "").expect("a name is a pattern");
        let is_theirs = |path: &str| crates.contains(&js_regex!(r"^\w+").exec(path, 0).map_or("", |first| first.as_str()));
        let mut named = self.used.iter().filter(|path| binds.test(**path)).peekable();
        let is_imported =
            if named.peek().is_some() { named.all(|path| is_theirs(path)) } else { self.used.iter().any(|path| path.contains('*') && is_theirs(path)) };
        let declares = || dynamic(&[r"\b(?:struct|enum|type|trait|fn)\s+", name, r"\b"].concat(), "").expect("a name is a pattern");
        is_imported && !declares().test(self.code.forms.code_text)
    }

    /// Whether a value is the address of a server of the test: `address`, `listener.local_addr().unwrap().port()`,
    /// `server.uri()`, or a `format!` of them.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isOwnAddress@f3057a32d685
    // port: src/extractors/plugins/rust/own-servers.ts#VALUE_RE@43b5f016c6bc
    fn is_address(&self, function: usize, value: &str, at: usize, steps: u32) -> bool {
        if steps > MOST_STEPS {
            return false;
        }
        if let Some(call) = js_regex!(r#"^&?\s*format!\s*\(\s*"([^"\\]*)"\s*,?([\s\S]*)\)$"#).exec(trim(value), 0) {
            let address = render_format(call.get(1).unwrap_or_default(), &arguments(call.get(2).unwrap_or_default()));
            let holes = address.as_deref().and_then(host_holes);
            return holes.is_some_and(|holes| holes.iter().all(|hole| self.is_address(function, hole, at, steps + 1)));
        }
        let value = compact(value);
        let pattern = built!(JsRegex::new(
            &[r"^&?(?:mut\s)?([a-z_]\w*)((?:", SAME_VALUE, r"|\.(?:local_addr|uri|url|base_url|address|host_with_port|socket_address)\(\))*)$"].concat(),
            ""
        ));
        let Some(found) = pattern.exec(&*value, 0) else { return false };
        let (name, calls) = (found.get(1).unwrap_or_default(), found.get(2).unwrap_or_default());
        let Some(bound) = self.names(function).binding(name, at) else { return false };
        if calls.contains(".local_addr()") {
            self.is_served(function, name, bound)
        } else if js_regex!(r"\.(?:uri|url|base_url|address|host_with_port|socket_address)\(\)").test(calls) {
            self.is_mock_server(function, name, bound)
        } else {
            self.is_address(function, bound.value, bound.at, steps + 1)
        }
    }

    /// Whether a listener is given to `axum::serve` once, with a router of the test, and to nothing else.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.servesOwnRouter@a75e4d465630
    fn is_served(&self, function: usize, listener: &str, bound: &Binding) -> bool {
        let key = (self.code.functions[function].from, listener.to_string());
        let known = self.listeners.borrow().get(&key).copied();
        known.unwrap_or_else(|| {
            let is_served = self.serves_own_router(function, listener, bound).unwrap_or(false);
            self.listeners.borrow_mut().insert(key, is_served);
            is_served
        })
    }

    // port: src/extractors/plugins/rust/own-servers.ts#LISTENER_RE@544c77ec6b38
    fn serves_own_router(&self, function: usize, listener: &str, bound: &Binding) -> Option<bool> {
        if !built!(JsRegex::new(&[r"^(?:\w+::)*TcpListener::bind\([^;]*\)", SAME_VALUE, "*$"].concat(), "")).test(&*compact(bound.value)) {
            return None;
        }
        let code = self.code.forms.code_text;
        let mut open = None;
        for at in self.names(function).uses(listener).iter().filter(|at| **at >= bound.from) {
            let after = first_units(&code[at + listener.len()..], 80);
            // Its address is read, or it is the name of a field (`Club { listener: other }`).
            if js_regex!(r"^\s*(?:\.\s*local_addr\s*\(|:(?!:))").test(after) {
                continue;
            }
            let call = js_regex!(r"(?<![\w.:])(axum::)?serve\s*\(\s*$").exec(last_units(&code[..*at], 80), 0)?;
            if open.is_some() || !trim_start(after).starts_with(',') || call.get(1).is_none() && !self.is_from("serve", &["axum"]) {
                return None;
            }
            open = code[..*at].rfind('(');
        }
        let open = open?;
        let router = second_argument(&self.code.forms.kept_text[open + 1..closing_in_code(code, open)?])?;
        Some(self.is_router(function, router, open, 0))
    }

    /// Whether a value is a server of a library that has prepared answers, and passes no request on.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isMockServer@5c9b0871c62f
    // port: src/extractors/plugins/rust/own-servers.ts#MOCK_SERVER_RE@80f31da04f16
    fn is_mock_server(&self, function: usize, name: &str, bound: &Binding) -> bool {
        let value = compact(bound.value);
        let pattern = built!(JsRegex::new(
            &[r"^(?:(wiremock|httpmock)::)?MockServer::start(?:_async)?\(\)", SAME_VALUE, r"*$|^(mockito::)?Server::new(?:_async)?\(\)", SAME_VALUE, "*$"]
                .concat(),
            ""
        ));
        let Some(found) = pattern.exec(&*value, 0) else { return false };
        let is_known = found.first_of(1..=2).is_some()
            || if value.starts_with("Server::") { self.is_from("Server", &["mockito"]) } else { self.is_from("MockServer", &["wiremock", "httpmock"]) };
        let code = self.code.forms.code_text;
        let passes_on = |at: &usize| *at > bound.at && js_regex!(r"^\s*\.\s*(?:forward_to|proxy|record)").test(first_units(&code[at + name.len()..], 80));
        is_known && !self.names(function).uses(name).iter().any(passes_on)
    }

    /// Whether a value is a router whose handlers are all the test's: `Router::new().route(…)…`, or a variable that holds one.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isOwnRouter@db3e7846c3fc
    // port: src/extractors/plugins/rust/own-servers.ts#ROUTER_HEAD_RE@aa60711577f6
    fn is_router(&self, function: usize, value: &str, at: usize, steps: u32) -> bool {
        if steps > MOST_STEPS {
            return false;
        }
        let value = trim(value);
        let (length, mut has_handler) = match js_regex!(r"^(axum::)?(?:routing::)?Router(?:::<[^()]*?>)?::new\(\s*\)").exec(value, 0) {
            Some(head) if head.get(1).is_some() || self.is_from("Router", &["axum"]) => (head.end(), false),
            Some(_) => return false,
            None => {
                let Some(name) = js_regex!(r"^[a-z_]\w*").exec(value, 0) else { return false };
                let bound = self.names(function).binding(name.as_str(), at);
                if !bound.is_some_and(|bound| self.is_router(function, bound.value, bound.at, steps + 1)) {
                    return false;
                }
                (name.end(), true)
            }
        };
        let Some(calls) = calls_of(&value[length..]) else { return false };
        for (name, given) in calls.into_iter().filter(|call| !keeps_handlers(call.0)) {
            let second = second_argument(given);
            let is_own = match name {
                "route" => second.is_some_and(|second| self.is_method_router(function, second, at)),
                "fallback" | "method_not_allowed_fallback" => self.is_handler(function, given, at),
                "layer" | "route_layer" => self.is_layer(function, given, at),
                "merge" => self.is_router(function, given, at, steps + 1),
                "nest" => second.is_some_and(|second| self.is_router(function, second, at, steps + 1)),
                _ => false,
            };
            if !is_own {
                return false;
            }
            has_handler |= !name.ends_with("layer");
        }
        has_handler
    }

    /// `get(handler).post(|| async { … })`.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isOwnVerbRouter@e0cef8f876d3
    // port: src/extractors/plugins/rust/own-servers.ts#VERB_ROUTER_RE@3638ccde5d7d
    // port: src/extractors/plugins/rust/own-servers.ts#VERB_STEPS@3ea471dbfa8d
    fn is_method_router(&self, function: usize, value: &str, at: usize) -> bool {
        let value = trim(value);
        let head = js_regex!(r"^(?:axum::)?(?:routing::)?(?:get|post|put|patch|delete|head|options|trace|connect|any)\s*\(").exec(value, 0);
        let Some(head) = head.map(|head| head.as_str()) else { return false };
        let from = head.rfind(':').map_or(0, |colon| colon + 1);
        let open = head.len() - 1;
        // Read as one more call of the chain.
        let chain = [".", trim_end(&value[from..open]), &value[open..]].concat();
        calls_of(&chain).is_some_and(|calls| {
            calls.iter().all(|(name, given)| {
                let is_method = matches!(*name, "get" | "post" | "put" | "patch" | "delete" | "head" | "options" | "trace" | "connect" | "any" | "fallback");
                keeps_handlers(name) || is_method && self.is_handler(function, given, at) || name.ends_with("layer") && self.is_layer(function, given, at)
            })
        })
    }

    /// Whether a layer passes a request on to its own router alone: one of a library, or a function of the test.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isOwnLayer@0d02bbbd570f
    // port: src/extractors/plugins/rust/own-servers.ts#LAYER_RE@f1c9e63adedb
    // port: src/extractors/plugins/rust/own-servers.ts#LAYER_CRATES@9ad72fcf406b
    // port: src/extractors/plugins/rust/own-servers.ts#MIDDLEWARE_RE@e5abc1ac037a
    fn is_layer(&self, function: usize, value: &str, at: usize) -> bool {
        let value = trim(value);
        if let Some(call) = js_regex!(r"^(?:axum::)?(?:middleware::)?from_fn(_with_state)?\s*\(").exec(value, 0) {
            let Some(close) = closing(value, call.end() - 1) else { return false };
            let given = &value[call.end()..close];
            let handler = if call.get(1).is_some() { second_argument(given) } else { Some(given) };
            return handler.is_some_and(|handler| self.is_handler(function, handler, at));
        }
        let layer =
            js_regex!(r"^((?:axum|tower_http)::(?:\w+::)*)?(Extension(?=\()|(?:TraceLayer|CorsLayer|CompressionLayer|TimeoutLayer|DefaultBodyLimit)(?=::))");
        layer.exec(value, 0).is_some_and(|found| found.get(1).is_some() || self.is_from(found.get(2).unwrap_or_default(), &["axum", "tower_http"]))
    }

    /// The function that a name means in a function: one that stands in it or in one around it, or one of its module of tests.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.testFn@de9e7b75746d
    pub fn function_named(&self, function: usize, name: &str) -> Option<usize> {
        let named = self.by_name.get(name)?;
        let only = |is_near: &dyn Fn(usize) -> bool| {
            let mut near = named.iter().copied().filter(|other| is_near(*other));
            near.next().map(|first| near.next().is_none().then_some(first))
        };
        let around = std::iter::successors(Some(function), |inner| self.parents[*inner]);
        for around in around {
            if let Some(found) = only(&|other| self.parents[other] == Some(around)) {
                return found;
            }
        }
        if !self.is_in_test_module(function) {
            return None;
        }
        let home = self.module_at(self.code.functions[function].at);
        only(&|other| self.parents[other].is_none() && self.module_at(self.code.functions[other].at) == home)?
    }

    /// Where the innermost module around a place begins.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.modAt@505beb25bef0
    fn module_at(&self, at: usize) -> Option<usize> {
        self.modules.iter().filter(|module| module.from < at && at < module.to).map(|module| module.from).max()
    }

    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.inTestModule@0329ec6f3fc8
    fn is_in_test_module(&self, function: usize) -> bool {
        let at = self.code.functions[function].at;
        self.modules.iter().any(|module| module.is_for_tests && module.from < at && at < module.to)
    }

    /// A test by its attribute, or a function of a module of tests.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.isTest@c1d2200ea659
    fn is_test(&self, function: usize) -> bool {
        self.is_in_test_module(function) || attributes_before(self.code.forms.code_text, self.code.functions[function].at).any(is_test_attribute)
    }

    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.namesOf@3a6893c113cb
    pub fn names(&self, function: usize) -> &Names<'t> {
        self.names[function].get_or_init(|| Names::of(&self.code, function, &self.inner[function]))
    }
}

/// A call of a router's chain that adds no handler.
///
// port: src/extractors/plugins/rust/own-servers.ts#NEUTRAL_STEPS@62b15128e11e
fn keeps_handlers(name: &str) -> bool {
    matches!(name, "with_state" | "into_make_service" | "into_make_service_with_connect_info" | "clone")
}

/// The attributes of what is declared at a place, without their brackets.
///
// port: src/extractors/plugins/rust/own-servers.ts#attributesBefore@081de22eb0a7
fn attributes_before(code: &str, at: usize) -> impl Iterator<Item = &str> {
    let from = code[..at].rfind(['}', ';', '{']).map_or(0, |end| end + 1);
    js_regex!(r"#\[\s*([^\]]*)", "g").match_all(&code[from..at]).filter_map(|found| found.get(1))
}

/// What follows the first argument of a list. None: nothing does.
///
// port: src/extractors/plugins/rust/own-servers.ts#secondArgument@0cf1e1528bca
fn second_argument(list: &str) -> Option<&str> {
    let first = arguments(list).first()?.len();
    list.get(first + 1..).map(trim)
}

/// The calls of a chain with what each is given: `.route("/x", get(h)).with_state(s)`. None: there is something else in it.
///
// port: src/extractors/plugins/rust/own-servers.ts#chainSteps@9a472a2ab2fc
fn calls_of(chain: &str) -> Option<Vec<(&str, &str)>> {
    let (mut all, mut rest) = (Vec::new(), chain);
    while let Some(call) = js_regex!(r"^\s*\.\s*([a-z_]\w*)\s*(?:::<[^()]*?>)?\s*\(").exec(first_units(rest, 400), 0) {
        let close = closing(rest, call.end() - 1)?;
        let given = trim(&rest[call.end()..close]);
        all.push((call.get(1)?, given.strip_suffix(',').unwrap_or(given)));
        rest = &rest[close + 1..];
    }
    trim(rest).is_empty().then_some(all)
}

/// A value without the white space of its layout.
///
// port: src/extractors/plugins/rust/own-servers.ts#compact@3a6a2ddf022c
fn compact(value: &str) -> String {
    let value = js_regex!(r#""[^"]*"|\s+"#, "g").replace_with(value, |found| if found.as_str().starts_with('"') { found.as_str() } else { "" });
    js_regex!(r"^&mut(?=[a-z_])").replace(&*value, "&")
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::data_sources::sources;
    use crate::request_wrappers::path_calls;
    use crate::testkit::with_forms;

    const OWN: &str = r#"Router::new().route("/v1/matches", get(|| async { "[]" }))"#;
    const REQUEST: &str = r#"client.get(format!("http://{address}/v1/matches")).send().await.unwrap();"#;

    /// A file with a test of this body; `beside` stands next to the test.
    fn test_file(body: &str, beside: &str) -> String {
        [
            "use axum::{routing::get, Router};\npub async fn list_matches() -> &'static str { \"[]\" }\n#[cfg(test)]\nmod tests {\n    use super::*;\n    ",
            beside,
            "\n    #[tokio::test]\n    async fn reads() {\n        ",
            body,
            "\n    }\n}\n",
        ]
        .concat()
    }

    /// The statements that serve a router on a free port.
    fn serve(router: &str) -> String {
        [
            "let app = ",
            router,
            ";\nlet listener = tokio::net::TcpListener::bind(\"127.0.0.1:0\").await.unwrap();\nlet address = listener.local_addr().unwrap();\n",
            "tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });\n",
        ]
        .concat()
    }

    /// The own server of each request for matches in a file, `-` for none.
    fn servers(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let mut all = sources(forms);
            mark_requests(forms, &mut all);
            let requests = all.iter().filter(|source| source.target.as_deref().is_some_and(|target| target.contains("matches")));
            requests.map(|source| source.base.as_ref().map_or("-", |base| &base.key).to_string()).collect()
        })
    }

    /// Whether a test that serves this router asks itself.
    pub fn is_own(router: &str, beside: &str) -> bool {
        is_own_after("", router, beside)
    }

    pub fn is_own_after(before: &str, router: &str, beside: &str) -> bool {
        servers(&test_file(&[before, "\n", &serve(router), REQUEST].concat(), beside)) == ["address"]
    }

    fn of_body(body: &str, beside: &str) -> String {
        servers(&test_file(body, beside)).join(" ")
    }

    #[test]
    fn a_request_to_the_listener_of_a_test_is_its_own() {
        assert!(is_own(OWN, ""));
        let body = [&serve(OWN), REQUEST].concat();
        let outside =
            test_file("", "").replace("#[cfg(test)]\nmod tests", "mod kit").replace("#[tokio::test]", "").replace("reads() {", &["reads() {", &body].concat());
        assert_eq!(servers(&outside), ["-"]);
        assert_eq!(servers(&outside.replace("async fn reads", "#[tokio::test]\nasync fn reads")), ["address"]);

        let port = body.replace("address = listener.local_addr().unwrap()", "port = listener.local_addr()?.port()").replace("{address}", "127.0.0.1:{port}");
        assert_eq!(of_body(&port, ""), "port");
        let named = body.replace("format!(\"http://{address}/v1/matches\")", "format!(\"{base}/v1/matches\")");
        assert_eq!(of_body(&named.replace("client.get", "let base = format!(\"http://{}\", address);\nclient.get"), ""), "address");
        assert_eq!(of_body(&named.replace("client.get", "let base = format!(\"http://cup/{}\", address);\nclient.get"), ""), "-");
        assert_eq!(of_body(&body.replace("{address}", "{address}:{port}"), ""), "-");
    }

    #[test]
    fn a_listener_is_served_once_and_given_to_nobody() {
        let body = [&serve(OWN), REQUEST].concat();
        assert_eq!(of_body(&body.replace("axum::serve(listener, app).await.unwrap()", "launch(listener).await"), ""), "-");
        assert_eq!(of_body(&[&body, "\naxum::serve(listener, app);"].concat(), ""), "-");
        assert_eq!(of_body(&[&body, "\nlet club = Club { listener: other };"].concat(), ""), "address");
        assert_eq!(of_body(&body.replace("axum::serve", "serve"), ""), "-");
        assert_eq!(of_body(&body.replace("axum::serve", "serve"), "use axum::serve;"), "address");
        assert_eq!(of_body(&body.replace("tokio::net::TcpListener::bind", "bind_to"), ""), "-");
        assert_eq!(of_body(&[&body, "\nlet address = live_host();"].concat(), ""), "-");
        assert_eq!(of_body(&body.replace("let address =", "let mut address =").replace("client.", "address = live_host();\nclient."), ""), "-");
        for hidden in [
            "for address in hosts() { @ }",
            "if let Ok(address) = host() { @ }",
            "match host() { Live { address, .. } => { @ } _ => {} }",
            "let read = |address: String| @",
        ] {
            assert_eq!(of_body(&[&serve(OWN), &*hidden.replace('@', REQUEST)].concat(), ""), "-", "{hidden}");
        }
    }

    #[test]
    fn a_router_is_own_with_all_that_is_put_in_it() {
        assert!(is_own(&[OWN, ".with_state(seen).into_make_service()"].concat(), ""));
        assert!(is_own(&["axum::Router::new().nest(\"/cup\", ", OWN, ").merge(", OWN, ",)"].concat(), ""));
        assert!(is_own("Router::new().route(\"/a\", axum::routing::get(|| async { 1 }).post(|| async { 2 }))", ""));
        // Blanks before a bracket count for nothing, however many there are.
        assert!(is_own(&["Router::new().route(\"/a\", get", &" ".repeat(400), "(|| async { 1 }))"].concat(), ""));
        for other in [
            "league::app()",
            "build()",
            "Router::new()",
            "Router::new().with_state(seen)",
            "Router::new().fallback(|| async { 1 }) + 1",
            "Router::new().route(\"/a\")",
        ] {
            assert!(!is_own(other, ""), "{other}");
        }
        assert!(!is_own(&[OWN, ".merge(league::app())"].concat(), ""));
        assert!(!is_own(&[OWN, ".fallback_service(league::app())"].concat(), ""));
        assert!(!is_own("Router::new().route(\"/a\", get(|| async { 1 }).post(list_matches))", ""));
    }

    #[test]
    fn a_layer_is_one_of_a_library_or_of_the_test() {
        let with = |layer: &str| [OWN, ".layer(", layer, ")"].concat();
        assert!(is_own(&with("tower_http::trace::TraceLayer::new_for_http()"), ""));
        assert!(!is_own(&with("TraceLayer::new_for_http()"), ""));
        assert!(is_own(&with("TraceLayer::new_for_http()"), "use tower_http::trace::TraceLayer;"));
        assert!(is_own(&with("Extension(seen)"), "use axum::Extension;"));
        assert!(!is_own(&with("ForwardLayer::new(real)"), "use axum::ForwardLayer;"));
        let beside = "async fn beside(req: Request, next: Next) -> Response { next.run(req).await }";
        assert!(is_own(&with("axum::middleware::from_fn(beside)"), beside));
        assert!(is_own(&with("from_fn_with_state(seen, beside)"), beside));
        assert!(!is_own(&with("from_fn_with_state(beside, seen)"), beside));
    }

    #[test]
    fn a_mock_server_is_known_by_its_import() {
        let body = "let server = MockServer::start().await;\nclient.get(format!(\"{}/v1/matches\", server.uri())).send().await;";
        assert_eq!(of_body(body, "use wiremock::{matchers::method, Mock, MockServer};"), "server.uri()");
        assert_eq!(of_body(body, "use httpmock::prelude::*;"), "server.uri()");
        assert_eq!(of_body(body, "use wiremock::matchers::method;"), "-");
        assert_eq!(of_body(body, "use kit::MockServer;\nuse wiremock::*;"), "-");
        assert_eq!(of_body(body, "use wiremock::*;\nstruct MockServer;"), "-");
        assert_eq!(of_body(&body.replace("MockServer", "wiremock::MockServer"), ""), "server.uri()");
        assert_eq!(of_body(&[body, "\nserver.forward_to(LIVE);"].concat(), "use httpmock::prelude::*;"), "-");
        let mockito = "let mut cup = mockito::Server::new_async().await;\nclient.get(cup.url() + \"/v1/matches\").send();\nlet at = cup.url();\nclient.get(format!(\"{at}/v1/matches\")).send();";
        assert!(of_body(mockito, "").ends_with("at"));
    }

    #[test]
    fn an_argument_is_an_address() {
        let body = [&serve(OWN), "fetch_matches(&client, &format!(\"http://{address}\"), \"token\").await;\nfetch_matches(&client, \"/a\");"].concat();
        with_forms(&test_file(&body, ""), |forms| {
            let mut calls = path_calls(forms);
            mark_arguments(forms, &mut calls);
            let told = |call: &PathCall| call.bases.iter().map(|base| base.as_ref().map_or("-", |base| &base.key).to_string()).collect::<Vec<_>>();
            let all: Vec<_> = calls.iter().filter(|call| call.callee == "fetch_matches").map(told).collect();
            assert_eq!(all, [vec!["-", "address", "-"], vec![]]);
        });
    }

    #[test]
    fn a_host_is_made_of_names() {
        assert_eq!(host_holes("http://${ip}:${port}/x/${id}"), Some(vec!["ip", "port"]));
        assert_eq!(host_holes("${base}${path}"), Some(vec!["base"]));
        assert_eq!(host_holes("HTTPS://é${a.b({ c })}?q"), Some(vec!["a.b({ c })"]));
        for none in ["/x/${id}", "http://cup/${id}", "http://{}/x", "http://${ip", "", "{base}/x"] {
            assert_eq!(host_holes(none), None, "{none}");
        }
    }

    #[test]
    fn a_chain_has_calls_alone() {
        assert_eq!(calls_of(" .route(\"/a)\", get(h),)\n  . nest :: <S> ( ) ").map(|calls| calls.len()), None);
        assert_eq!(calls_of(".route(\"/a)\", get(h),)\n  . nest::<S> ( ) "), Some(vec![("route", "\"/a)\", get(h)"), ("nest", "")]));
        assert_eq!(calls_of(".a().b"), None);
        assert_eq!(calls_of(".a("), None);
        assert_eq!(second_argument("\"/a, b\", get(h), 3"), Some("get(h), 3"));
        assert_eq!(second_argument("a"), None);
    }
}
