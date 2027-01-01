//! The functions of Convex, as the routes that they are called at.
//!
//! `export const list = query({ … })` in `convex/admin/clubs.ts` is `GET /convex/admin.clubs.list`: the module's path below the
//! folder of the functions and the name, with dots between them as the client writes it (`api.admin.clubs.list`). A mutation and
//! an action are a `POST`. The clients of the deployment do not reach one that is internal. `http.route({ path, method, handler })`
//! is a route at the path that is written.
//!
//! A file can make builders of its own of these (`customQuery(query, …)`) and hand them to others. A function that is made
//! by a builder of another file is a fact, and the project looks for the file.

use file_tree::Node;
use js_regex::{js_regex, Match};
use lookup::LookupMap;
use model::{without_space, Writer};

use crate::index::Index;
use crate::records::{Call, Column, Json, Route, RouteFact, Text};
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::{first_given, is_function, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// What a function is served as that a builder makes.
#[derive(Clone)]
pub struct Builder<'t> {
    pub method: Text<'t>,
    pub internal: bool,
}

/// A module of functions.
pub struct ConvexModule<'t> {
    pub path: String,
    /// The builders that it makes itself.
    pub custom: LookupMap<Text<'t>, Builder<'t>>,
    /// The names that it takes from files beside it, each with the name that it has there.
    pub imported: LookupMap<Text<'t>, Text<'t>>,
}

/// The builders of Convex itself.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#BUILDERS@719b004c0727
fn builder(name: &str) -> Option<Builder<'static>> {
    let (method, internal) = match name {
        "query" => ("GET", false),
        "mutation" | "action" => ("POST", false),
        "internalQuery" => ("GET", true),
        "internalMutation" | "internalAction" => ("POST", true),
        _ => return None,
    };
    Some(Builder { method: method.into(), internal })
}

/// Whether the file names Convex: its server, what is generated for it, or a package of its clients.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#namesConvex@f6135eaa8910
pub fn names_convex(text: &str) -> bool {
    js_regex!(r#"["'][^"']*_generated\/(?:server|api)(?:\.js)?["']|["']convex\/(?:server|react|browser|values|nextjs)["']|["']convex["']"#).test(text)
}

// port: src/extractors/plugins/javascript/routes/convex.ts#mayDefineConvex@e1d89e65ea10
pub fn may_define_convex(text: &str) -> bool {
    js_regex!(r#"_generated\/server|["']convex\/server["']"#).test(text)
}

/// `convex/admin/clubs.ts` is `admin.clubs`. How far up the generated server is says where the functions begin, else a
/// folder `convex` does. The schema and the settings of who signs in are no functions.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#convexModulePath@caabeb4ad3ae
pub fn convex_module_path(path: &str, text: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    let mut folders: Vec<&str> = path.split('/').collect();
    let file = folders.pop().unwrap_or_default();
    let stem = js_regex!(r"\.[cm]?[jt]sx?$").replace(file, "");
    if stem == file || folders.contains(&"_generated") {
        return None;
    }
    let import = js_regex!(r#"["']((?:\.\.?\/)+)_generated\/server(?:\.js)?["']"#).first_group(text);
    let up = import.map(|import| if import.starts_with("./") { 0 } else { import.matches("../").count() });
    let start = match up.filter(|up| *up <= folders.len()) {
        Some(up) => folders.len() - up,
        None => folders.iter().rposition(|folder| *folder == "convex")? + 1,
    };
    let mut parts = folders.split_off(start);
    if parts.is_empty() && matches!(&*stem, "schema" | "auth.config") {
        return None;
    }
    parts.push(&stem);
    Some(parts.join("."))
}

/// The name of a builder that is made of one of Convex, and what it serves.
fn made_builder<'t>(found: &Match<'t>) -> Option<(&'t str, Builder<'t>)> {
    let base = builder(&found.get(2)?.to_lowercase())?;
    Some((found.get(1)?, Builder { internal: base.internal || found.get(3).is_some(), ..base }))
}

// port: src/extractors/plugins/javascript/routes/convex.ts#convexCustomBuilders@cfca22c4d757
pub fn convex_custom_builders<'t>(text: &'t str) -> LookupMap<Text<'t>, Builder<'t>> {
    let mut builders = LookupMap::new();
    let made = js_regex!(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*custom(Query|Mutation|Action)\s*\(\s*(internal)?", "g");
    for (name, builder) in made.match_all(text).filter_map(|found| made_builder(&found)) {
        builders.insert(name.into(), builder);
    }
    builders
}

/// A builder that the file hands to others is a fact. One of another library is none.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#convexExportedBuilders@9505d7961e4f
pub fn convex_exported_builders<'t>(text: &'t str) -> Vec<RouteFact<'t>> {
    if !js_regex!(r#"["']convex-helpers\/server\/customFunctions(?:\.js)?["']"#).test(text) {
        return Vec::new();
    }
    let made = js_regex!(r"\bexport\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*custom(Query|Mutation|Action)\s*\(\s*(internal)?", "g");
    made.match_all(text).filter_map(|found| made_builder(&found)).map(|(name, builder)| exported_fact(name, &builder)).collect()
}

/// `import { authedQuery as q } from "./lib/auth"`: `q` is `authedQuery`.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#relativeImportNames@3e055c650d23
pub fn relative_import_names<'t>(text: &'t str) -> LookupMap<Text<'t>, Text<'t>> {
    let mut names = LookupMap::new();
    for import in js_regex!(r#"\bimport\s*\{([^}]*)\}\s*from\s*["']\.{1,2}\/"#, "g").match_all(text) {
        for part in import.get(1).unwrap_or_default().split(',') {
            let name = js_regex!(r"^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$").exec(part, 0);
            if let Some((name, own)) = name.as_ref().and_then(|name| Some((name.get(1)?, name.get(2)))) {
                names.insert(own.unwrap_or(name).into(), name.into());
            }
        }
    }
    names
}

