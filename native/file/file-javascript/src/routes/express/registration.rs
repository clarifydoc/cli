//! One call that registers a route: `app.get("/clubs", requireCoach, listClubs)`.

use file_core::docs::one_spaced;
use file_tree::Node;
use js_regex::js_regex;

use super::chains::{hono_chain, router_chain, RouterChain};
use super::middleware::{form_fields, guard_of, is_filter_call, named_callees, router_of, with_option_hooks, wraps_only_filters};
use super::paths::{join_prefix, path_of_name, written_paths};
use super::{is_held_from_import, is_typed_router, path_parameters, receiver_name, small, Met, PathParameter, Registered};
use crate::imports_exports::source_of_require;
use crate::index::Index;
use crate::records::{Param, RequestParam, Route, Text};
use crate::request_access::scan_request_access;
use crate::responses::responses_of;
use crate::routes::path_helpers::enclosing_function;
use crate::routes::verb_shapes::{is_client_shaped, is_function_value, is_no_router_or_client};
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::{given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// The method of a verb, nothing for one that registers no route. Behind `use` stands what is done for every method.
///
// port: src/extractors/routes/base.ts#HTTP_METHODS@cadd4c3ec42f
pub fn method_of(verb: &str) -> Option<&'static str> {
    Some(match verb {
        "get" => "GET",
        "post" => "POST",
        "put" => "PUT",
        "patch" => "PATCH",
        "delete" => "DELETE",
        "all" => "ALL",
        "use" => "USE",
        "head" => "HEAD",
        "options" => "OPTIONS",
        _ => return None,
    })
}

/// Hands over the routes of a call, one for each of its paths.
pub(super) fn read<'t>(index: &Index<'t>, call: Node<'t>, routes: &mut dyn FnMut(Registered<'t>)) {
    let (k, f) = (kinds(), fields());
    let Some(member) = call.child_of(f.function, k.member_expression) else { return };
    let Some(written_verb) = member.text_of(f.property).map(small) else { return };
    // Hono mounts with `app.route("/clubs", clubs)`.
    let verb = if written_verb == "route" && *index.is_hono() { "use" } else { &*written_verb };
    let (Some(method), Some(arguments)) = (method_of(verb), call.child(f.arguments)) else { return };
    let is_use = method == "USE";

    let object = member.child(f.object);
    let is_chained = object.is_some_and(|object| object.is_one_of(&[k.call_expression, k.new_expression]));
    let chain = if is_chained && *index.is_hono() { hono_chain(call) } else { None };
    let through_router = if written_verb == "use" && chain.is_none() { router_chain(call) } else { RouterChain::None };
    let receiver = match (&chain, &through_router) {
        (Some(chain), _) => chain.receiver.clone(),
        (None, RouterChain::Of(name)) => Some(name.clone()),
        _ => receiver_name(member),
    };
    if receiver.as_deref().is_some_and(is_no_router_or_client) {
        return;
    }
    // The first sign is the parenthesis.
    let Some(first) = arguments.children().nth(1) else { return };
    let given: Vec<Node> = arguments.named_children().collect();

    let path_parameter = if !is_use && first.is(k.identifier) { path_parameter(index, call, first, object) } else { None };
    let named_path = if is_use { None } else { path_of_name(first, path_parameter.is_some()) };
    let is_constant = named_path.is_some();
    // `Router().use(clubs)`: a router without a path stands where its chain does.
    let is_whole_router = !matches!(through_router, RouterChain::None) && given.len() == 1 && first.is(k.identifier);
    let paths = if is_whole_router { vec!["".into()] } else { named_path.map_or_else(|| written_paths(first, is_use), |path| vec![path.into()]) };
    if paths.is_empty() {
        return;
    }

    let behind = &given[if is_whole_router { 0 } else { 1 }..];
    let Some(Handled { handler, function, is_made, middleware, module }) = handler_of(behind, *given.last().unwrap_or(&first), is_use) else { return };
    let object_name = object.filter(|object| object.is(k.identifier)).map(Node::text);
    let around = enclosing_function(index, call);
    let used = with_option_hooks(&middleware);
    let steps: Vec<Node> = used.iter().copied().filter(|node| node.is_one_of(&[k.identifier, k.member_expression, k.call_expression])).collect();
    let fields_of_form: Vec<&str> = steps.iter().flat_map(|step| form_fields(*step)).collect();
    let schema = middleware.iter().filter_map(|node| validated_body(*node)).find(|schema| !schema.is_empty()).or_else(|| function.and_then(parsed_body));

    let needs_router = is_constant || is_made;
    let is_plain = !needs_router && !is_use && chain.is_none() && matches!(through_router, RouterChain::None);
    let mut met = Met {
        receiver,
        guards: steps.iter().filter_map(|step| guard_of(*step)).collect(),
        needs_router,
        client_shaped: is_plain && is_client_shaped(index, object, call),
        router_known: needs_router && object_name.is_some_and(|name| is_typed_router(index, call, name) || is_held_from_import(index, call, name)),
        path_parameter,
        call: Some(call.index()),
        ..Met::default()
    };
    let mut route = Route {
        http_method: (!is_use).then(|| method.into()),
        kind: "api",
        handler,
        calls: function.map(|function| collect_call_names(index, function)).unwrap_or_default(),
        middleware: steps.iter().map(|step| one_spaced(step.text())).collect(),
        line: index.line(call),
        handler_end_line: function.map(|function| index.end_line(function)),
        responses: function.map(|function| responses_of(index, &handler_parameters(function), function.child(f.body))).unwrap_or_default(),
        ..Route::default()
    };
    if let Some(around) = around {
        // The router is one that the function is given: its calls say where the route stands.
        if !is_use && object_name.is_some_and(|name| around.has_parameter(name)) {
            route.owner = Some(["fn:", around.name].concat().into());
        }
        route.declared_in = Some(around.name.into());
        met.set("declaredIn");
    }
    if is_use {
        route.mount = true;
        met.set("mount");
    } else if route.owner.is_some() {
        met.set("owner");
    }
    route.middleware_calls = named_callees(&used);
    if !route.middleware_calls.is_empty() {
        met.set("middlewareCalls");
    }
    if module.is_some() {
        route.mount_module = module.map(Text::Borrowed);
        met.set("mountModule");
    }
    for path in paths {
        let prefix = chain.as_ref().map(|chain| &*chain.prefix).filter(|prefix| !prefix.is_empty());
        let path = prefix.map_or(path.clone(), |prefix| join_prefix(prefix, &path).into());
        let params = function.map(|function| inline_handler_params(&path, function, &fields_of_form)).unwrap_or_default();
        met.params = with_schema(params, schema, &path);
        met.written_path = Some(path.clone());
        routes(Registered { route: Route { path, ..route.clone() }, met: met.clone() });
    }
}

