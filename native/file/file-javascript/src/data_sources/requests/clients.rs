//! Requests that a library sends for a function of its own: Convex, RTK Query, `httpResource` of Angular, tRPC.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::without_space;

use super::descriptors::held_literal;
use super::facts::Trigger;
use super::receivers::{is_verb, plain_chain};
use super::urls::{each_once, is_hole, Urls};
use super::{has_prop, literal_string, object_prop_value, resolve_url_arg};
use crate::convex_data::{convex_db_access, convex_reference};
use crate::data_sources::stores::{ds, option_string, refetch_binding, returned_values};
use crate::data_sources::visit::Asked;
use crate::index::Index;
use crate::records::{DataSource, Text};
use crate::shared::node_helpers::{enclosing_function_node, is_function, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// A call as a request, with nothing said yet of where it goes.
fn request<'t>(index: &Index<'t>, call: Node<'t>, name: Text<'t>, target: Option<Text<'t>>) -> DataSource<'t> {
    DataSource { kind: "api-call", name, target, line: index.line(call), column: Some(index.column(call)), ..DataSource::default() }
}

/// Convex: a request for a function of the server, and what such a function reads of its tables.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn convex_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let said = index.request_facts().said(index);
    if !said.convex || !is_named(asked) {
        return false;
    }
    let call = asked.call;
    if let Some(found) = convex_reference(call) {
        sources.push(ds(request(index, call, found.method, Some(found.target))));
        return true;
    }
    let Some(found) = said.convex_server.then_some(call).and_then(|call| convex_db_access(call)) else { return false };
    sources.push(ds(DataSource {
        kind: "database",
        name: found.chain,
        target: found.table.clone(),
        entity: found.table,
        line: index.line(call),
        access: Some(found.access),
        order: vec![("entity", "target")],
        ..DataSource::default()
    }));
    true
}

pub fn is_named(asked: &Asked) -> bool {
    asked.name.as_ref().is_some_and(|name| !name.is_empty())
}

/// The part of the name of a hook of RTK Query that is its request: `useGetClubsQuery`.
fn of_hook(name: &str) -> Option<String> {
    let of = js_regex!(r"^use(?:Lazy)?([A-Z][\w$]*?)(?:Query|Mutation|InfiniteQuery|QueryState)$").first_group(name)?;
    Some(format!("{}{}", of[..1].to_ascii_lowercase(), &of[1..]))
}

/// The path that a hook of the project is given in its options.
fn path_of_hook<'t>(call: Node<'t>) -> Option<(Node<'t>, Text<'t>)> {
    let k = kinds();
    let options = call.child(fields().arguments)?.named_children().find(|given| !given.is(k.comment)).filter(|options| options.is(k.object))?;
    let path = option_string(options, &|key| matches!(key, "path" | "url"))?;
    js_regex!(r"^\/|^\$\{[\w$.]+\}\/").test(&*path).then_some((options, path))
}

/// The functions of the file that send the request of a hook: `const [remove] = useRemoveClubMutation()`.
pub fn triggers<'t>(index: &Index<'t>) -> LookupMap<&'t str, Vec<Trigger<'t>>> {
    let (k, f) = (kinds(), fields());
    let mut triggers: LookupMap<&'t str, Vec<Trigger>> = LookupMap::new();
    let said = index.request_facts().said(index);
    for call in index.of(k.call_expression) {
        let mut callee = call.child(f.function);
        if let Some(awaited) = callee.filter(|callee| callee.is(k.await_expression)) {
            callee = awaited.named_children().last().or(callee);
        }
        let Some(hook) = callee.filter(|callee| callee.is(k.identifier)).map(Node::text) else { continue };
        let Some(endpoint) = of_hook(hook).filter(|_| index.imported_databases().names.contains(hook)) else { continue };
        let Some(declarator) = call.parent().filter(|declarator| declarator.is(k.variable_declarator)) else { continue };
        let pattern = declarator.child(f.name);
        let is_sent_later = js_regex!(r"Mutation$|^useLazy").test(hook);
        let name = if let Some(list) = pattern.filter(|pattern| pattern.is(k.array_pattern)) {
            list.named_child(0).filter(|_| is_sent_later)
        } else {
            pattern.filter(|pattern| pattern.is(k.object_pattern)).and_then(|pattern| refetch_binding(pattern))
        };
        let Some(name) = name.filter(|name| name.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern])) else { continue };
        if path_of_hook(call).is_some() || (said.convex && convex_reference(call).is_some()) {
            continue;
        }
        let scope = enclosing_function_node(index, declarator);
        let (start, end) = scope.map_or((0, usize::MAX), |scope| (scope.start(), scope.end()));
        triggers.entry(name.text()).or_default().push(Trigger { from: call.index(), hook, endpoint, start, end });
    }
    triggers
}

