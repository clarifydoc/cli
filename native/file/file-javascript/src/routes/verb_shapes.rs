//! How a call with the name of a verb of HTTP is written: what it is called on, what it is given, and what the file imports.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use super::express;
use super::path_helpers::{enclosing_function, names_in, required_in};
use crate::block_scope::NameSet;
use crate::index::Index;
use crate::shared::node_helpers::{is_function, param_names, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// The calls of the file that are routes, by the places of their nodes, and the line of each.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#registrationsOf@c2dfab2d5671
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#isClaimedRoute@cb6d07ec7c9b
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#routeReaderRan@71dfd159d2f0
// port: src/extractors/plugins/javascript/routes/verb-call.ts#readRegistrations@185988ef2860
pub fn registrations<'t>(index: &Index<'t>) -> LookupMap<usize, u32> {
    let mut kept = LookupMap::default();
    for place in express::kept_calls(index) {
        kept.insert(place, index.line(index.tree.node(place)));
    }
    kept
}

/// Names of what sends requests, of what a browser has, and of what is asked for a value by a name. In small letters.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#NON_ROUTER_RECEIVERS@b182a04fcc71
pub fn is_no_router(small: &str) -> bool {
    #[rustfmt::skip]
    let is_known = matches!(small,
        "$" | "jquery" | "jq" | "$http" | "$ajax" | "ajax"
        | "axios" | "fetch" | "ky" | "got" | "superagent" | "request" | "http" | "https"
        | "xhr" | "client" | "apiclient" | "httpclient" | "fetchclient"
        | "window" | "document" | "navigator" | "localstorage" | "sessionstorage"
        | "options" | "opts" | "config" | "settings" | "params" | "searchparams"
        | "headers" | "cache" | "store" | "map" | "req" | "res" | "response" | "ctx" | "context");
    is_known
}

/// The same, or a name that says that it is a client.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#isNonRouterReceiver@b71de87c1043
pub fn is_no_router_or_client(small: &str) -> bool {
    is_no_router(small) || small.ends_with("client")
}

// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#FUNCTION_NODE_TYPES@4e385de179ba
pub fn is_function_value(node: Node) -> bool {
    node.is_one_of(&[kinds().arrow_function, kinds().function_expression])
}

/// Whether what a verb is called on has the name of a client.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#HTTP_RECEIVER_RE@7239970e8ec9
pub fn is_http_receiver(name: &str) -> bool {
    js_regex!(r"^\$?(http|axios|ky|got|api|request|requests|needle)(client|service)?$", "i").test(name)
}

// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#SERVER_ROUTER_OBJECTS@fdcfbd2d27df
pub fn is_server_router(name: &str) -> bool {
    matches!(name, "app" | "router" | "route" | "server" | "Router")
}

/// `/route(r|s)?$/i`: the name ends as that of a router.
pub fn is_named_router(name: &str) -> bool {
    js_regex!(r"route(r|s)?$", "i").test(name)
}

/// Whether a package is one that serves routes.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#SERVER_FRAMEWORK@12d0bfbb27fd
fn is_server_framework(source: &str) -> bool {
    js_regex!(r"(?:^|[/@-])(?:express|fastify|koa|hono|hapi|restify|polka|h3|elysia|connect|itty-router|nestjs|adonisjs|sails|feathers|nitro|micro)(?:$|[/.-])")
        .test(source)
}

/// What the top of a file says of the names in it.
#[derive(Default)]
pub struct ImportShape<'t> {
    /// What comes from another module of the project.
    of_project: NameSet<'t>,
    functions: NameSet<'t>,
    values: NameSet<'t>,
    has_server: bool,
}

// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#importShape@581631571883
pub fn import_shape<'t>(index: &Index<'t>) -> ImportShape<'t> {
    let (k, f) = (kinds(), fields());
    let mut shape = ImportShape::default();
    let has_require = index.text.contains("require(");
    let is_of_project = |source: &str| source.starts_with('.') || js_regex!(r"^(?:@|~|#)\/").test(source);
    for top in index.tree.root().named_children() {
        let statement = if top.is(k.export_statement) { top.child(f.declaration).unwrap_or(top) } else { top };
        if statement.is(k.function_declaration) {
            statement.text_of(f.name).into_iter().for_each(|name| _ = shape.functions.insert(name));
            continue;
        }
        let is_declaration = statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]);
        for declarator in statement.named_children().filter(|_| is_declaration) {
            let Some(name) = declarator.child(f.name) else { continue };
            let is_function = declarator.is(k.variable_declarator) && declarator.child(f.value).is_some_and(is_function_value);
            if is_function && name.is(k.identifier) {
                shape.functions.insert(name.text());
            } else {
                names_in(index, name).for_each(|name| _ = shape.values.insert(name));
            }
        }
        if statement.is(k.import_statement) {
            let source = statement.text_of(f.source).map(unquoted).unwrap_or_default();
            if is_of_project(source) {
                let clause = statement.named_children().find(|child| child.is(k.import_clause));
                clause.into_iter().flat_map(|clause| names_in(index, clause)).for_each(|name| _ = shape.of_project.insert(name));
            } else {
                shape.has_server |= is_server_framework(source);
            }
        } else if has_require && statement.text().contains("require(") {
            let mut sources = js_regex!(r#"\brequire\(\s*['"]([^'"]*)['"]\s*\)"#, "g").match_all(statement.text());
            shape.has_server |= sources.any(|source| is_server_framework(source.get(1).unwrap_or_default()));
            for (name, source) in statement.named_children().filter(|_| is_declaration).filter_map(required_in) {
                if let Some(name) = name.filter(|_| is_of_project(source)) {
                    names_in(index, name).for_each(|name| _ = shape.of_project.insert(name));
                }
            }
        }
    }
    shape
}

/// The names that a function has as parameters and that are declared in it.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#boundNames@de333271dcb1
fn binds<'t>(index: &Index<'t>, function: Node<'t>, name: &str) -> bool {
    let bound = index.bound_in_functions().of(function, || {
        let mut bound: NameSet = NameSet::default();
        let list = [fields().parameters, fields().parameter].into_iter().find_map(|field| function.child(field));
        let given = param_names(index, function);
        // Each of them is the text of a node in the list.
        for parameter in list.into_iter().flat_map(|list| index.below(list, kinds().identifier)) {
            if given.iter().any(|given| given == parameter.text()) {
                bound.insert(parameter.text());
            }
        }
        for declarator in index.below(function, kinds().variable_declarator) {
            declarator.child(fields().name).into_iter().flat_map(|name| names_in(index, name)).for_each(|name| _ = bound.insert(name));
        }
        bound
    });
    bound.contains(name)
}

/// Whether a verb is called on what reads as a client: `axios.create({ … }).post(…)`, or what the project exports, in a file that
/// loads nothing that serves routes. That one is given what it sends as the last argument, and no function.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#clientShapedReceiver@15eb3f1bd3cc
pub fn is_client_shaped<'t>(index: &Index<'t>, receiver: Option<Node<'t>>, call: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(receiver) = receiver else { return false };
    if receiver.is(k.call_expression) {
        let Some(callee) = receiver.child_of(f.function, k.member_expression) else { return false };
        let makes = matches!(callee.text_of(f.property), Some("create" | "extend" | "instance"));
        return makes && callee.child_of(f.object, k.identifier).is_some_and(|head| is_no_router_or_client(&head.text().to_lowercase()));
    }
    let shape = index.import_shape();
    if !receiver.is(k.identifier) || shape.has_server || !shape.of_project.contains(receiver.text()) {
        return false;
    }
    if enclosing_function(index, call).is_some_and(|function| function.has_parameter(receiver.text())) {
        return false;
    }
    let Some(last) = call.child(f.arguments).and_then(|arguments| arguments.named_children().filter(|given| !given.is(k.comment)).last()) else { return false };
    if is_function_value(last) {
        return false;
    }
    let is_payload = |name: &str| {
        !shape.functions.contains(name)
            && !shape.of_project.contains(name)
            && (call.around().filter(|around| is_function(*around)).any(|function| binds(index, function, name)) || shape.values.contains(name))
    };
    if last.is(k.identifier) {
        return is_payload(last.text());
    }
    if last.is(k.call_expression) {
        let is_handler = |given: Node<'t>| is_function_value(given) || (given.is(k.identifier) && !is_payload(given.text()));
        return last.child_of(f.function, k.identifier).is_none() || !last.child(f.arguments).is_some_and(|given| given.named_children().any(is_handler));
    }
    !last.is(k.member_expression) || last.child_of(f.object, k.identifier).is_none() || last.text_of(f.property) == Some("value")
}

