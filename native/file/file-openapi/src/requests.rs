//! The routes of a document: each method below each path.

use std::borrow::Cow;

use file_core::{Guard, Node, Record, RouteMeta, RouteParam};
use js_regex::{js_regex, Match};
use model::{trim, Ordered, Writer};

use crate::schemas::{type_text, without_ending};

// port: src/extractors/plugins/openapi/index.ts#HTTP_METHODS@a0f6d08a2424
const METHODS: [&str; 8] = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

/// The part of the request that a parameter is read from, by the word of the document.
// port: src/extractors/plugins/openapi/index.ts#IN_BINDINGS@99b152781db5
const BINDINGS: [(&str, &str); 6] = [("path", "route"), ("query", "query"), ("header", "header"), ("cookie", "header"), ("body", "body"), ("formData", "form")];

/// A text, unless it is empty.
fn some(text: Option<&str>) -> Option<&str> {
    text.filter(|text| !text.is_empty())
}

pub struct Route<'d> {
    root: Node<'d>,
    version: Option<&'d str>,
    /// The guards of the document, for a route that names none.
    guards: &'d [Guard],
    path: Cow<'d, str>,
    /// What stands behind the path, and behind the method below it.
    below: Node<'d>,
    method: &'d str,
    operation: Node<'d>,
}

/// What is said once for all the routes of a document.
pub struct Shared<'d> {
    root: Node<'d>,
    guards: Vec<Guard>,
    version: Option<&'d str>,
    /// What stands before every path: a base of Swagger, or else that of the servers.
    base: &'d str,
    served: Option<Cow<'d, str>>,
}

impl<'d> Shared<'d> {
    pub fn of(root: Node<'d>) -> Shared<'d> {
        let base = root.text("basePath").map_or("", |base| base.strip_suffix('/').unwrap_or(base));
        Shared {
            root,
            guards: guards(root.get("security")),
            version: some(root.get("info").and_then(|info| info.text("version"))),
            base,
            served: base.is_empty().then(|| served(root)).flatten(),
        }
    }

    // port: src/extractors/plugins/openapi/index.ts#extractOpenApiRoutes@f0590b755197
    pub fn routes(&self) -> Vec<Route<'_>> {
        let mut routes = Vec::new();
        for (written, below) in self.root.get("paths").into_iter().flat_map(|paths| paths.children()) {
            if !written.starts_with('/') {
                continue;
            }
            let of_path = self.base.is_empty().then(|| served(below)).flatten();
            for (method, operation) in below.children().filter(|(method, _)| METHODS.contains(method)) {
                // The servers that are named next to the method count.
                let own = self.base.is_empty().then(|| served(operation)).flatten();
                let before = own.as_deref().or(of_path.as_deref()).or(self.served.as_deref()).unwrap_or(self.base);
                let path = if before.is_empty() { written.into() } else { format!("{before}{written}").into() };
                routes.push(Route { root: self.root, version: self.version, guards: &self.guards, path, below, method, operation });
            }
        }
        routes
    }
}

impl Record for Route<'_> {
    fn write(&self, out: &mut Writer) {
        let Route { root, version, operation, .. } = *self;
        let id = operation.text("operationId");
        let security = operation.get("security");
        let own = guards(security);
        let deprecated = operation.text("deprecated") == Some("true");
        let inherited = if security.is_some() { &[] } else { self.guards };
        let meta = RouteMeta { inherited, own: &own, version, deprecated, params: params(root, self.below, operation) };
        out.key("path").text(&self.path);
        out.key("httpMethod").text(&self.method.to_ascii_uppercase());
        out.key("kind").text("api");
        match id {
            Some(id) => out.key("handler").text(id),
            None => out.key("handler").null(),
        }
        out.key("calls").list([(); 0], |_, ()| ());
        let without_version = (deprecated && version.is_none()).then_some("deprecated");
        out.key("middleware").list(meta.middleware().chain(without_version), |out, text| out.text(text));
        out.key("line").whole(operation.line().into());
        if let (Some(id), Some(tag)) = (some(id), some(tag(operation))) {
            out.key("contract").open(model::Kind::Object);
            out.key("type").text(&interface(tag));
            out.key("method").text(id);
            out.close(model::Kind::Object);
        }
        meta.write(out);
    }
}

