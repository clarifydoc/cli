//! The registrations of a file, read line by line. There is no tree here: a router is known by the variable that holds it, and
//! a block by how deep its braces stand.

use std::borrow::Cow;

use file_core::is_http_verb;
use file_program::{Hole, Place, Route};
use js_regex::{js_regex, JsRegex};
use lookup::{LookupMap, LookupSet};
use model::trim;

use super::arguments::{arguments_behind, arguments_in, call_arguments, chained, is_function, open_arguments_at};
use super::guards::{auth, called, group_guards, is_string, Guard};
use super::handlers::{unwrapped, Handled};
use super::paths::{join, method_words, verbs_named, Paths};
use super::spans::{brace_delta, closing_brace, returned_types, Braces};
use super::told::{Of, Told};
use super::values::Values;
use super::{closure_calls, At};
use crate::constants::constants;
use crate::imports::imports_in;
use crate::text::Text;

/// The body of a function that registers under a path of its own: `r.Route("/clubs", func(r chi.Router) {`.
struct Block<'t> {
    /// How deep its lines stand. It is open until a line stands less deep.
    depth: i64,
    prefix: &'t str,
    /// What is added in it.
    guards: Vec<Guard<'t>>,
    /// How many guards stood around it where it begins: its own ones come behind those.
    outer: usize,
    /// Its first route and the first that is told in it.
    routes: usize,
    told: usize,
}

/// The depth of a block that begins and ends on the line that is read: only the end of the line ends it.
const ON_ONE_LINE: i64 = i64::MIN / 2;

/// A block as a line writes it.
struct Opened<'t> {
    /// The router, and where on the line it stands.
    router: &'t str,
    at: usize,
    prefix: &'t str,
    closed: bool,
    behind: Vec<&'t str>,
}

/// What a route was registered with.
struct Registered<'t> {
    inherited: Vec<Guard<'t>>,
    own: Vec<Guard<'t>>,
    /// Its block can still name guards behind its end.
    in_block: bool,
    /// The router takes the handler first, and what stands behind a function on the spot goes before it.
    handler_first: bool,
}

/// What stands before the method in a chain: `r.With(mw).Get(`.
#[derive(Default)]
struct Chain<'t> {
    guards: Vec<Guard<'t>>,
    router: Option<&'t str>,
}

impl<'t> Chain<'t> {
    /// The router of a call: behind a bracket the one that the chain begins with.
    fn router(&self, written: &'t str) -> &'t str {
        if written == ")" {
            self.router.unwrap_or_default()
        } else {
            written
        }
    }
}

pub struct Reading<'t, 'f> {
    text: &'f Text<'t>,
    pub routes: Vec<Route<'t>>,
    pub told: Vec<Told<'t>>,
    /// By the place of the route.
    registered: Vec<Registered<'t>>,
    /// The routes with a handler on the spot.
    inline: Vec<usize>,
    last_inline: bool,
    last_handler_first: bool,
    /// The routers of the function, by their variables: whether the function is given it, or gives it back.
    routers: LookupMap<&'t str, bool>,
    prefixes: LookupMap<&'t str, String>,
    guards: LookupMap<&'t str, Vec<Guard<'t>>>,
    blocks: Vec<Block<'t>>,
    /// The last block is one of this line alone.
    on_one_line: bool,
    depth: i64,
    /// The function that the lines are in, and the same until its last brace.
    function: Option<&'t str>,
    registrar: Option<&'t str>,
    /// The function gives back the router that it makes.
    returns_router: bool,
    /// The variables of the function that hold a composite literal, and the types that its functions give.
    built: LookupMap<&'t str, Vec<&'t str>>,
    paths: Paths<'t>,
    values: Values<'t, 'f>,
    /// The names of `net/http`: what is called on one is a request.
    clients: LookupSet<String>,
    echo: Echo<'t>,
    /// The variables of the package that hold a router.
    package_routers: LookupSet<&'t str>,
}

/// What the file tells of Echo, whose routers take the handler before the other steps.
struct Echo<'t> {
    /// Its names.
    packages: LookupSet<String>,
    /// Whether a variable holds one of its routers.
    routers: LookupMap<&'t str, bool>,
    /// The file imports no other router.
    is_only: bool,
    /// The file names it anywhere: a path without a slash is glued to what it stands under.
    is_named: bool,
}

impl<'t> Echo<'t> {
    /// Whether a type or what makes a router is Echo's: `*echo.Group`, `echo.New(`.
    fn is_type(&self, written: &str) -> bool {
        js_regex!(r"(\w+)\s*\.\s*\w+\s*\(?$").first_group(trim(written)).is_some_and(|package| self.packages.contains(package))
    }

    fn has(&self, router: &str) -> bool {
        self.routers.get(router).copied().unwrap_or(self.is_only)
    }
}

/// The method of a verb in title case (`Get`), as chi and fiber write it.
// port: src/extractors/plugins/go/routes.ts#HTTP_VERBS_TITLE@1a2d34438324
fn capitals(verb: &str) -> Cow<'static, str> {
    verb.to_ascii_uppercase().into()
}

/// A variable of the package that holds a router.
fn package_router() -> &'static JsRegex {
    js_regex!(
        r"^var\s+([A-Za-z_]\w*)\s+\*?((?:gin\.(?:RouterGroup|Engine|IRoutes|IRouter)|echo\.(?:Echo|Group)|chi\.(?:Router|Mux)|mux\.Router|fiber\.(?:App|Router)))\b"
    )
}