/// Whether what a call is on, or what it is given, shows that a route is registered.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#isServerRouteDef@94b810da51f4
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#OUTBOUND_CLIENT_MODULES@3be5f9c63ad9
pub fn is_server_route<'t>(index: &Index<'t>, call: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(member) = call.child_of(f.function, k.member_expression) else { return false };
    let head = member.text_of(f.object).unwrap_or_default().split(['.', '[']).next().unwrap_or_default();
    if is_server_router(head) || index.server_routers().contains(head) || is_named_router(head) {
        return true;
    }
    if matches!(head, "needle" | "https" | "superagent") {
        return false;
    }
    let holds_function = |call: Node<'t>| call.child(f.arguments).is_some_and(|given| given.named_children().any(is_function_value));
    let is_handler = |given: Node<'t>| is_function_value(given) || (given.is(k.call_expression) && holds_function(given));
    call.child(f.arguments).is_some_and(|given| given.named_children().any(is_handler))
}

/// Whether a verb is called on the server that a plugin is given: `async function clubs(instance, opts) { instance.get("/clubs", list) }`.
/// The first parameter has the type of a Fastify server, or the options stand behind it and a handler is given last.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#isPluginInstanceCall@0e2cb38a196a
pub fn is_plugin_server<'t>(call: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let receiver = call.child_of(f.function, k.member_expression).and_then(|member| member.child_of(f.object, k.identifier));
    let Some(receiver) = receiver.map(Node::text) else { return false };
    let is_scope = |node: &Node| is_function_value(*node) || node.is_one_of(&[k.function_declaration, k.method_definition]);
    let list = call.around().find(is_scope).and_then(|scope| scope.child(f.parameters));
    let mut parameters = list.into_iter().flat_map(|list| list.named_children()).filter(|parameter| !parameter.is(k.comment));
    let name_of = |parameter: Node<'t>| parameter.child(f.pattern).unwrap_or(parameter).text();
    let Some(first) = parameters.next().filter(|first| name_of(*first) == receiver) else { return false };
    if first.text_of(f.type_name).is_some_and(|written| js_regex!(r"\bFastify(?:Instance|PluginInstance)?\b").test(written)) {
        return true;
    }
    let has_options = parameters.next().is_some_and(|second| js_regex!(r"^_?(?:opts|options)$").test(name_of(second)));
    if !has_options || is_http_receiver(receiver) || js_regex!(r"client$", "i").test(receiver) {
        return false;
    }
    let given: Vec<_> = call.child(f.arguments).into_iter().flat_map(|given| given.named_children()).filter(|given| !given.is(k.comment)).collect();
    given.len() >= 2 && given.last().is_some_and(|last| last.is_one_of(&[k.identifier, k.member_expression]) || is_function_value(*last))
}