/// The first tag of an operation: of a list, or of one that is written as a text.
fn tag(operation: Node<'_>) -> Option<&str> {
    let tags = operation.get("tags")?;
    if let Some(tag) = tags.items().next().and_then(|tag| tag.value()) {
        return Some(tag);
    }
    let written = tags.value()?;
    let written = written.strip_prefix('[').unwrap_or(written);
    let first = written.strip_suffix(']').unwrap_or(written).split(',').next()?;
    let first = trim(first);
    let first = first.strip_prefix(['"', '\'']).unwrap_or(first);
    Some(first.strip_suffix(['"', '\'']).unwrap_or(first))
}

/// The interface that a generator writes for a tag: `ClubPlayersApi` for `club players`.
fn interface(tag: &str) -> String {
    let mut name = String::with_capacity(tag.len() + 3);
    // Where the signs between two words begin, which are left out before a word.
    let mut between = Some(0);
    for (at, sign) in tag.char_indices() {
        match (sign.is_ascii_alphanumeric(), between) {
            (true, Some(_)) => {
                name.push(sign.to_ascii_uppercase());
                between = None;
            }
            (true, None) => name.push(sign),
            (false, _) => between = between.or(Some(at)),
        }
    }
    name.push_str(&tag[between.unwrap_or(tag.len())..]);
    name + "Api"
}

/// What a reference in the document is to, from one to the next. One into another file ends it.
// port: src/extractors/plugins/openapi/index.ts#resolveRef@a394f055f44e
fn resolved<'d>(root: Node<'d>, node: Node<'d>, section: &str) -> Node<'d> {
    let mut at = node;
    for _ in 0..4 {
        let Some(to) = at.text("$ref").filter(|to| to.starts_with('#')) else { return at };
        let name = to.rsplit('/').next().unwrap_or_default();
        let of = |of: Option<Node<'d>>| of?.get(section)?.get(name);
        match of(root.get("components")).or_else(|| of(Some(root))) {
            Some(next) if next != at => at = next,
            _ => return at,
        }
    }
    at
}

/// The name of what stands in another file: `coachId` of `headers.yaml#/coachId`, `limit` of `common/limit.yaml`.
// port: src/extractors/plugins/openapi/index.ts#externalRefName@bde99d408589
fn name_elsewhere(to: &str) -> Option<&str> {
    let mut parts = to.split('#');
    let file = parts.next().unwrap_or_default();
    let inside = parts.next().unwrap_or_default();
    let name = inside.split('/').rfind(|part| !part.is_empty());
    some(name.or_else(|| file.rsplit('/').next().map(without_ending)))
}

// port: src/extractors/plugins/openapi/index.ts#paramOf@12d613363d6b
fn param<'d>(root: Node<'d>, written: Node<'d>) -> Option<RouteParam<'d>> {
    let of = resolved(root, written, "parameters");
    if let (Some(name), Some(place)) = (some(of.text("name")), some(of.text("in"))) {
        let binding = BINDINGS.iter().find(|(word, _)| *word == place).map(|(_, binding)| *binding);
        // The type stands below `schema`, or in Swagger next to the name.
        return Some(RouteParam { name, kind: type_text(of.get("schema")).or_else(|| type_text(Some(of))), binding, declared_in: None });
    }
    // It is declared in a file that is not at hand. That the operation takes it is said all the same.
    let to = some(of.text("$ref")).filter(|to| !to.starts_with('#'))?;
    Some(RouteParam { name: name_elsewhere(to)?, declared_in: Some(to), ..RouteParam::default() })
}

// port: src/extractors/plugins/openapi/index.ts#paramsOf@874ca564c583
fn params<'d>(root: Node<'d>, below: Node<'d>, operation: Node<'d>) -> Vec<RouteParam<'d>> {
    // One of the operation takes the place of one that all operations of the path have.
    let mut params: Ordered<(Option<&str>, &str), RouteParam> = Ordered::default();
    for list in [below, operation].into_iter().filter_map(|of| of.get("parameters")) {
        for param in list.items().filter_map(|written| param(root, written)) {
            params.set((param.binding, param.name), param);
        }
    }
    let mut params: Vec<RouteParam> = params.into_rows().into_iter().map(|(_, param)| param).collect();
    let body = operation.get("requestBody").and_then(|body| resolved(root, body, "requestBodies").get("content"));
    if let Some(content) = body {
        body_params(root, content, &mut params);
    }
    params
}