/// Where the path is a parameter of the function around the call.
fn path_parameter<'t>(index: &Index<'t>, call: Node<'t>, path: Node<'t>, object: Option<Node<'t>>) -> Option<PathParameter<'t>> {
    let around = enclosing_function(index, call)?;
    let at = around.parameters.iter().position(|parameter| parameter == path.text())?;
    let has_router = object.is_some_and(|object| object.is(kinds().identifier) && around.has_parameter(object.text()));
    Some(PathParameter { function: around.name, at, has_router })
}

/// What stands behind the path of a route.
struct Handled<'t> {
    handler: Option<Text<'t>>,
    /// The handler that is written in place.
    function: Option<Node<'t>>,
    /// The handler is what a call returns.
    is_made: bool,
    middleware: Vec<Node<'t>>,
    /// The module of a router that is loaded where it is mounted.
    module: Option<&'t str>,
}

/// The last argument is the handler, and before it stands what is done first. Nothing where there is no handler: a request has
/// an address and what it sends.
fn handler_of<'t>(behind: &[Node<'t>], last: Node<'t>, is_use: bool) -> Option<Handled<'t>> {
    let (k, f) = (kinds(), fields());
    let mut rest: Vec<Node> = Vec::with_capacity(behind.len());
    for given in behind {
        if given.is(k.array) {
            rest.extend(given.named_children());
        } else {
            rest.push(*given);
        }
    }
    if let Some(action) = adonis_action(last) {
        rest.truncate(rest.len().saturating_sub(if last.is(k.array) { 2 } else { 1 }));
        return Some(Handled { handler: Some(action.into()), function: None, is_made: false, middleware: rest, module: None });
    }
    let mut last = rest.pop()?;
    last = unwrap_handler(last).unwrap_or(last);
    if is_use {
        last = router_of(last).unwrap_or(last);
    }
    let module = if is_use { source_of_require(last) } else { None };
    let mut handled = Handled { handler: None, function: None, is_made: false, middleware: rest, module };
    if is_function_value(last) {
        handled.function = Some(last);
    } else if last.is_one_of(&[k.identifier, k.member_expression]) || module.is_some() {
        handled.handler = Some(last.text().into());
    } else if last.is(k.call_expression) && !is_use {
        // It is named by what makes it. A guard that is made is none.
        let made_by = last.child(f.function).filter(|callee| callee.is_one_of(&[k.identifier, k.member_expression]))?;
        if is_filter_call(last) || wraps_only_filters(last) {
            return None;
        }
        handled.handler = Some(made_by.text().into());
        handled.is_made = true;
    } else {
        return None;
    }
    Some(handled)
}