/// The names to which a file gives a router or an application of a server: `const reports = Router()`.
///
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#serverRouterReceivers@599828c3f02d
// port: src/extractors/plugins/javascript/routes/verb-shapes.ts#SERVER_ROUTER_INIT_RE@1f767b070883
pub fn server_routers<'t>(index: &Index<'t>) -> NameSet<'t> {
    let mut routers = NameSet::default();
    if js_regex!(r"Router|express|Hono|Koa|fastify|Elysia").test(index.text) {
        let made = js_regex!(
            r#"(?:^|[\s,;({])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:new\s+)?(?:(?:express|koa|Koa)\s*\.\s*)?(?:Router|express|Hono|Koa|fastify|Fastify|Elysia|require\s*\(\s*['"](?:fastify|express|koa)['"]\s*\))\s*(?:<[^>\n]*>\s*)?\("#,
            "g"
        );
        made.match_all(index.text).filter_map(|router| router.get(1)).for_each(|name| _ = routers.insert(name));
    }
    routers
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::verb_call::{classify_verb_call, VerbCallKind};
    use crate::testkit::with_tree;

    /// What each call of a verb in a text is, by its first letter.
    fn kinds_of(text: &str) -> String {
        with_tree(text, |index| {
            let verbs = ["get", "post", "put"];
            let calls = index
                .of(kinds().call_expression)
                .filter(|call| call.child(fields().function).and_then(|member| member.text_of(fields().property)).is_some_and(|verb| verbs.contains(&verb)));
            let letter = |kind| match kind {
                VerbCallKind::Route => 'r',
                VerbCallKind::Request => 's',
                VerbCallKind::Unknown => '-',
            };
            calls.map(|call| letter(classify_verb_call(index, call))).collect()
        })
    }

    #[test]
    fn a_name_says_what_it_is() {
        assert_eq!(["app", "$http", "needleClient", "API", "requests", "https"].map(is_http_receiver), [false, true, true, true, true, false]);
        assert_eq!(["clubRoutes", "Router", "route", "routed", "app"].map(is_named_router), [true, true, true, false, false]);
        assert_eq!(["req", "kitclient", "app"].map(is_no_router_or_client), [true, true, false]);
        let packages = ["express", "@koa/router", "fastify-plugin", "@nestjs/common", "expresso", "react"];
        assert_eq!(packages.map(is_server_framework), [true, true, true, true, false, false]);
    }

    #[test]
    fn a_file_makes_routers() {
        let text = "const app = express(), no = 1;\nexport const cars: Router = new express.Router<Kit>();\nlet fans = require('fastify')({});\nvar vans = make();\nconst cups = new Hono<{ a: 1 }>();";
        with_tree(text, |index| {
            let routers = server_routers(index);
            assert_eq!(["app", "cars", "fans", "vans", "cups"].map(|name| routers.contains(name)), [true, true, true, false, true]);
        });
    }

    #[test]
    fn a_verb_on_a_router_is_a_route() {
        assert_eq!(kinds_of("app.get('/a');\nfanRoutes.get('/a');\nmap.get('/a');\nmap.get('/a', () => 1);\nkit.get('/a', wrap(() => 1));"), "rr-rr");
        assert_eq!(kinds_of("https.get('/a', () => 1);\nneedle.get('/a', () => 1);"), "--");
        assert_eq!(kinds_of("const cars = express.Router();\ncars.get(url);\nother.get(url);"), "r-");
    }

    #[test]
    fn a_verb_on_the_server_of_a_plugin_is_a_route() {
        let plugin = |given: &str, call: &str| kinds_of(&format!("export async function clubs({given}) {{ kit.{call}; }}"));
        assert_eq!(plugin("kit: FastifyInstance", "get(url)"), "r");
        assert_eq!(plugin("kit, opts", "get(url, club.list)"), "r");
        assert_eq!(plugin("kit, _options", "get(url)"), "-");
        assert_eq!(plugin("kit, other", "get(url, list)"), "-");
        assert_eq!(plugin("other, kit, opts", "get(url, list)"), "-");
        assert_eq!(kinds_of("function clubs(clubClient, opts) { clubClient.get(url, list); }"), "-");
    }

    #[test]
    fn a_client_sends_what_it_is_given() {
        let file = |import: &str, call: &str| kinds_of(&format!("{import}\nconst body = {{ a: 1 }}, save = () => 1;\n{call};"));
        for import in ["import { api } from './api';", "import * as api from '~/api';", "const { api } = require('./api');"] {
            assert_eq!(file(import, "api.post('/a', body)"), "s", "{import}");
            assert_eq!(file(import, "api.post('/a', save)"), "-", "{import}");
        }
        let import = "import { api } from './api';";
        for (call, kind) in [
            ("api.post('/a', { a: 1 })", "s"),
            ("api.post('/a', club.kit)", "-"),
            ("api.post('/a', this.kit)", "s"),
            ("api.post('/a', form.value)", "s"),
            ("api.post('/a', wrap(save))", "-"),
            ("api.post('/a', make(body))", "s"),
            ("api.post('/a', (req) => 1)", "r"),
            ("function add(kit) { api.post('/a', kit); }", "s"),
            ("function add(api, kit) { api.post('/a', kit); }", "-"),
        ] {
            assert_eq!(file(import, call), kind, "{call}");
        }
        assert_eq!(file("import { api } from 'league';", "api.post('/a', body)"), "-");
        assert_eq!(file("import { api } from './api';\nimport x from 'express';", "api.post('/a', body)"), "-");
        assert_eq!(kinds_of("axios.create({}).post('/a', body);\naxios.make({}).post('/a', body);\nmake().post('/a', body);"), "srr");
    }
}