/// RTK Query: a request that a slice declares, a hook that sends one, and what sends it later.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.rtkCall@4d30a00e135b
pub fn rtk_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let k = kinds();
    let (Some(name), Some(callee)) = (asked.name.as_deref().filter(|name| !name.is_empty()), asked.callee) else { return false };
    let call = asked.call;
    if callee.is(k.member_expression) {
        if matches!(name, "query" | "mutation" | "infiniteQuery") {
            return declared_in_slice(index, call, callee, name, sources);
        }
        if name != "initiate" {
            return false;
        }
        let chain = without_space(callee.text());
        let Some(endpoint) = js_regex!(r"\.endpoints\.([\w$]+)\.initiate$").first_group(&*chain) else { return false };
        let slice = chain.split('.').next().unwrap_or_default().to_owned();
        let endpoint = Some(endpoint.to_owned().into());
        sources.push(ds(DataSource { endpoint, ..request(index, call, slice.into(), None) }));
        return true;
    }
    if !callee.is(k.identifier) {
        return false;
    }
    let hook = of_hook(name).filter(|_| index.imported_databases().names.contains(name));
    if let Some(endpoint) = hook {
        let row = if let Some((options, path)) = path_of_hook(call) {
            let verb = option_string(options, &|key| key == "method").map(|verb| verb.to_uppercase());
            let verb = verb.unwrap_or_else(|| if name.ends_with("Query") { "GET".to_owned() } else { name.to_owned() });
            request(index, call, verb.into(), Some(path))
        } else {
            DataSource { endpoint: Some(endpoint.into()), ..request(index, call, name.to_owned().into(), None) }
        };
        sources.push(ds(row));
        return true;
    }
    let triggers = index.request_facts().triggers(index, name);
    let last = triggers[..triggers.partition_point(|trigger| trigger.from < call.index())].last();
    let Some(trigger) = last.filter(|trigger| trigger.start < call.start() && call.start() < trigger.end) else { return false };
    let endpoint = Some(trigger.endpoint.clone().into());
    sources.push(ds(DataSource { endpoint, ..request(index, call, trigger.hook.into(), None) }));
    true
}

/// `getClubs: build.query({ query: () => "clubs" })`: a request to the base of the slice and the path that `query` returns.
fn declared_in_slice<'t>(index: &Index<'t>, call: Node<'t>, callee: Node<'t>, name: &str, sources: &mut Vec<DataSource<'t>>) -> bool {
    let (k, f) = (kinds(), fields());
    let slice = index.slices();
    let endpoint = call.parent().filter(|pair| pair.is(k.pair)).and_then(|pair| pair.text_of(f.key)).filter(|key| !key.is_empty());
    let Some(endpoint) = endpoint.filter(|_| slice.slice && callee.child_of(f.object, k.identifier).is_some()) else { return false };
    let stated = call.child(f.arguments).and_then(|given| given.named_child(0)).filter(|stated| stated.is(k.object));
    let query = stated.and_then(|stated| {
        let is_query = |member: &Node| member.is(k.method_definition) && member.text_of(f.name) == Some("query");
        object_prop_value(stated, "query").or_else(|| stated.named_children().find(is_query))
    });
    let (mut paths, mut verb) = (Vec::new(), None);
    for value in query.filter(|query| is_function(*query)).into_iter().flat_map(|query| returned_values(index, query)) {
        let object = Some(value).filter(|value| value.is(k.object));
        let written = literal_string(index, object.map_or(Some(value), |object| object_prop_value(object, "url")));
        let urls = match (written, object) {
            (Some(written), _) => vec![written],
            (None, Some(object)) => Urls::of(index).of_key(object, "url"),
            (None, None) => Urls::of(index).urls_of(value, false),
        };
        paths.extend(urls.into_iter().filter(|url| !is_hole(url)));
        verb = verb.or_else(|| object.and_then(|object| literal_string(index, object_prop_value(object, "method"))));
    }
    let base = slice.base.trim_end_matches('/');
    let mut targets = each_once(paths.into_iter().map(|path| {
        if !slice.base.is_empty() {
            format!("{base}/{}", path.trim_start_matches('/')).into()
        } else if path.starts_with('/') {
            path
        } else {
            format!("/{path}").into()
        }
    }))
    .into_iter();
    let Some(target) = targets.next() else { return false };
    let verb = verb.map_or_else(|| if name == "mutation" { "POST".into() } else { "GET".into() }, |verb: Text| verb.to_uppercase().into());
    sources.push(ds(DataSource {
        endpoint: Some(strip_quotes(endpoint).into()),
        target_alternatives: targets.collect(),
        order: vec![("targetAlternatives", "endpoint")],
        ..request(index, call, verb, Some(target))
    }));
    true
}

/// Whether an object is what the `query` of a slice returns: the request has its row already.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.inRtkQuery@6d2f4b448682
pub fn is_of_slice<'t>(index: &Index<'t>, object: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let is_query = |around: Node<'t>| {
        around.is_one_of(&[k.pair, k.method_definition]) && around.child(f.key).or_else(|| around.child(f.name)).is_some_and(|key| key.text() == "query")
    };
    index.slices().slice && object.around().take(6).any(is_query)
}