/// The function in a call that wraps it: `asyncHandler(async (req, res) => …)`, or its name where the wrapper is named like one:
/// `wrap(getUsers)`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#unwrapHandler@9b706bf6c4b8
// port: src/extractors/plugins/javascript/routes/express.ts#HANDLER_WRAPPER@654bf83ce1d3
fn unwrap_handler<'t>(mut node: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    loop {
        if !node.is(k.call_expression) {
            return None;
        }
        let callee = node.child(f.function);
        let name = callee.and_then(|callee| if callee.is(k.member_expression) { callee.text_of(f.property) } else { Some(callee.text()) });
        let mut given = given(node).filter(|given| !given.is(k.comment));
        let inner = given.next().filter(|_| given.next().is_none())?;
        let is_wrapper = |name: &str| js_regex!(r"handler|wrap|async|catch|safe|try|controller|route", "i").test(name);
        if is_function_value(inner) || (inner.is_one_of(&[k.identifier, k.member_expression]) && name.is_some_and(is_wrapper)) {
            return Some(inner);
        }
        node = inner;
    }
}

/// The action of a controller of AdonisJS: `[ClubsController, 'index']` or `'#controllers/clubs_controller.index'`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#adonisAction@af76f9cc5bd2
fn adonis_action(given: Node) -> Option<String> {
    let k = kinds();
    if given.is(k.array) {
        let mut parts = given.named_children();
        let (controller, action) = (parts.next()?, parts.next()?);
        let is_action = parts.next().is_none() && controller.is_one_of(&[k.identifier, k.member_expression]) && action.is(k.string);
        return is_action.then(|| [controller.text().rsplit('.').next().unwrap_or_default(), ".", strip_quotes(action.text())].concat());
    }
    if !given.is(k.string) {
        return None;
    }
    let action = js_regex!(r"^(?:.*\/)?([A-Za-z0-9_]*[Cc]ontroller[A-Za-z0-9_]*)\.([A-Za-z_$][\w$]*)$").exec(strip_quotes(given.text()), 0)?;
    let (name, action) = (action.get(1)?, action.get(2)?);
    if name.starts_with(|first: char| first.is_ascii_uppercase()) && !name.contains('_') {
        return Some([name, ".", action].concat());
    }
    let mut class = String::new();
    for word in name.split('_') {
        let (first, rest) = word.split_at(word.len().min(1));
        class.push_str(&first.to_ascii_uppercase());
        class.push_str(rest);
    }
    Some([&class, ".", action].concat())
}

/// The parameter of the request in a handler: the first one, where it is a name.
///
// port: src/extractors/plugins/javascript/routes/express.ts#requestParamName@79c7c27d3842
fn request_parameter<'t>(function: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let given = match function.child(f.parameters) {
        Some(list) => list.named_child(0).and_then(|first| if first.is(k.identifier) { Some(first) } else { first.child(f.pattern) }),
        None => function.child(f.parameter),
    };
    given.filter(|name| name.is(k.identifier)).map(Node::text)
}

/// The names of the parameters of a handler. One that is taken apart has none.
///
// port: src/extractors/plugins/javascript/routes/express.ts#handlerParamNames@1ecb5837c8ec
pub fn handler_parameters<'t>(function: Node<'t>) -> Vec<Param<'t>> {
    let (k, f) = (kinds(), fields());
    let given: Vec<Node> = match function.child(f.parameters) {
        Some(list) => list.named_children().collect(),
        None => function.child(f.parameter).into_iter().collect(),
    };
    let names = given.into_iter().map(|given| if given.is(k.identifier) { Some(given) } else { given.child_of(f.pattern, k.identifier) });
    names.map(|name| Param { name: name.map_or("", Node::text).into(), ..Param::default() }).collect()
}

