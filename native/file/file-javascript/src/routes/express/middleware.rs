//! What stands before a handler: who it lets through, what it reads, and by which names it is called.

use file_core::docs::one_spaced;
use file_core::Guard;
use file_tree::Node;
use js_regex::js_regex;
use model::without_space;

use crate::records::Text;
use crate::routes::verb_shapes::is_function_value;
use crate::shared::node_helpers::{given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// Whether a name is that of something that guards, and does not read, log or validate.
///
// port: src/extractors/plugins/javascript/routes/express.ts#AUTH_IDIOM@0e695fae8d7d
pub(super) fn is_named_guard(name: &str) -> bool {
    js_regex!(r"auth|guard|protect|permission|permit|role|admin|jwt|session|login|verify|ensure|require|isLogged|allow", "i").test(name)
}

/// What something before a handler says of who may call it. Nothing for one that is no guard: `express.json()`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#guardFromMiddleware@338b672dadd7
// port: src/extractors/plugins/javascript/routes/express.ts#ROLE_CALLEE@d3091ff66b21
// port: src/extractors/plugins/javascript/routes/express.ts#collapse@fdc780b7d7fc
pub fn guard_of(given: Node) -> Option<Guard> {
    let (k, f) = (kinds(), fields());
    let guard = || Guard::of(one_spaced(given.text()));
    if given.is_one_of(&[k.identifier, k.member_expression]) {
        let guard = guard();
        return is_named_guard(&guard.text).then(|| Guard { policies: vec![guard.text.clone()], ..guard });
    }
    if !given.is(k.call_expression) {
        return None;
    }
    let callee = given.text_of(f.function).unwrap_or_default();
    if is_authenticate(callee) {
        let schemes = texts_of(given);
        let policies = if schemes.is_empty() { vec![callee.to_string()] } else { Vec::new() };
        return Some(Guard { schemes, policies, ..guard() });
    }
    if !is_named_guard(callee) {
        return None;
    }
    let roles = if js_regex!(r"role|authorize|permit", "i").test(callee) { texts_of(given) } else { Vec::new() };
    let policies = if roles.is_empty() { vec![callee.to_string()] } else { Vec::new() };
    Some(Guard { roles, policies, ..guard() })
}

/// `passport.authenticate('jwt')`: its texts are the ways of signing in.
pub fn is_authenticate(callee: &str) -> bool {
    js_regex!(r"(^|\.)authenticate$").test(callee)
}

/// The texts that a call is given. None where it is given something else too, but for an object with options.
///
// port: src/extractors/plugins/javascript/routes/express.ts#stringArgs@95c60e3995e4
fn texts_of(call: Node) -> Vec<String> {
    let k = kinds();
    let mut texts = Vec::new();
    for text in given(call).filter(|given| !given.is(k.object)) {
        if !text.is_one_of(&[k.string, k.template_string]) {
            return Vec::new();
        }
        texts.push(strip_quotes(text.text()).to_string());
    }
    texts
}

/// The fields of a form that multer takes: `upload.single('crest')`, `upload.fields([{ name: 'crest' }])`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#formFieldsFromMiddleware@3eca2af92d47
pub(super) fn form_fields<'t>(given: Node<'t>) -> Vec<&'t str> {
    let (k, f) = (kinds(), fields());
    if !given.is(k.call_expression) {
        return Vec::new();
    }
    let method = given.child_of(f.function, k.member_expression).and_then(|callee| callee.text_of(f.property));
    match (method, given.child(f.arguments)) {
        (Some("single" | "array"), Some(arguments)) => {
            arguments.named_child(0).filter(|first| first.is(k.string)).map(|first| strip_quotes(first.text())).into_iter().collect()
        }
        (Some("fields"), Some(_)) => js_regex!(r#"name\s*:\s*(['"`])([^'"`]+)\1"#, "g").match_all(given.text()).filter_map(|field| field.get(2)).collect(),
        _ => Vec::new(),
    }
}

/// Whether a call makes a guard or a filter: `passport.authenticate('jwt')`, `rateLimit()`. That is never a handler.
///
// port: src/extractors/plugins/javascript/routes/express.ts#isFilterCall@cd97d2546b81
pub(super) fn is_filter_call(call: Node) -> bool {
    guard_of(call).is_some() || is_filter(call.text_of(fields().function).unwrap_or_default())
}