/// The texts that constants at the start of a line hold: a route can name its path or its method by one.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#stringConstants@d3229babd186
pub fn string_constants<'t>(text: &'t str) -> LookupMap<Text<'t>, Text<'t>> {
    let constant = js_regex!(r#"^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[\w\s"'|]+)?=\s*(["'])([^"'\n]*)\2\s*(?:as\s+const\s*)?(?:;\s*)?$"#, "gm");
    let mut texts = LookupMap::new();
    for found in constant.match_all(text) {
        if let Some((name, value)) = found.get(1).zip(found.get(3)) {
            texts.insert(name.into(), value.into());
        }
    }
    texts
}

/// The key of a pair as it is written, a string without its quotes.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#keyOf@3d7754233471
// port: src/extractors/plugins/javascript/routes/trpc.ts#keyOf@3d7754233471
pub fn any_key<'t>(pair: Node<'t>) -> Option<&'t str> {
    let key = pair.child(fields().key)?;
    Some(if key.is(kinds().string) { strip_quotes(key.text()) } else { key.text() })
}

/// What a builder is given to run: a function in its place, or the name of one.
#[derive(Default)]
struct Handler<'t> {
    function: Option<Node<'t>>,
    name: Option<Text<'t>>,
}

impl<'t> Handler<'t> {
    /// The function itself, or the `handler` of the object that a call is given first.
    ///
    // port: src/extractors/plugins/javascript/routes/convex.ts#handlerOf@0a28b63dc71e
    fn of(call: Node<'t>) -> Self {
        let (k, f) = (kinds(), fields());
        let runs = |function| Handler { function: Some(function), name: None };
        let Some(given) = first_given(call) else { return Handler::default() };
        if is_function(given) {
            return runs(given);
        }
        for part in given.named_children().filter(|_| given.is(k.object)) {
            if part.is(k.method_definition) && part.text_of(f.name) == Some("handler") {
                return runs(part);
            }
            let Some(value) = part.child(f.value).filter(|_| part.is(k.pair) && any_key(part) == Some("handler")) else { continue };
            if is_function(value) {
                return runs(value);
            }
            if value.is_one_of(&[k.identifier, k.member_expression]) {
                return Handler { function: None, name: Some(without_space(value.text())) };
            }
        }
        Handler::default()
    }