/// The body of a request: the fields of an object that has no name, or one parameter.
fn body_params<'d>(root: Node<'d>, content: Node<'d>, params: &mut Vec<RouteParam<'d>>) {
    let of = |name, schema| RouteParam { name, kind: type_text(schema), binding: Some("body"), declared_in: None };
    let schema = content.children().next().and_then(|(_, first)| first.get("schema"));
    let fields = schema.filter(|schema| schema.get("$ref").is_none()).and_then(|schema| schema.get("properties"));
    if let Some(fields) = fields.filter(|fields| fields.children().len() > 0 && fields.get("body").is_none()) {
        params.extend(fields.children().map(|(name, field)| of(name, Some(field))));
        return;
    }
    // A name for a list says less than what the list holds.
    let list = schema.map(|schema| resolved(root, schema, "schemas")).filter(|list| Some(*list) != schema && list.text("type") == Some("array"));
    params.push(of("body", list.or(schema)));
}

/// What a caller has to show, by the names of the schemes. An empty list lets everyone in.
// port: src/extractors/plugins/openapi/index.ts#guardsOf@1f4d5b627568
fn guards(security: Option<Node>) -> Vec<Guard> {
    let Some(security) = security else { return Vec::new() };
    let open = |text: &str| Guard { text: text.into(), anonymous: true, ..Guard::default() };
    let mut guards = Vec::new();
    let mut ways = security.items().peekable();
    if ways.peek().is_none() {
        return vec![open("security: []")];
    }
    for way in ways {
        if way.children().len() == 0 && way.value().is_none_or(|text| trim(text) == "{}") {
            guards.push(open("{}"));
        }
        for (scheme, scopes) in way.children() {
            let roles: Vec<String> = scopes.items().filter_map(|scope| some(scope.value())).map(str::to_string).collect();
            let text = if roles.is_empty() { scheme.to_string() } else { format!("{scheme}[{}]", roles.join(", ")) };
            guards.push(Guard { text, roles, schemes: vec![scheme.to_string()], ..Guard::default() });
        }
    }
    guards
}

/// The path that the servers named here have in common, or an empty one where they differ. Nothing where none is named.
// port: src/extractors/plugins/openapi/index.ts#serversBasePath@dbe99769b9c7
fn served<'d>(of: Node<'d>) -> Option<Cow<'d, str>> {
    let mut common: Option<Option<String>> = None;
    for server in of.get("servers")?.items() {
        let path = path_of(server);
        match &common {
            Some(known) if *known != path => return Some("".into()),
            _ => common = Some(path),
        }
    }
    common.map(|path| path.unwrap_or_default().into())
}

/// The path of a server, with the names in braces filled in, or nothing where it is none.
fn path_of(server: Node) -> Option<String> {
    let variables = server.get("variables");
    let filled = |found: &Match| {
        let value = variables.and_then(|variables| variables.get(found.get(1)?)?.text("default"));
        value.unwrap_or(found.as_str()).to_string()
    };
    let url = js_regex!(r"\{([^}]+)\}", "g").replace_with(server.text("url").unwrap_or_default(), filled);
    let url = js_regex!(r"^([a-z][a-z0-9+.-]*:)?\/\/[^/]*", "i").replace(&*url, "");
    let url = js_regex!(r"[?#].*$").replace(&*url, "");
    let url = url.trim_end_matches('/');
    (url.is_empty() || (url.starts_with('/') && !url.contains('{'))).then(|| url.to_string())
}

#[cfg(test)]
mod tests {
    use file_core::pieces::each_text;

    use super::*;

    #[test]
    fn an_interface_is_named_as_the_pattern_names_it() {
        const PIECES: [&str; 8] = ["a", "Z", "9", " ", "_", "-", "é", "👟"];
        each_text(&PIECES, 5, |tag| {
            let named = js_regex!(r"(^|[^A-Za-z0-9]+)([A-Za-z0-9])", "g").replace_with(tag, |found| found.get(2).unwrap_or_default().to_uppercase());
            assert_eq!(interface(tag), named + "Api", "{tag:?}");
        });
    }
}