/// Whether the name of something says that it filters.
pub(super) fn is_filter(text: &str) -> bool {
    Guard::of(one_spaced(text)).kind.is_some()
}

/// Whether a call is given calls that make guards and filters, and nothing that a route can run: `withMiddleware(validate(club))`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#wrapsOnlyFilterCalls@1fca0c20892c
// port: src/extractors/plugins/javascript/routes/express.ts#handsOnAHandler@54a104431536
pub(super) fn wraps_only_filters(call: Node) -> bool {
    let k = kinds();
    let is_handler = |given: Node| {
        given.is_one_of(&[k.identifier, k.member_expression]) || is_function_value(given) || (given.is(k.call_expression) && !is_filter_call(given))
    };
    given(call).any(|given| given.is(k.call_expression)) && !given(call).any(is_handler)
}

/// The names by which what stands before a handler is called: `loadClub`, `auth.requireSession`, and for `limit(10)` what makes
/// it. A function that is written in place has none.
///
// port: src/extractors/plugins/javascript/routes/express.ts#middlewareCalleeNames@373b9a02b844
pub fn named_callees<'t>(nodes: &[Node<'t>]) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let called = nodes.iter().filter_map(|node| if node.is(k.call_expression) { node.child(f.function) } else { Some(*node) });
    called.filter(|called| called.is_one_of(&[k.identifier, k.member_expression])).map(|called| without_space(called.text())).collect()
}

/// What an argument of `use(…)` stands for: that of `compose([authenticate, rateLimit])` one by one, else itself.
///
// port: src/extractors/plugins/javascript/routes/express.ts#composedMiddleware@da12a8f88ec2
pub fn composed_middleware<'t>(argument: Node<'t>) -> Vec<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut parts = Vec::new();
    // The one to be read next is the last.
    let mut open = vec![argument];
    while let Some(node) = open.pop() {
        let is_composed = node.is(k.call_expression) && js_regex!(r"^(?:[\w$]+\.)?compose$").test(node.text_of(f.function).unwrap_or_default());
        if !is_composed {
            parts.push(node);
            continue;
        }
        let given: Vec<Node> = given(node).collect();
        match given[..] {
            [only] if only.is(k.array) => {
                let inner: Vec<Node> = only.named_children().collect();
                open.extend(inner.into_iter().rev());
            }
            _ => open.extend(given.into_iter().rev()),
        }
    }
    parts
}

/// The hooks of Fastify that may turn a request away.
///
// port: src/extractors/plugins/javascript/routes/express.ts#FASTIFY_GUARD_HOOKS@971c3e341764
pub(super) fn is_guard_hook(name: &str) -> bool {
    matches!(name, "onRequest" | "preParsing" | "preValidation" | "preHandler")
}

/// What stands before a handler, with the hooks in the options of Fastify one by one: `{ preHandler: [fn, …] }`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#routeMiddlewareNodes@d436fff55a68
// port: src/extractors/plugins/javascript/routes/express.ts#fastifyRouteOptionHooks@6d18ab55d2bd
pub(super) fn with_option_hooks<'t>(nodes: &[Node<'t>]) -> Vec<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut all = Vec::with_capacity(nodes.len());
    for node in nodes {
        if !node.is(k.object) {
            all.push(*node);
            continue;
        }
        for pair in node.named_children().filter(|pair| pair.is(k.pair)) {
            let Some(value) = pair.child(f.value).filter(|_| is_guard_hook(strip_quotes(pair.text_of(f.key).unwrap_or_default()))) else { continue };
            let is_hook = |hook: &Node| hook.is_one_of(&[k.identifier, k.member_expression, k.call_expression]);
            if value.is(k.array) {
                all.extend(value.named_children().filter(is_hook));
            } else {
                all.extend(Some(value).filter(is_hook));
            }
        }
    }
    all
}

/// The router in `clubs.routes()` and `clubs.middleware()`, by which Koa mounts it.
///
// port: src/extractors/plugins/javascript/routes/express.ts#routerOfMiddleware@807a987a1479
pub(super) fn router_of(given: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    if !given.is(k.call_expression) || given.child(f.arguments).is_some_and(|arguments| arguments.named_child(0).is_some()) {
        return None;
    }
    let callee = given.child_of(f.function, k.member_expression)?;
    matches!(callee.text_of(f.property), Some("routes" | "middleware")).then(|| callee.child_of(f.object, k.identifier))?
}