    fn calls(&self, index: &Index<'t>) -> Vec<Call<'t>> {
        self.function.map_or_else(Vec::new, |function| collect_call_names(index, function))
    }
}

fn exported_fact<'t>(name: &str, builder: &Builder) -> RouteFact<'t> {
    let data = Writer::text_of(|out| {
        out.object(|out| {
            out.key("name").text(name);
            out.key("method").text(&builder.method);
            out.key("internal").boolean(builder.internal);
        });
    });
    RouteFact { kind: "convex-builder", line: 1, data: Json(data), ..RouteFact::default() }
}

/// `export const list = query({ … })`.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#visitConvexFunction@b070ad15ec63
// port: src/extractors/plugins/javascript/routes/convex.ts#CONVEX_PREFIX@b84a489fe9ec
pub fn visit_convex_function<'t>(index: &Index<'t>, node: Node<'t>, module: &ConvexModule<'t>, routes: &mut Vec<Route<'t>>, facts: &mut Vec<RouteFact<'t>>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.variable_declarator) || !node.parent().and_then(Node::parent).is_some_and(|statement| statement.is(k.export_statement)) {
        return;
    }
    let made = node.child_of(f.name, k.identifier).zip(node.child_of(f.value, k.call_expression));
    let Some((name, call)) = made else { return };
    let Some(callee) = call.child_of(f.function, k.identifier).map(Node::text) else { return };
    let name = name.text();
    let own = builder(callee);
    let handler = Handler::of(call);
    let line = index.line(node);
    if let Some(builder) = own.as_ref().or_else(|| module.custom.get(callee)) {
        routes.push(Route {
            path: format!("/convex/{}.{name}", module.path).into(),
            http_method: Some(builder.method.clone()),
            kind: "api",
            calls: handler.calls(index),
            handler: Some(handler.name.unwrap_or(name.into())),
            middleware: if own.is_some() { Vec::new() } else { vec![callee.into()] },
            line,
            internal: builder.internal,
            ..Route::default()
        });
    } else if let Some(there) = module.imported.get(callee) {
        let data = Writer::text_of(|out| {
            out.object(|out| {
                out.key("local").text(callee);
                out.key("exported").text(there);
                out.key("name").text(name);
                out.key("modulePath").text(&module.path);
                out.key("handler").text(handler.name.as_deref().unwrap_or(name));
                handler.calls(index).write(out.key("calls"));
            });
        });
        facts.push(RouteFact { kind: "convex-use", line, data: Json(data), ..RouteFact::default() });
    }
}