/// What a handler takes that is written in place: the parts of its path, what it reads of the request, and the fields of a form.
/// Nothing declares them, so all of it is inferred.
///
// port: src/extractors/plugins/javascript/routes/express.ts#inlineHandlerParams@8f7720774e2b
pub fn inline_handler_params<'t>(path: &str, function: Node<'t>, form: &[&'t str]) -> Vec<RequestParam<'t>> {
    let read = request_parameter(function).map(|request| scan_request_access(function.text(), request)).unwrap_or_default();
    let of_form = form.iter().map(|name| RequestParam { name: (*name).into(), binding: Some("form"), ..RequestParam::default() });
    let mut params: Vec<RequestParam> = Vec::new();
    for param in path_parameters(path).into_iter().chain(read).chain(of_form) {
        if !params.iter().any(|known| known.binding == param.binding && known.name == param.name) {
            params.push(RequestParam { inferred: true, ..param });
        }
    }
    params
}

/// The schema that the body is validated with gives it a type.
fn with_schema<'t>(params: Vec<RequestParam<'t>>, schema: Option<&'t str>, path: &str) -> Vec<RequestParam<'t>> {
    let Some(schema) = schema else { return params };
    let others = if params.is_empty() { path_parameters(path) } else { params };
    let body = RequestParam { name: "body".into(), of: Some(schema.into()), binding: Some("body"), inferred: true };
    let others = others.into_iter().filter(|param| !(param.binding == Some("body") && param.name == "body"));
    std::iter::once(body).chain(others).collect()
}

/// The schema with which something before the handler validates the body: `validate(createClub)`, `zValidator("json", club)`,
/// `validateRequest({ body: club })`, and in the options of Fastify `{ schema: { body: club } }`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#validatedBody@f15e223e859b
// port: src/extractors/plugins/javascript/routes/express.ts#VALIDATOR_RE@80927002813e
// port: src/extractors/plugins/javascript/routes/express.ts#BODY_PARTS@991c57f7864c
pub fn validated_body<'t>(validator: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let pairs = |object: Node<'t>| object.named_children().filter(|pair| pair.is(k.pair));
    if validator.is(k.object) {
        let schemas = pairs(validator).filter(|pair| pair.text_of(f.key) == Some("schema")).filter_map(|pair| pair.child_of(f.value, k.object));
        let mut bodies = schemas.flat_map(pairs).filter(|pair| pair.text_of(f.key) == Some("body"));
        return bodies.find_map(|pair| pair.child_of(f.value, k.identifier)).map(Node::text);
    }
    if !validator.is(k.call_expression) {
        return None;
    }
    let callee = validator.text_of(f.function).unwrap_or_default();
    let mut arguments = given(validator);
    let (first, second) = (arguments.next()?, arguments.next());
    let only = first.is(k.identifier) && second.is_none();
    if only && callee.ends_with(".body") && js_regex!(r"valid", "i").test(callee) {
        return Some(first.text());
    }
    if !js_regex!(r"valid|zod|schema|celebrate", "i").test(callee.rsplit('.').next().unwrap_or_default()) {
        return None;
    }
    if only {
        return Some(first.text());
    }
    if first.is(k.string) && matches!(strip_quotes(first.text()), "json" | "form" | "body") {
        return second.filter(|second| second.is(k.identifier)).map(Node::text);
    }
    if !first.is(k.object) {
        return None;
    }
    let mut bodies = pairs(first).filter(|pair| matches!(pair.text_of(f.key), Some("body" | "[Segments.BODY]")));
    bodies.find_map(|pair| pair.child_of(f.value, k.identifier)).map(Node::text)
}

/// The schema with which a handler reads the body itself: `club.parse(req.body)`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#parsedBody@ba8c28873620
fn parsed_body<'t>(function: Node<'t>) -> Option<&'t str> {
    let parsed = js_regex!(
        r"\b([A-Za-z_$][\w$]*)\.(?:parse|safeParse|parseAsync|safeParseAsync|validate|validateAsync)\(\s*(?:await\s+)?(?:req|request|ctx\.request|c\.req)\.(?:body\b|json\(\s*\))"
    );
    parsed.first_group(function.text())
}