impl<'t, 'f> Reading<'t, 'f> {
    pub fn new(text: &'f Text<'t>) -> Self {
        let lines = || (0..text.count()).map(|row| text.served.row(row));
        let imports = imports_in(lines());
        let (mut packages, mut clients, mut echo_names) = (LookupSet::new(), LookupSet::new(), LookupSet::new());
        for import in &imports {
            // port: src/extractors/plugins/go/routes.ts#ECHO_IMPORT_RE@b7c55900db49
            let is_echo = js_regex!(r"(?:^|\/)labstack\/echo(?:\/v\d+)?$").test(&*import.source);
            for name in &import.specifiers {
                packages.insert(name.to_string());
                if import.source == "net/http" {
                    clients.insert(name.to_string());
                }
                if is_echo {
                    let is_version = js_regex!(r"^v\d+$").test(&**name);
                    let before = || import.source.rsplit('/').nth(1).unwrap_or(&import.source);
                    echo_names.insert(if is_version { before().to_owned() } else { name.to_string() });
                }
            }
        }
        // port: src/extractors/plugins/go/routes.ts#OTHER_ROUTER_IMPORT_RE@a9d3e9113f92
        let other = js_regex!(
            r"(?:^|\/)(?:gin-gonic\/gin|gofiber\/fiber|go-chi\/chi|gorilla\/mux|julienschmidt\/httprouter|kataras\/iris|beego|macaron|hertz)(?:\/|$)"
        );
        let is_only = !echo_names.is_empty() && !imports.iter().any(|import| other.test(&*import.source));
        let is_named = lines().any(|line| line.contains("labstack/echo"));
        let mut echo = Echo { packages: echo_names, routers: LookupMap::new(), is_only, is_named };
        let mut package_routers = LookupSet::new();
        for line in lines() {
            let Some(found) = package_router().exec(line, 0) else { continue };
            let (Some(name), Some(of)) = (found.get(1), found.get(2)) else { continue };
            package_routers.insert(name);
            let is_echo = echo.is_type(of);
            echo.routers.insert(name, is_echo);
        }
        Reading {
            text,
            routes: Vec::new(),
            told: Vec::new(),
            registered: Vec::new(),
            inline: Vec::new(),
            last_inline: false,
            last_handler_first: false,
            routers: LookupMap::new(),
            prefixes: LookupMap::new(),
            guards: LookupMap::new(),
            blocks: Vec::new(),
            on_one_line: false,
            depth: 0,
            function: None,
            registrar: None,
            returns_router: false,
            built: LookupMap::new(),
            paths: Paths { constants: constants(lines()), packages, holes: Vec::new() },
            values: Values::new(text),
            clients,
            echo,
            package_routers,
        }
    }

    fn at(&self, row: usize) -> At<'t, 'f> {
        At { text: self.text, row }
    }

    fn prefix_of(&self, router: &str) -> String {
        let of_blocks = self.blocks.iter().map(|block| block.prefix);
        of_blocks.chain(self.prefixes.get(router).map(String::as_str)).collect()
    }