/// `http.route({ path: "/clubs", method: "POST", handler: httpAction(…) })`.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#visitConvexHttpRoute@8a8262f2c964
pub fn visit_convex_http_route<'t>(index: &Index<'t>, node: Node<'t>, constants: &LookupMap<Text<'t>, Text<'t>>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let is_route =
        node.is(k.call_expression) && node.child_of(f.function, k.member_expression).is_some_and(|callee| callee.text_of(f.property) == Some("route"));
    let options = first_given(node).filter(|options| is_route && options.is(k.object));
    let Some(options) = options else { return };
    let mut path: Option<Text> = None;
    let mut method = "GET".to_string();
    let mut handler = None;
    for part in options.named_children().filter(|part| part.is(k.pair)) {
        let Some(value) = part.child(f.value) else { continue };
        let text = if value.is(k.string) {
            Some(strip_quotes(value.text()))
        } else {
            constants.get(value.text()).filter(|_| value.is(k.identifier)).map(|text| &**text)
        };
        match (any_key(part), text) {
            (Some("path"), Some(text)) => path = Some(text.to_string().into()),
            (Some("pathPrefix"), Some(text)) => path = Some([text.strip_suffix('/').unwrap_or(text), "/*"].concat().into()),
            (Some("method"), Some(text)) => method = text.to_uppercase(),
            (Some("handler"), _) => handler = Some(value),
            _ => {}
        }
    }
    let Some(path) = path else { return };
    let inner = handler.filter(|handler| handler.is(k.call_expression)).map(Handler::of).unwrap_or_default();
    routes.push(Route {
        path,
        http_method: Some(method.into()),
        kind: "api",
        calls: inner.calls(index),
        handler: inner.name.or_else(|| handler.filter(|handler| handler.is(k.identifier)).map(|handler| handler.text().into())),
        line: index.line(node),
        ..Route::default()
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_module_has_the_path_below_the_folder_of_the_functions() {
        let path = |path: &str, text: &str| convex_module_path(path, text);
        assert_eq!(path("app/convex/admin/clubs.ts", "").as_deref(), Some("admin.clubs"));
        assert_eq!(path("app\\convex\\clubs.mjs", "").as_deref(), Some("clubs"));
        assert_eq!(path("server/admin/clubs.ts", "from '../_generated/server'").as_deref(), Some("admin.clubs"));
        assert_eq!(path("server/admin/clubs.ts", r#"from "./_generated/server.js""#).as_deref(), Some("clubs"));
        // Farther up than there are folders.
        assert_eq!(path("convex/clubs.ts", "from '../../../_generated/server'").as_deref(), Some("clubs"));
        assert_eq!(path("convex/lib/schema.ts", "").as_deref(), Some("lib.schema"));
        for none in ["convex/schema.ts", "convex/auth.config.js", "convex/_generated/api.js", "convex/clubs.json", "src/clubs.ts"] {
            assert_eq!(path(none, ""), None, "{none}");
        }
    }

    #[test]
    fn names_say_whether_a_file_is_of_convex() {
        assert!(names_convex("import { useQuery } from 'convex/react'") && names_convex("from \"../convex/_generated/api.js\"") && names_convex("'convex'"));
        assert!(!names_convex("from 'convexity'") && !names_convex("_generated/api"));
        assert!(may_define_convex("_generated/server") && !may_define_convex("'convex/react'"));
    }

    fn builders(found: &LookupMap<Text, Builder>, names: &[&str]) -> Vec<String> {
        names.iter().map(|name| found.get(*name).map_or("none".to_string(), |builder| format!("{} {}", builder.method, builder.internal))).collect()
    }

    #[test]
    fn a_builder_can_be_made_of_another() {
        let text = "import { customQuery } from 'convex-helpers/server/customFunctions';\nexport const read = customQuery(query, kit);\n\
            let write = customMutation( internalMutation, kit); export const run = customAction(internal.x);";
        assert_eq!(builders(&convex_custom_builders(text), &["read", "write", "run", "kick"]), ["GET false", "POST true", "POST true", "none"]);
        let facts = convex_exported_builders(text);
        let facts: Vec<_> = facts.iter().map(|fact| (fact.line, &*fact.data.0)).collect();
        assert_eq!(facts, [(1, r#"{"name":"read","method":"GET","internal":false}"#), (1, r#"{"name":"run","method":"POST","internal":true}"#)]);
        assert!(convex_exported_builders("export const read = customQuery(query);").is_empty());
    }

    #[test]
    fn names_and_texts_of_a_file() {
        let names = relative_import_names("import { a, type B, c as d, 'e' as f, } from './kit'; import { g } from 'kit';");
        assert_eq!(
            ["a", "B", "c", "d", "f", "g"].map(|name| names.get(name).map(|name| name.to_string())),
            ["a", "B", "", "c", "", ""].map(|name| (!name.is_empty()).then(|| name.to_string()))
        );
        let texts = string_constants(
            "export const PATH = '/clubs';\nconst VERB: 'POST' | \"PUT\" = \"POST\" as const\n const c = 'x';\nconst d = 'x' + y;\nlet e = 'x';",
        );
        assert_eq!(
            ["PATH", "VERB", "c", "d", "e"].map(|name| texts.get(name).map(|text| text.to_string())),
            [Some("/clubs".into()), Some("POST".into()), None, None, None]
        );
    }

    fn read(text: &str) -> (Vec<String>, Vec<String>) {
        with_tree(text, |index| {
            let module = ConvexModule { path: "clubs".into(), custom: convex_custom_builders(index.text), imported: relative_import_names(index.text) };
            let (mut routes, mut facts) = (Vec::new(), Vec::new());
            for node in index.tree.nodes() {
                visit_convex_function(index, node, &module, &mut routes, &mut facts);
                visit_convex_http_route(index, node, &string_constants(index.text), &mut routes);
            }
            let route = |route: &Route| {
                let via = route.middleware.join(",");
                let method = route.http_method.as_deref().unwrap_or_default();
                format!("{} {method} {} {} [{via}] {}", route.line, route.path, route.handler.as_deref().unwrap_or("-"), route.internal)
            };
            (routes.iter().map(route).collect(), facts.iter().map(|fact| format!("{} {}", fact.line, fact.data.0)).collect())
        })
    }

    #[test]
    fn an_exported_function_is_a_route() {
        let text = "import { authed as own } from '../lib/auth';\nconst mine = customMutation(internalMutation, {});\n\
            export const list = query({ args: {}, handler: async (ctx) => ctx.db.query('clubs') });\n\
            export const sign = mutation({ 'handler': kit . sign }), run = internalAction(async () => {});\n\
            export const sell = mine({ handler() {} });\nexport const mineToo = own({ handler: sell });\n\
            const hidden = query({});\nexport const other = make({});\nexport const { a } = query({});";
        let (routes, facts) = read(text);
        assert_eq!(
            routes,
            [
                "3 GET /convex/clubs.list list [] false",
                "4 POST /convex/clubs.sign kit.sign [] false",
                "4 POST /convex/clubs.run run [] true",
                "5 POST /convex/clubs.sell sell [mine] true",
            ]
        );
        assert_eq!(facts, [r#"6 {"local":"own","exported":"authed","name":"mineToo","modulePath":"clubs","handler":"sell","calls":[]}"#]);
    }

    #[test]
    fn a_router_has_routes_at_the_paths_that_are_written() {
        let text = "const PATH = '/clubs';\nhttp.route({ path: PATH, method: 'post', handler: httpAction(kick) });\n\
            http.route({ pathPrefix: '/files/', handler: show });\nhttp.route({ path: other, method: 'PUT' });\n\
            http.route({ path: '/run', handler: httpAction({ handler: kit.run }) });\nroute({ path: '/x' });";
        assert_eq!(read(text).0, ["2 POST /clubs - [] false", "3 GET /files/* show [] false", "5 GET /run kit.run [] false"]);
    }
}