/// The names under which the file loads `httpResource` of Angular.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.httpResourceNames@997d752a524e
pub fn resource_names(text: &str) -> LookupSet<&str> {
    if !text.contains("httpResource") {
        return LookupSet::new();
    }
    let loaded = js_regex!(r#"\bimport\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]@angular\/common\/http['"]"#, "g").match_all(text);
    let names = loaded.flat_map(|loaded| loaded.get(1).unwrap_or_default().split(','));
    names.filter_map(|name| Some(js_regex!(r"^\s*httpResource(?:\s+as\s+([\w$]+))?\s*$").exec(name, 0)?.get(1).unwrap_or("httpResource"))).collect()
}

/// `httpResource(() => "/api/clubs")`: a request for the address that the function returns, or that the options have.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.httpResourceCall@b12be28f39e8
pub fn http_resource_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let (k, f) = (kinds(), fields());
    let is_of_kind = |callee: &Node| callee.is(k.member_expression) && matches!(callee.text_of(f.property), Some("text" | "json" | "blob" | "arrayBuffer"));
    let callee = asked.callee.and_then(|callee| if is_of_kind(&callee) { callee.child(f.object) } else { Some(callee) });
    if !is_named(asked) || !callee.is_some_and(|callee| callee.is(k.identifier) && index.request_facts().is_resource(index, callee.text())) {
        return false;
    }
    let mut value = asked.call.child(f.arguments).and_then(|given| given.named_children().find(|given| !given.is(k.comment)));
    if let Some(function) = value.filter(|value| value.is_one_of(&[k.arrow_function, k.function_expression])) {
        value = function.child(f.body);
        if let Some(body) = value.filter(|body| body.is(k.statement_block)) {
            let mut returns = body.named_children().filter(|statement| statement.is(k.return_statement));
            value = returns.next().filter(|_| returns.next().is_none()).and_then(|returned| returned.named_child(0));
        }
    }
    value = value.and_then(|value| value.under(&[k.parenthesized_expression]));
    let mut verb: Text = "get".into();
    if let Some(options) = value.filter(|value| value.is(k.object)) {
        if has_prop(options, "method") {
            let stated = held_literal(index, options, "method").map(|verb| verb.to_lowercase()).filter(|verb| is_verb(verb));
            let Some(stated) = stated else { return true };
            verb = stated.into();
        }
        value = object_prop_value(options, "url");
    }
    if let Some(address) = value.and_then(|value| resolve_url_arg(index, value)) {
        sources.push(ds(DataSource { target_alternatives: address.alternatives, ..request(index, asked.call, verb, Some(address.url)) }));
    }
    true
}

/// Whether an object is what such a request is given or returns.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.isHttpResourceOptions@83df53913414
pub fn is_of_resource<'t>(index: &Index<'t>, object: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let wrappers = [k.parenthesized_expression, k.arrow_function, k.return_statement, k.statement_block, k.function_expression];
    let call = object.around().find(|around| !around.is_one_of(&wrappers)).filter(|given| given.is(k.arguments)).and_then(Node::parent);
    let callee = call.and_then(|call| call.child(f.function));
    let head = callee.and_then(|callee| if callee.is(k.member_expression) { callee.child(f.object) } else { Some(callee) });
    head.is_some_and(|head| head.is(k.identifier) && index.request_facts().is_resource(index, head.text()))
}

/// The verb by which tRPC sends what a method of its client asks for.
///
// port: src/extractors/plugins/javascript/data-sources.ts#TRPC_CLIENT_VERBS@157ca389c700
#[rustfmt::skip]
fn trpc_verb(method: &str) -> Option<&'static str> {
    match method {
        "query" | "useQuery" | "useSuspenseQuery" | "useInfiniteQuery" | "useSuspenseInfiniteQuery" | "queryOptions" | "infiniteQueryOptions"
            | "fetch" | "prefetch" | "fetchInfinite" | "prefetchInfinite" | "ensureData" => Some("GET"),
        "mutate" | "mutateAsync" | "useMutation" | "mutationOptions" => Some("POST"),
        _ => None,
    }
}

/// tRPC: `trpc.club.byId.useQuery(…)` asks for the path of the procedure.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn trpc_call<'t>(index: &Index<'t>, asked: &Asked<'t>, sources: &mut Vec<DataSource<'t>>) -> bool {
    let Some(verb) = asked.name.as_deref().and_then(trpc_verb).filter(|_| index.request_facts().said(index).trpc) else { return false };
    let Some(chain) = asked.callee.and_then(|callee| plain_chain(index, callee)) else { return false };
    if !js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){2,}$").test(&*chain) {
        return false;
    }
    let parts: Vec<&str> = chain.split('.').collect();
    // The server declares one so: `t.procedure.query(…)`.
    if parts.iter().any(|part| js_regex!(r"^(?:procedure|\w+Procedure)$").test(*part)) {
        return true;
    }
    let path = &parts[1..parts.len() - 1];
    let path = path.strip_prefix(&["client"]).unwrap_or(path);
    if parts[0] == "this" || path.is_empty() {
        return false;
    }
    sources.push(ds(request(index, asked.call, verb.into(), Some(format!("/trpc/{}", path.join(".")).into()))));
    true
}