    /// What stands before all that is registered on a router.
    fn inherited(&self, router: &str) -> Vec<Guard<'t>> {
        let own = self.guards.get(router).into_iter().flatten();
        own.chain(self.blocks.iter().flat_map(|block| &block.guards)).copied().collect()
    }

    fn has_routers(&self) -> bool {
        !self.routers.is_empty() || !self.package_routers.is_empty()
    }

    /// A call with a verb on what is no router: `http.Post(…)`, `apiClient.Get(…)`.
    fn is_client(&self, router: &str) -> bool {
        !self.routers.contains_key(router)
            && !self.package_routers.contains(router)
            && (self.clients.contains(router) || js_regex!(r"^\w*[Cc]lient$").test(router))
    }

    fn literal(&mut self, argument: Option<&'t str>, at: At<'t, 'f>) -> Option<&'t str> {
        self.paths.literal(argument, at)
    }

    /// The handler among what stands behind the path, and the steps before it. Most routers take it last, Echo first.
    fn split(&mut self, behind: &[&'t str], handler_first: bool, at: At<'t, 'f>) -> Handled<'t> {
        self.last_handler_first = handler_first;
        let split = if handler_first { behind.split_first() } else { behind.split_last() };
        let Some((handler, steps)) = split else { return Handled::default() };
        // A string there is what a request sends, and no step.
        let mut guards: Vec<_> = steps.iter().filter(|step| !is_string(step)).map(|step| Guard::of(step, at)).collect();
        let values = &mut self.values;
        let own = unwrapped(handler, at, &mut |name| values.is_value(name, at.row));
        self.last_inline = own.handler.is_none() && is_function(trim(handler));
        guards.extend(own.guards);
        Handled { handler: own.handler, guards }
    }

    /// Adds a route for each of the methods, or one for all methods where none is named.
    fn register(&mut self, router: &'t str, path: String, methods: &[Cow<'t, str>], before: &[Guard<'t>], handled: Handled<'t>, at: At<'t, 'f>) {
        let inherited = self.inherited(router);
        let own = [before, &handled.guards].concat();
        let steps = || inherited.iter().chain(&own).map(|guard| guard.text);
        let holes: Vec<_> = self.paths.holes.iter().filter(|hole| self.registrar.is_some() && path.split('/').any(|part| part == *hole)).collect();
        let of_handler = handled.handler.and_then(|handler| js_regex!(r"^(\w+)\.\w+$").first_group(handler));
        let route = Route {
            handler: handled.handler.map(Cow::Borrowed),
            middleware: steps().map(Cow::Borrowed).collect(),
            middleware_calls: called(steps()),
            line: at.row as u32 + 1,
            owner: self.function.filter(|_| self.routers.get(router) == Some(&true)).map(|function| ["fn:", function].concat().into()),
            registrar: self.registrar.filter(|_| !holes.is_empty()).map(Cow::Borrowed),
            holes: holes.into_iter().map(|hole| Hole { hole: hole.clone().into(), ..Hole::default() }).collect(),
            handler_types: of_handler.and_then(|name| self.built.get(name)).into_iter().flatten().map(|of| Cow::Borrowed(*of)).collect(),
            auth: auth(&inherited, &own),
            path: path.into(),
            ..Route::default()
        };
        let methods = if methods.is_empty() { vec![None] } else { methods.iter().cloned().map(Some).collect() };
        for method in methods {
            if self.last_inline {
                self.inline.push(self.routes.len());
            }
            self.routes.push(Route { method, ..route.clone() });
            self.registered.push(Registered {
                inherited: inherited.clone(),
                own: own.clone(),
                in_block: !self.blocks.is_empty(),
                handler_first: self.last_inline && self.last_handler_first,
            });
        }
    }

    /// Reads one line.
    pub fn read(&mut self, row: usize) {
        let at = self.at(row);
        let line = at.line();
        self.last_inline = false;
        self.last_handler_first = false;
        self.paths.holes.clear();
        if js_regex!(r"^(?:\}|var\b)").test(line) {
            self.registrar = None;
        }
        if std::mem::take(&mut self.on_one_line) {
            self.blocks.pop();
            while self.blocks.last().is_some_and(|block| self.depth < block.depth) {
                self.blocks.pop();
            }
        }
        self.function_begins(at);
        self.literal_begins(at);
        // All that is read below names one of these words. Without one the line can only hand a router on.
        // port: src/extractors/plugins/go/routes.ts#ROUTE_WORD_RE@e20851d4e005
        let word = js_regex!(
            r"\.\s*(?:Handle|GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|Get|Post|Put|Patch|Delete|Options|Head|Method|With|Add|Use|Route|Group|Combo|Match|Any|Path|Mount)|NewRouter|NewMux|NewServeMux|Default|gin\.New|echo\.New|fiber\.New"
        );
        if !word.test(line) && !(self.has_routers() && line.contains('(')) {
            self.pass(at);
            return;
        }
        self.router_is_made(line);
        let is_group = self.router_is_derived(at);
        let opened = if is_group { None } else { self.block_begins(at) };
        self.router_is_mounted(at);
        if self.guards_are_added(at, opened.as_ref()) {
            self.depth += brace_delta(line);
            return;
        }
        if let Some(opened) = opened.filter(|opened| !opened.closed) {
            // The lines of the block stand one brace deeper.
            self.depth += brace_delta(line);
            self.blocks.push(Block {
                depth: self.depth,
                prefix: opened.prefix,
                guards: Vec::new(),
                outer: self.inherited(opened.router).len(),
                routes: self.routes.len(),
                told: self.told.len(),
            });
            return;
        }
        if !self.combo(at) && !self.chain_of_a_route(at) && !self.verbs_first(at) {
            self.call_of_a_router(at);
        }
        self.pass(at);
    }

    /// A function of the file begins: it has its own routers, and may be given some.
    fn function_begins(&mut self, at: At<'t, 'f>) {
        let line = at.line();
        let Some(found) = js_regex!(r"^func\s+(?:\((?:\w+\s+)?\*?(\w+)(?:\[[^\]]*\])?\)\s*)?(\w+)\s*[[(]").exec(line, 0) else { return };
        let Some(name) = found.get(2) else { return };
        // The name of a method is that of its type and its own one.
        self.function = Some(found.get(1).map_or(name, |of| at.hold([of, ".", name].concat())));
        self.registrar = self.function;
        self.routers.clear();
        self.built.clear();
        // The router that it makes is mounted where it is called.
        self.returns_router = js_regex!(r"\)\s*\*?(?:\w+\.)?(?:Router|Mux|ServeMux|Engine|Echo|App|Handler)\s*\{\s*$").test(line);
        let params = &line[found.end() - 1..];
        let params = params.find(')').map_or(params, |close| &params[..=close]);
        // port: src/extractors/plugins/go/routes.ts#ROUTER_PARAM_RE@a09bb49c7e28
        let router = js_regex!(
            r"(\w+)\s+\*?(?:gin\.(?:RouterGroup|Engine|IRoutes|IRouter)|echo\.(?:Echo|Group)|chi\.(?:Router|Mux)|mux\.Router|fiber\.(?:App|Router)|http\.ServeMux|[a-z]\w*\.Router)\b",
            "g"
        );
        for found in router.match_all(params) {
            let Some(name) = found.get(1) else { continue };
            self.routers.insert(name, true);
            self.echo.routers.insert(name, self.echo.is_type(&found.as_str()[name.len()..]));
            self.prefixes.remove(name);
            self.guards.remove(name);
        }
    }
    /// A variable of the function gets a composite literal, whose functions say what it works on.
    fn literal_begins(&mut self, at: At<'t, 'f>) {
        // port: src/extractors/plugins/go/routes.ts#COMPOSITE_LOCAL_RE@9d81ce9887e7
        let Some(found) = js_regex!(r"^\s*(\w+)\s*:?=\s*&?[A-Za-z_][\w.]*\s*\{").exec(at.line(), 0) else { return };
        let Some(name) = found.get(1) else { return };
        let types = returned_types(self.text, at.row, found.end() - 1);
        if types.is_empty() {
            self.built.remove(name);
        } else {
            self.built.insert(name, types);
        }
    }

    fn router_is_made(&mut self, line: &'t str) {
        // port: src/extractors/plugins/go/routes.ts#ENGINE_RE@4827dabbfb9c
        let known = js_regex!(r"(\w+)\s*:?=\s*(?:gin\.(?:Default|New)|echo\.New|chi\.NewRouter|mux\.NewRouter|fiber\.New|http\.NewServeMux)\s*\(");
        let known = known.exec(line, 0);
        let is_known = known.is_some();
        // port: src/extractors/plugins/go/routes.ts#PROJECT_ROUTER_RE@39cee98cb8df
        let own = || js_regex!(r"(\w+)\s*:?=\s*(?:\w+\.)?New(?:Router|Mux)\s*\(\s*\)").exec(line, 0);
        let Some(found) = known.or_else(own) else { return };
        let Some(name) = found.get(1) else { return };
        self.routers.insert(name, self.returns_router);
        let maker = found.as_str().split_once('=').map_or("", |(_, maker)| maker);
        self.echo.routers.insert(name, is_known && self.echo.is_type(maker));
    }

    /// A router under a path of another one gets a variable. True where it is a group.
    fn router_is_derived(&mut self, at: At<'t, 'f>) -> bool {
        let line = at.line();
        // port: src/extractors/plugins/go/routes.ts#SUBROUTER_RE@61cf26df6dc8
        let below = js_regex!(r"(\w+)\s*:?=\s*(\w+)\.\s*PathPrefix\s*\(\s*([^()]*?)\s*\)\s*\.\s*Subrouter\s*\(").exec(line, 0);
        if let Some((name, of, path)) = below.and_then(|found| Some((found.get(1)?, found.get(2)?, found.get(3)?))) {
            if let Some(prefix) = self.literal(Some(path), at) {
                self.derive(name, of, prefix, &[]);
                return false;
            }
        }
        // port: src/extractors/plugins/go/routes.ts#GROUP_RE@6d30363d8770
        let Some(found) = js_regex!(r"(\w+)\s*:?=\s*(\w+)\.\s*Group\s*\(").exec(line, 0) else { return false };
        let (Some(name), Some(of)) = (found.get(1), found.get(2)) else { return false };
        let arguments = open_arguments_at(line, found.end() - 1);
        let of_a_package = self.paths.of_a_package(arguments.first()).map(|prefix| at.hold(prefix));
        let Some(prefix) = of_a_package.or_else(|| self.literal(arguments.first(), at)) else { return true };
        let guards: Vec<_> = arguments.list[1..].iter().map(|guard| Guard::of(guard, at)).collect();
        self.echo.routers.insert(name, self.echo.has(of));
        self.derive(name, of, prefix, &guards);
        // Other files of the package hand on what one of its variables gets here.
        if !line[..found.end()].contains(":=") && js_regex!(r"^\s*[A-Za-z_]\w*\s*=").test(line) {
            self.told.push(Told { line: at.row as u32 + 1, prefix: join(&self.prefix_of(name), ""), guards: self.inherited(name), of: Of::Variable(name) });
        }
        true
    }

    fn derive(&mut self, name: &'t str, of: &str, prefix: &str, guards: &[Guard<'t>]) {
        if let Some(is_given) = self.routers.get(of).copied() {
            self.routers.insert(name, is_given);
        }
        let prefix = [self.prefixes.get(of).map_or("", String::as_str), prefix].concat();
        self.prefixes.insert(name, prefix);
        let guards = [self.guards.get(of).map_or(&[][..], Vec::as_slice), guards].concat();
        self.guards.insert(name, guards);
    }

    /// A function on the spot that registers under a path or behind guards. One that ends on the line is open from here on.
    fn block_begins(&mut self, at: At<'t, 'f>) -> Option<Opened<'t>> {
        let line = at.line();
        // port: src/extractors/plugins/go/routes.ts#CHI_BLOCK_RE@94348911308a
        let found = js_regex!(r"(\w+)\.\s*(Route|Group)\s*\(").exec(line, 0)?;
        let arguments = open_arguments_at(line, found.end() - 1);
        let (list, closed) = (&arguments.list, arguments.closed);
        let path = self.literal(arguments.first(), at);
        let has_path = found.get(2) == Some("Route") || (path.is_some() && list.get(1).is_some_and(|body| is_function(body)));
        let prefix = if has_path { path? } else { "" };
        let body = list.get(usize::from(has_path)).filter(|body| is_function(body))?;
        // `func()` on one line is no block, unless it stands behind a path: it takes no router.
        if closed && !has_path && !js_regex!(r"^func\s*\(\s*\w").test(*body) {
            return None;
        }
        let opened = Opened { router: found.get(1)?, at: found.start(), prefix, closed, behind: list[usize::from(has_path) + 1..].to_vec() };
        // What is registered before it on the line stands outside of it and is read instead.
        // port: src/extractors/plugins/go/routes.ts#REGISTRATION_CALL_RE@fcc7d0cfbf9e
        let registers = js_regex!(
            r"\.\s*(?:Handle\w*|GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|Get|Post|Put|Patch|Delete|Options|Head|Method|With|Add|Route|Group|Combo|Match|Any|Path|Mount)\s*\("
        );
        if closed && !registers.test(&line[..opened.at]) {
            let guards = group_guards(&opened.behind, at);
            self.blocks.push(Block { depth: ON_ONE_LINE, prefix, guards, outer: 0, routes: self.routes.len(), told: 0 });
            self.on_one_line = true;
        }
        Some(opened)
    }

    /// The router that a function gives back is served under a path: `r.Mount("/clubs", clubs.Routes())`.
    fn router_is_mounted(&mut self, at: At<'t, 'f>) {
        // port: src/extractors/plugins/go/routes.ts#MOUNT_CALL_RE@2d1e0c1afc6c
        let mount = js_regex!(r#"(\w+)\.\s*Mount\s*\(\s*["'`]([^"'`]*)["'`]\s*,\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\(\s*\)\s*\)"#);
        let Some(found) = mount.exec(at.line(), 0) else { return };
        let (Some(router), Some(path), Some(callee)) = (found.get(1), found.get(2), found.get(3)) else { return };
        if let Some(relative) = self.routers.get(router).copied() {
            let prefix = join(&self.prefix_of(router), path);
            self.hand_on(at, callee, relative, prefix, self.inherited(router), None);
        }
    }

    fn hand_on(&mut self, at: At<'t, 'f>, callee: &'t str, relative: bool, prefix: String, guards: Vec<Guard<'t>>, via: Option<&'t str>) {
        let of = Of::Call { owner: self.function, callee, relative, via };
        self.told.push(Told { line: at.row as u32 + 1, prefix, guards, of });
    }

    /// `r.Use(a, b)`: steps before all that is registered from here on. True where nothing else is read of the line.
    fn guards_are_added(&mut self, at: At<'t, 'f>, opened: Option<&Opened<'t>>) -> bool {
        let line = at.line();
        // port: src/extractors/plugins/go/routes.ts#USE_RE@ebbce70be145
        let Some(found) = js_regex!(r"(\w+)\.\s*Use\s*\(").exec(line, 0) else { return false };
        let Some(router) = found.get(1) else { return false };
        let guards = open_arguments_at(line, found.end() - 1).list.into_iter().map(|guard| Guard::of(guard, at));
        // Before a block on this line it belongs to what is around that one.
        let is_before = self.on_one_line && opened.is_some_and(|opened| found.start() < opened.at);
        let around = self.blocks.len().checked_sub(1 + usize::from(is_before));
        match around {
            Some(block) => self.blocks[block].guards.extend(guards),
            None => self.guards.entry(router).or_default().extend(guards),
        }
        // Behind it a block on this line can hold a registration.
        !self.on_one_line
    }

    /// A forge's path with a chain of methods: `m.Combo("/clubs").Get(clubs.List).Post(login, clubs.Add)`.
    fn combo(&mut self, at: At<'t, 'f>) -> bool {
        // port: src/extractors/plugins/go/routes.ts#COMBO_RE@a08605d19393
        let Some(found) = js_regex!(r"(\w+)\.\s*Combo\s*\(").exec(at.line(), 0) else { return false };
        let Some(router) = found.get(1) else { return false };
        let text = chained(at, 12);
        let arguments = open_arguments_at(text, found.end() - 1);
        let Some(path) = self.literal(arguments.first(), at) else { return false };
        let steps = arguments.list[1..].iter().filter(|step| !is_string(step));
        let guards: Vec<_> = steps.map(|step| Guard::of(step, at)).collect();
        let mut from = arguments.end;
        // port: src/extractors/plugins/go/routes.ts#CHAIN_VERB_RE@77505c3a1ab5
        while let Some(verb) = js_regex!(r"\.\s*(Get|Post|Put|Patch|Delete|Options|Head|Any)\s*\(", "g").exec(text, from) {
            from = verb.end();
            let handled = self.split(&open_arguments_at(text, verb.end() - 1).list, false, at);
            let method = verb.get(1).filter(|verb| *verb != "Any").map(capitals);
            self.register(router, join(&self.prefix_of(router), path), method.as_slice(), &guards, handled, at);
        }
        true
    }

    /// Gorilla's chain of path, methods and handler: `r.Methods("GET").Path("/clubs").HandlerFunc(clubs.List)`.
    fn chain_of_a_route(&mut self, at: At<'t, 'f>) -> bool {
        // port: src/extractors/plugins/go/routes.ts#GORILLA_CHAIN_RE@4ad62871eb8c
        let Some(router) = js_regex!(r"(\w+)\.\s*(?:Methods|Path)\s*\(").first_group(at.line()) else { return false };
        if !self.routers.contains_key(router) {
            return false;
        }
        let text = chained(at, 8);
        let path = js_regex!(r"\.\s*Path\s*\(").exec(text, 0).and_then(|call| open_arguments_at(text, call.end() - 1).first());
        let Some(path) = self.literal(path, at).filter(|path| path.starts_with('/')) else { return false };
        let Some(call) = js_regex!(r"\.\s*Handler(?:Func)?\s*\(").exec(text, 0) else { return false };
        let verbs = named(verbs_named(constraint(text)));
        let handled = self.split(&open_arguments_at(text, call.end() - 1).list, false, at);
        self.register(router, join(&self.prefix_of(router), path), &verbs, &[], handled, at);
        true
    }

    /// A forge's call with the methods before the path: `m.Methods("GET, POST", "/clubs", clubs.List)`.
    fn verbs_first(&mut self, at: At<'t, 'f>) -> bool {
        let line = at.line();
        // port: src/extractors/plugins/go/routes.ts#VERBS_FIRST_RE@29045d0a5112
        let Some(found) = js_regex!(r#"(\w+)\.\s*Methods\s*\(\s*["'`]"#).exec(line, 0) else { return false };
        let Some(router) = found.get(1) else { return false };
        // The TypeScript begins one sign before the quotes, which is the bracket or white space behind it.
        let quote = found.end() - 1;
        let is_bracket = line[..quote].ends_with('(');
        let arguments = open_arguments_at(line, quote - usize::from(is_bracket));
        let mut first = arguments.first();
        if let Some((bracket, text)) = arguments.bracket.filter(|_| !is_bracket).zip(first) {
            // A bracket that it finds later is left out of the argument that it stands in.
            first = Some(trim(at.hold([&line[quote..bracket], &line[bracket + 1..quote + text.len()]].concat())));
        }
        let verbs = self.literal(first, at).unwrap_or_default();
        let verbs = verbs.split(',').map(|verb| trim(verb).to_uppercase()).filter(|verb| is_http_verb(verb)).collect::<Vec<_>>();
        let path = self.literal(arguments.list.get(1).copied(), at);
        let Some(path) = path.filter(|_| !verbs.is_empty() && arguments.list.len() >= 3) else { return false };
        let handled = self.split(&arguments.list[2..], false, at);
        self.register(router, join(&self.prefix_of(router), path), &named(verbs), &[], handled, at);
        true
    }

    /// A route with its method, its path and its handler in one call, or a router that is handed on.
    fn call_of_a_router(&mut self, at: At<'t, 'f>) {
        let line = at.line();
        // port: src/extractors/plugins/go/routes.ts#CHI_WITH_RE@78fa216a6bf6
        let with = js_regex!(r"(\w+)\.\s*With\s*\(").exec(line, 0);
        let chain = with.map_or_else(Chain::default, |with| Chain {
            guards: open_arguments_at(line, with.end() - 1).list.into_iter().map(|guard| Guard::of(guard, at)).collect(),
            router: with.get(1),
        });
        // port: src/extractors/plugins/go/routes.ts#CAPS_VERB_RE@b8a040d675f5
        let capital = js_regex!(r"(\w+|\))\.\s*(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s*\(").exec(line, 0);
        let is_capital = capital.is_some();
        // port: src/extractors/plugins/go/routes.ts#TITLE_VERB_RE@7ee71ec70fa3
        let title = || js_regex!(r"(\w+|\))\.\s*(Get|Post|Put|Patch|Delete|Options|Head)\s*\(").exec(line, 0);
        if let Some(found) = capital.or_else(title) {
            let (router, verb) = (chain.router(found.get(1).unwrap_or_default()), found.get(2).unwrap_or_default());
            if !self.is_client(router) {
                self.verb(router, verb, is_capital, found.end() - 1, &chain, at);
            }
            return;
        }
        // port: src/extractors/plugins/go/routes.ts#MATCH_RE@36063d143cde
        if let Some(found) = js_regex!(r"(\w+|\))\.\s*(Match|Any)\s*\(").exec(line, 0) {
            self.several_verbs(chain.router(found.get(1).unwrap_or_default()), found.get(2) == Some("Any"), found.end() - 1, &chain, at);
            return;
        }
        // port: src/extractors/plugins/go/routes.ts#CHI_METHOD_RE@dce5a2427496
        if let Some(found) = js_regex!(r"(\w+|\))\.\s*Method\s*\(").exec(line, 0) {
            self.method_first(chain.router(found.get(1).unwrap_or_default()), found.end() - 1, &chain, at);
            return;
        }
        // port: src/extractors/plugins/go/routes.ts#HANDLE_RE@ec9fcf0b0bbb
        if let Some(found) = js_regex!(r"(\w+|\))\.\s*Handle(?:Func)?\s*\(").exec(line, 0) {
            self.handle(chain.router(found.get(1).unwrap_or_default()), found.end() - 1, &chain, at);
            return;
        }
        // port: src/extractors/plugins/go/routes.ts#ECHO_ADD_RE@1f057a0086ce
        if let Some(found) = js_regex!(r"(\w+|\))\.\s*Add\s*\(").exec(line, 0) {
            let router = chain.router(found.get(1).unwrap_or_default());
            if self.echo.has(router) {
                self.add_of_echo(router, found.end() - 1, &chain, at);
            }
        }
        if self.has_routers() {
            self.routers_are_handed_on(at);
        }
    }

    /// `r.GET("/clubs", …)`, `r.Get("/clubs", …)`.
    fn verb(&mut self, router: &'t str, verb: &'t str, is_capital: bool, open: usize, chain: &Chain<'t>, at: At<'t, 'f>) {
        let arguments = call_arguments(at, open);
        let Some(path) = self.literal(arguments.first().copied(), at) else { return };
        let is_word = js_regex!(r"^[A-Za-z][\w-]*$").test(path);
        // `s.Get("key")` is no route. In a block a path can be empty, a word or what ends the path of the block.
        let in_block = || path.is_empty() || is_word || js_regex!(r"^\.\w+$").test(path);
        if arguments.len() < 2 || !(is_capital || path.starts_with('/') || (!self.blocks.is_empty() && in_block())) {
            return;
        }
        let handled = self.split(&arguments[1..], is_capital && self.echo.has(router), at);
        let prefix = self.prefix_of(router);
        let is_glued = self.echo.is_named && is_capital && is_word && !prefix.is_empty();
        let path = if is_glued { join(&[&prefix, path].concat(), "") } else { join(&prefix, path) };
        let method = if is_capital { Cow::Borrowed(verb) } else { capitals(verb) };
        self.register(router, path, &[method], &chain.guards, handled, at);
    }

    /// Gin's `r.Match(methods, "/clubs", …)` and `r.Any("/clubs", …)`.
    fn several_verbs(&mut self, router: &'t str, is_any: bool, open: usize, chain: &Chain<'t>, at: At<'t, 'f>) {
        let arguments = call_arguments(at, open);
        let behind = if is_any { 1 } else { 2 };
        let Some(path) = self.literal(arguments.get(behind - 1).copied(), at) else { return };
        if !path.starts_with('/') || arguments.len() <= behind {
            return;
        }
        let handled = self.split(&arguments[behind..], self.echo.has(router), at);
        let verbs = if is_any { Vec::new() } else { named(verbs_named(arguments[0])) };
        self.register(router, join(&self.prefix_of(router), path), &verbs, &chain.guards, handled, at);
    }

    /// Chi's `r.Method("GET", "/clubs", …)`.
    fn method_first(&mut self, router: &'t str, open: usize, chain: &Chain<'t>, at: At<'t, 'f>) {
        let arguments = call_arguments(at, open);
        let method = self.literal(arguments.first().copied(), at).map(str::to_uppercase);
        let path = self.literal(arguments.get(1).copied(), at);
        self.with_method(router, method, path, &arguments, false, chain, at);
    }

    /// Echo's `e.Add("GET", "/clubs", …)`.
    fn add_of_echo(&mut self, router: &'t str, open: usize, chain: &Chain<'t>, at: At<'t, 'f>) {
        let arguments = call_arguments(at, open);
        let first = arguments.first().copied().unwrap_or_default();
        let written = js_regex!(r#"^["'`]([A-Za-z]+)["'`]$"#).first_group(first);
        let method = written.or_else(|| js_regex!(r"^\w+\.(?:Method)?([A-Za-z]+)$").first_group(first)).map(str::to_uppercase);
        let path = self.literal(arguments.get(1).copied(), at);
        self.with_method(router, method, path, &arguments, true, chain, at);
    }

    /// A route whose call says the method, then the path.
    #[expect(clippy::too_many_arguments, reason = "what two forms of the same call have read")]
    fn with_method(
        &mut self,
        router: &'t str,
        method: Option<String>,
        path: Option<&'t str>,
        arguments: &[&'t str],
        handler_first: bool,
        chain: &Chain<'t>,
        at: At<'t, 'f>,
    ) {
        let (Some(method), Some(path)) = (method.filter(|method| is_http_verb(method)), path.filter(|path| path.starts_with('/'))) else { return };
        if arguments.len() < 3 {
            return;
        }
        let handled = self.split(&arguments[2..], handler_first, at);
        self.register(router, join(&self.prefix_of(router), path), &[method.into()], &chain.guards, handled, at);
    }

    /// `mux.Handle(…)`, `mux.HandleFunc(…)`: of the standard library, of gorilla and of gin.
    fn handle(&mut self, router: &'t str, open: usize, chain: &Chain<'t>, at: At<'t, 'f>) {
        let arguments = call_arguments(at, open);
        if arguments.len() < 2 {
            return;
        }
        let pattern = self.literal(Some(arguments[0]), at);
        if arguments.len() >= 3 {
            let written = js_regex!(r#"^["'`]([A-Z]+)["'`]$"#).first_group(arguments[0]).map(str::to_owned);
            let method = written.or_else(|| js_regex!(r"^\w+\.Method([A-Z][a-z]+)$").first_group(arguments[0]).map(str::to_uppercase));
            if let Some(method) = method.filter(|method| is_http_verb(method)) {
                if let Some(path) = self.literal(Some(arguments[1]), at).filter(|path| path.starts_with('/')) {
                    let handled = self.split(&arguments[2..], false, at);
                    self.register(router, join(&self.prefix_of(router), path), &[method.into()], &chain.guards, handled, at);
                    return;
                }
            }
        }
        let Some(pattern) = pattern else { return };
        // `[METHOD ][HOST]/[PATH]`. A host says who is served and is no part of what a client calls.
        let parts = js_regex!(r"^(?:([A-Z]+)\s+)?(?:[A-Za-z0-9.-]+(?::\d+)?)?(\/\S*)$").exec(pattern, 0);
        let whole = parts.and_then(|parts| Some((parts.get(1), parts.get(2)?)));
        match whole {
            Some((Some(method), path)) if is_http_verb(method) => {
                let handled = self.split(&arguments[1..], false, at);
                self.register(router, path.to_owned(), &[method.into()], &chain.guards, handled, at);
            }
            Some((None, path)) if !pattern.starts_with('/') => {
                let handled = self.split(&arguments[1..], false, at);
                self.register(router, path.to_owned(), &[], &chain.guards, handled, at);
            }
            _ if pattern.starts_with('/') => {
                let path = join(&self.prefix_of(router), pattern);
                let handled = self.split(&arguments[1..], false, at);
                let methods = named(method_words(constraint(at.line())));
                self.register(router, path, &methods, &chain.guards, handled, at);
            }
            _ => {}
        }
    }

    /// A call that is given a router: `clubs.Register(v1.Group("/clubs"))`.
    fn routers_are_handed_on(&mut self, at: At<'t, 'f>) {
        let line = at.line();
        for found in js_regex!(r"(?<![\w.])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\(", "g").match_all(line) {
            let Some(callee) = found.get(1) else { continue };
            if callee == "func" || is_router_method(callee) || is_no_registrar(callee) {
                continue;
            }
            for argument in open_arguments_at(line, found.end() - 1).list {
                let bare = js_regex!(r"^&?(\w+)$").first_group(argument);
                let group = js_regex!(r#"^(\w+)\.\s*Group\s*\(\s*["'`]([^"'`]*)["'`]\s*(?:,([\s\S]*))?\)$"#);
                let group = if bare.is_some() { None } else { group.exec(argument, 0) };
                let Some(router) = bare.or_else(|| group.as_ref()?.get(1)) else { continue };
                let path = group.as_ref().and_then(|group| group.get(2)).unwrap_or_default();
                let Some(relative) = self.routers.get(router).copied() else {
                    if self.package_routers.contains(router) {
                        self.hand_on(at, callee, false, path.to_owned(), Vec::new(), Some(router));
                        break;
                    }
                    continue;
                };
                let mut guards = self.inherited(router);
                if let Some(steps) = group.as_ref().and_then(|group| group.span(3)) {
                    // Up to the bracket that ends the group.
                    guards.extend(arguments_in(&argument[steps.start..]).list.into_iter().map(|guard| Guard::of(guard, at)));
                }
                let prefix = join(&self.prefix_of(router), path);
                self.hand_on(at, callee, relative, prefix, guards, None);
                break;
            }
        }
    }

    /// Goes past a line: the blocks end whose last brace stands on it.
    fn pass(&mut self, at: At<'t, 'f>) {
        let line = at.line();
        let before = self.depth;
        self.depth += brace_delta(line);
        while let Some(block) = self.blocks.last() {
            let close = if line.contains('}') { closing_brace(line, before - block.depth) } else { None };
            if close.is_none() && self.depth >= block.depth {
                return;
            }
            let Some(block) = self.blocks.pop() else { return };
            let Some(behind) = close.and_then(|close| behind_a_comma(&line[close + 1..])) else { continue };
            let added = group_guards(&arguments_behind(at, behind, 12), at);
            if !added.is_empty() {
                self.guard(&block, &added);
            }
        }
    }

    /// Guards that a block names behind its end stand before all that was registered and handed on in it, and behind what
    /// stands around it.
    fn guard(&mut self, block: &Block<'t>, added: &[Guard<'t>]) {
        let with_added = |guards: &mut Vec<Guard<'t>>| {
            let outer = block.outer.min(guards.len());
            guards.splice(outer..outer, added.iter().copied());
        };
        for (route, registered) in self.routes[block.routes..].iter_mut().zip(&mut self.registered[block.routes..]) {
            if registered.in_block {
                with_added(&mut registered.inherited);
                guards_change(route, registered);
            }
        }
        for told in &mut self.told[block.told..] {
            if matches!(told.of, Of::Call { .. }) {
                with_added(&mut told.guards);
            }
        }
    }

    /// The routes with a function on the spot. It has no name: the route has its calls. Where more stands behind it, it is a
    /// step and the handler is the last of those, except with Echo, where all of those are steps.
    pub fn name_handlers(&mut self) {
        let mut braces = Braces::default();
        for at_route in std::mem::take(&mut self.inline) {
            let row = self.routes[at_route].line as usize - 1;
            let span = braces.function_from(row, self.text);
            let behind = span.as_ref().and_then(|span| {
                let (row, close) = span.end;
                let at = self.at(row);
                Some((at, js_regex!(r"^\s*,(.*)$").first_group(&at.line()[close + 1..])?))
            });
            let mut handler = None;
            if let Some((at, behind)) = behind {
                let registered = &mut self.registered[at_route];
                if registered.handler_first {
                    let steps = arguments_behind(at, behind, 8).into_iter().filter(|step| !is_string(step));
                    let own = registered.own.len();
                    registered.own.extend(steps.map(|step| Guard::of(step, at)));
                    if registered.own.len() > own {
                        guards_change(&mut self.routes[at_route], registered);
                    }
                } else if let Some(last) = arguments_in(behind).list.last() {
                    let values = &mut self.values;
                    handler = unwrapped(last, at, &mut |name| values.is_value(name, row)).handler;
                }
            }
            let calls = span.filter(|_| handler.is_none()).map(|span| closure_calls(self.text, span.begin, span.begin.0 + 1..span.end.0 + 1));
            let route = &mut self.routes[at_route];
            route.handler = handler.map(Cow::Borrowed);
            if let Some(calls) = calls {
                route.calls = calls;
            }
        }
    }
}

/// A route has more steps before it than were known where it was registered.
///
// port: src/extractors/plugins/go/routes.ts#middlewareNames@135e9fce4496
fn guards_change<'t>(route: &mut Route<'t>, registered: &Registered<'t>) {
    let steps = || registered.inherited.iter().chain(&registered.own).map(|guard| guard.text);
    route.middleware = steps().map(Cow::Borrowed).collect();
    let calls = called(steps());
    if !calls.is_empty() {
        if route.middleware_calls.is_empty() {
            route.middleware_calls_place = if route.auth.is_some() { Place::BehindAuth } else { Place::BeforeAuth };
        }
        route.middleware_calls = calls;
    }
    if let Some(auth) = auth(&registered.inherited, &registered.own) {
        route.auth = Some(auth);
    }
}

fn named<'t>(methods: Vec<String>) -> Vec<Cow<'t, str>> {
    methods.into_iter().map(Cow::Owned).collect()
}

/// What stands behind a comma that a text begins with.
fn behind_a_comma(text: &str) -> Option<&str> {
    model::trim_start(text).strip_prefix(',')
}

/// What gorilla's `.Methods(…)` is given.
///
// port: src/extractors/plugins/go/routes.ts#METHODS_RE@78bb0a88eb1d
fn constraint(text: &str) -> &str {
    js_regex!(r"\.\s*Methods\s*\(([^)]*)\)").first_group(text).unwrap_or_default()
}

/// Whether what is called is a method of a router, which registers itself.
fn is_router_method(callee: &str) -> bool {
    // port: src/extractors/plugins/go/routes.ts#ROUTER_METHODS@f101a8cfb8d0
    const NAMES: [&str; 29] = [
        "Group",
        "Use",
        "Route",
        "Mount",
        "With",
        "Handle",
        "HandleFunc",
        "Method",
        "PathPrefix",
        "Subrouter",
        "Methods",
        "Static",
        "StaticFS",
        "NoRoute",
        "Any",
        "GET",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
        "HEAD",
        "Get",
        "Post",
        "Put",
        "Patch",
        "Delete",
        "Options",
        "Head",
    ];
    NAMES.contains(&callee.rsplit('.').next().unwrap_or(callee))
}

/// Whether what is called serves a router or belongs to the standard library, and registers nothing on it.
fn is_no_registrar(callee: &str) -> bool {
    // port: src/extractors/plugins/go/routes.ts#NOT_A_REGISTRAR@ed43a612481b
    let pattern = js_regex!(
        r"^(?:http|log|fmt|os|signal|context|errors|strings|time|slog|httptest)\.|(?:^|\.)(?:ListenAndServe(?:TLS)?|Serve(?:TLS)?|Run(?:TLS)?|Start(?:TLS)?|Listen|Handler|ServeHTTP|Shutdown)$"
    );
    pattern.test(callee)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    /// The routes of a text, as `METHOD path handler [steps] line`, and what it tells of routers.
    fn read(source: &str) -> (Vec<String>, Vec<String>) {
        with_text(source, |text| {
            let mut facts = Vec::new();
            let routes = super::super::routes(text, &mut facts);
            let routes = routes.iter().map(|route| {
                let calls: String = route.calls.iter().map(|call| format!(" {}()", call.name)).collect();
                let steps = route.middleware.join("; ");
                let (method, handler) = (route.method.as_deref().unwrap_or("*"), route.handler.as_deref().unwrap_or("-"));
                format!("{method} {} {handler} [{steps}] {}{calls}", route.path, route.line)
            });
            let facts = facts.iter().map(|fact| format!("{} {} {} {}", fact.kind, fact.line, fact.owner.as_deref().unwrap_or("-"), fact.data));
            (routes.collect(), facts.collect())
        })
    }

    fn routes(source: &str, all: &[&str]) {
        assert_eq!(read(source).0, all, "{source}");
    }

    #[test]
    fn a_comma_is_found_by_hand() {
        for text in [", a", " \u{a0}\t,,b", "\u{feff}\n, é", "a, b", "", " ", ","] {
            let comma = js_regex!(r"^\s*,");
            assert_eq!(behind_a_comma(text), comma.test(text).then(|| comma.replace(text, "")).as_deref(), "{text:?}");
        }
    }

    #[test]
    fn a_router_has_a_method_for_each_verb() {
        routes(
            "r := gin.Default()\nr.GET(\"/clubs\", login, clubs.List)\nr.Post(\"/clubs\", clubs.Add)\ncache.Get(\"key\", 1)",
            &["GET /clubs clubs.List [login] 2", "POST /clubs clubs.Add [] 3"],
        );
        routes("r.Match([]string{\"GET\", http.MethodPut}, \"/a\", a)\nr.Any(\"/b\", b)", &["GET /a a [] 1", "PUT /a a [] 1", "* /b b [] 2"]);
        routes("r.Method(\"get\", \"/a\", a)\nr.Method(\"kick\", \"/a\", a)", &["GET /a a [] 1"]);
        routes("r.With(login).Get(\"/a\", a)", &["GET /a a [login] 1"]);
        routes("r.GET(\n\t\"/a\",\n\ta,\n)", &["GET /a a [] 1"]);
    }

    #[test]
    fn a_client_registers_nothing() {
        routes("import \"net/http\"\nhttp.Post(\"/a\", b)\nclubClient.Get(\"/a\", b)", &[]);
        routes("func a(apiClient chi.Router) {\n\tapiClient.Get(\"/a\", b)", &["GET /a b [] 2"]);
    }

    #[test]
    fn a_pattern_can_hold_a_method_and_a_host() {
        routes(
            "m := http.NewServeMux()\nm.HandleFunc(\"GET /a/{id}\", a)\nm.Handle(\"club.example/b\", b)\nm.HandleFunc(\"/c\", c).Methods(\"POST\", \"put\")\nm.Handle(\"DELETE\", \"/d\", d)\nm.Handle(\"e\", e)",
            &["GET /a/{id} a [] 2", "* /b b [] 3", "POST /c c [] 4", "PUT /c c [] 4", "DELETE /d d [] 5"],
        );
    }

    #[test]
    fn a_group_has_its_path_and_its_guards() {
        routes(
            "v := r.Group(\"/v1\", login)\nw := v.Group(\"/clubs\")\nw.Use(count)\nw.GET(\"/a\", a)\ns := r.PathPrefix(\"/s\").Subrouter()\ns.HandleFunc(\"/b\", b)",
            &["GET /v1/clubs/a a [login; count] 4", "* /s/b b [] 6"],
        );
    }

    #[test]
    fn a_block_has_its_path_and_its_guards() {
        let text = "r.Route(\"/clubs\", func(r chi.Router) {\n\tr.Use(login)\n\tr.Get(\"/\", list)\n\tr.Group(func(r chi.Router) {\n\t\tr.Get(\"/a\", a)\n\t})\n})\nr.Get(\"/b\", b)";
        routes(text, &["GET /clubs list [login] 3", "GET /clubs/a a [login] 5", "GET /b b [] 8"]);
        let behind = "r.Group(\"/clubs\", func() {\n\tr.Get(\"\", list)\n\tr.Get(\".rss\", feed)\n}, login,\n\tcount)";
        routes(behind, &["GET /clubs list [login; count] 2", "GET /clubs.rss feed [login; count] 3"]);
        routes("r.Route(\"/a\", func(r chi.Router) { r.Get(\"/b\", b) })\nr.Get(\"/c\", c)", &["GET /a/b b [] 1", "GET /c c [] 2"]);
    }

    #[test]
    fn a_chain_registers_more_than_once() {
        routes("m.Combo(\"/a\", login).Get(a).\n\tPost(check, b)", &["GET /a a [login] 1", "POST /a b [login; check] 1"]);
        routes("r := mux.NewRouter()\nr.Methods(\"GET\").Path(\"/a\").HandlerFunc(a)", &["GET /a a [] 2"]);
        routes("m.Methods(\"GET, POST\", \"/a\", a)\nm.Methods( \"GET\", \"/a\", a)", &["GET /a a [] 1", "POST /a a [] 1"]);
    }

    #[test]
    fn echo_takes_the_handler_first() {
        let import = "import \"github.com/labstack/echo/v4\"\n";
        routes(
            &[import, "e := echo.New()\ne.GET(\"/a\", a, login)\ne.Add(\"POST\", \"/b\", b, count)\nx.Add(1)"].concat(),
            &["GET /a a [login] 3", "POST /b b [count] 4"],
        );
        routes("e.Add(\"POST\", \"/b\", b)", &[]);
    }

    #[test]
    fn a_function_on_the_spot_has_its_calls() {
        routes("r.GET(\"/a\", func(c *gin.Context) {\n\tfind(c)\n})", &["GET /a - [] 1 find()"]);
        routes("r.GET(\"/a\", login, func(c *gin.Context) { find(c) })", &["GET /a - [login] 1 find()"]);
    }

    #[test]
    fn a_router_is_handed_on() {
        let (routes, facts) = read("func Serve(r *gin.Engine) {\n\tclubs.Add(r.Group(\"/v1\", login))\n\tr.GET(\"/a\", a)\n}\nvar api *gin.RouterGroup\nfunc Set() {\n\tr := gin.New()\n\tapi = r.Group(\"/api\")\n\tstart(r)\n}");
        assert_eq!(routes, ["GET /a a [] 3"]);
        assert_eq!(facts[0], r#"router-call 2 Serve {"callee":"clubs.Add","prefix":"/v1","relative":true,"guards":[{"text":"login","policies":["login"]}]}"#);
        assert_eq!(facts[1], r#"router-var 8 - {"name":"api","prefix":"/api","guards":[]}"#);
        assert_eq!(facts[2], r#"router-call 9 Set {"callee":"start","prefix":"/","relative":false,"guards":[]}"#);
    }

    #[test]
    fn a_part_of_a_path_can_be_what_a_call_gives() {
        with_text("func (h *Hall) Serve(r *gin.Engine) {\n\tr.GET(\"/\"+h.Name()+\"/a\", a)\n}", |text| {
            let routes = super::super::routes(text, &mut Vec::new());
            assert_eq!((routes[0].registrar.as_deref(), &*routes[0].path), (Some("Hall.Serve"), "/{Name}/a"));
            assert_eq!(routes[0].holes, [Hole { hole: "{Name}".into(), ..Hole::default() }]);
            assert_eq!(routes[0].owner.as_deref(), Some("fn:Hall.Serve"));
        });
    }
}
