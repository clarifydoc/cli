//! The procedures of tRPC, as the requests that its link makes for them.
//!
//! `export const club = router({ byId: publicProcedure.input(id).query(({ input }) => …), sign: protectedProcedure.mutation(…) })`
//! serves `GET /trpc/byId` and `POST /trpc/sign`. A plain object of procedures is a router too, and one inside another gives
//! the path one key more. A router that stands in another by its name is a fact: the project puts the keys that lead to it before
//! its paths. A procedure that is built on more than the plain one names that as what stands before it.

use file_tree::Node;
use js_regex::js_regex;
use model::{without_space, Writer};

use super::convex::any_key;
use super::objects::pairs;
use crate::index::Index;
use crate::records::{Json, RequestParam, Route, RouteFact, Text};
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::is_function;
use crate::syntax::{fields, kinds, Steps};

/// Whether the file can have a router: it names tRPC, or it builds procedures.
///
// port: src/extractors/plugins/javascript/routes/trpc.ts#mayDefineTrpc@28b52f1fc14e
pub fn may_define_trpc(text: &str) -> bool {
    js_regex!(r"trpc", "i").test(text) || js_regex!(r"\b\w*[Pp]rocedure\b").test(text)
}

/// What the last call of a chain makes of a procedure.
///
// port: src/extractors/plugins/javascript/routes/trpc.ts#PROCEDURE_VERBS@39fbbe0cca07
fn method_of(verb: &str) -> Option<&'static str> {
    match verb {
        "query" | "subscription" => Some("GET"),
        "mutation" => Some("POST"),
        _ => None,
    }
}

/// `x.input(…).use(…).query(run)`.
struct Procedure<'t> {
    method: &'static str,
    /// What it runs, in its place or by its name.
    handler: Option<Node<'t>>,
    /// The first name of the chain, or the procedure of an instance that it hangs on (`t.protectedProcedure`).
    builder: &'t str,
    /// The schema that it is given by name.
    input: Option<&'t str>,
    /// Whether it is given an object schema in its place.
    has_own_schema: bool,
}

impl<'t> Procedure<'t> {
    // port: src/extractors/plugins/javascript/routes/trpc.ts#procedureOf@e211d1732d90
    fn of(value: Node<'t>) -> Option<Self> {
        let (k, f) = (kinds(), fields());
        let callee = value.child_of(f.function, k.member_expression).filter(|_| value.is(k.call_expression))?;
        let method = method_of(callee.text_of(f.property)?)?;
        let first_argument = |call: Node<'t>| call.child(f.arguments).and_then(|all| all.named_child(0));
        let mut found = Procedure { method, handler: first_argument(value), builder: "", input: None, has_own_schema: false };
        let mut member = None;
        let mut root = callee.child(f.object);
        while let Some(node) = root {
            if node.is(k.member_expression) {
                member = node.text_of(f.property).filter(|name| js_regex!(r"^(?:procedure|\w+Procedure)$").test(*name)).or(member);
                root = node.child(f.object);
            } else if node.is(k.call_expression) {
                let takes = node.child_of(f.function, k.member_expression).is_some_and(|callee| callee.text_of(f.property) == Some("input"));
                match first_argument(node).filter(|_| takes) {
                    Some(schema) if schema.is(k.identifier) => found.input = Some(schema.text()),
                    // Only an object has fields to tell apart.
                    Some(schema) if schema.is(k.call_expression) && js_regex!(r"^\w+\s*\.\s*object\s*\(").test(schema.text()) => found.has_own_schema = true,
                    _ => {}
                }
                root = node.child(f.function);
            } else {
                break;
            }
        }
        found.builder = member.or_else(|| root.filter(|root| root.is(k.identifier)).map(Node::text)).unwrap_or_default();
        Some(found)
    }

    /// The name of the function that serves it.
    fn handler_name(&self) -> Option<Text<'t>> {
        let named = self.handler.filter(|handler| handler.is_one_of(&[kinds().identifier, kinds().member_expression]))?;
        Some(without_space(named.text()))
    }
}

/// The object of a call that makes a router.
///
// port: src/extractors/plugins/javascript/routes/trpc.ts#routerObject@3207eeb5d9d6
// port: src/extractors/plugins/javascript/routes/trpc.ts#ROUTER_CALLEE_RE@214e37d79773
fn router_object<'t>(node: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = node.child(f.function).filter(|_| node.is(k.call_expression))?;
    js_regex!(r"^(?:[\w$]+\.)?(?:router|createTRPCRouter|createRouter)$").test(callee.text()).then_some(())?;
    node.child(f.arguments)?.named_child(0).filter(|given| given.is(k.object))
}

/// A plain object that has a procedure: `{ … } satisfies TRPCRouterRecord`.
///
// port: src/extractors/plugins/javascript/routes/trpc.ts#routerRecord@5e48b5b50290
fn router_record<'t>(node: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let object = node.under(&[k.satisfies_expression, k.as_expression, k.parenthesized_expression]).filter(|object| object.is(k.object))?;
    let mut values = pairs(object).filter_map(|pair| pair.child(f.value));
    values.any(|value| Procedure::of(value).is_some()).then_some(object)
}

/// `const club = router({ … })`.
///
// port: src/extractors/plugins/javascript/routes/trpc.ts#visitTrpcRouter@57a64e9f181e
pub fn visit_trpc_router<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>, facts: &mut Vec<RouteFact<'t>>) {
    let f = fields();
    if !node.is(kinds().variable_declarator) {
        return;
    }
    let object = node.child(f.value).and_then(|value| router_object(value).or_else(|| router_record(value)));
    let Some((object, owner)) = object.zip(node.text_of(f.name).filter(|name| !name.is_empty())) else { return };
    facts.push(RouteFact { kind: "trpc-router", line: index.line(node), owner: Some(owner.into()), data: Json("{}".to_string()) });
    collect(index, object, owner, "", routes, facts);
}

/// The procedures of a router and the routers in it.
///
// port: src/extractors/plugins/javascript/routes/trpc.ts#collectRouter@1bbb263a38c6
// port: src/extractors/plugins/javascript/routes/trpc.ts#TRPC_PREFIX@e1be86c38a19
// port: src/extractors/plugins/javascript/routes/trpc.ts#PLAIN_BUILDERS@ceb9e6fd8f6b
fn collect<'t>(index: &Index<'t>, object: Node<'t>, owner: &'t str, before: &str, routes: &mut Vec<Route<'t>>, facts: &mut Vec<RouteFact<'t>>) {
    let (k, f) = (kinds(), fields());
    for pair in pairs(object) {
        let Some((key, value)) = any_key(pair).filter(|key| !key.is_empty()).zip(pair.child(f.value)) else { continue };
        let key = [before, key].concat();
        if let Some(procedure) = Procedure::of(value) {
            let own_schema = || procedure.has_own_schema.then(|| format!("{owner}.{key}.input").into());
            let input = procedure.input.map(Text::Borrowed).or_else(own_schema);
            let is_plain = matches!(procedure.builder, "" | "publicProcedure" | "procedure" | "baseProcedure");
            routes.push(Route {
                path: ["/trpc/", &key].concat().into(),
                http_method: Some(procedure.method.into()),
                kind: "api",
                handler: procedure.handler_name(),
                calls: procedure.handler.filter(|handler| is_function(*handler)).map_or_else(Vec::new, |handler| collect_call_names(index, handler)),
                middleware: if is_plain { Vec::new() } else { vec![procedure.builder.into()] },
                line: index.line(pair),
                owner: Some(owner.into()),
                params: input.map(|input| RequestParam { name: "input".into(), of: Some(input), binding: Some("body"), inferred: true }).into_iter().collect(),
                ..Route::default()
            });
        } else if let Some(inner) = router_object(value).or_else(|| Some(value).filter(|value| value.is(k.object))) {
            collect(index, inner, owner, &[&key, "."].concat(), routes, facts);
        } else if value.is_one_of(&[k.identifier, k.member_expression]) {
            let data = Writer::text_of(|out| {
                out.object(|out| {
                    out.key("key").text(&key);
                    out.key("router").text(value.text());
                });
            });
            facts.push(RouteFact { kind: "trpc-mount", line: index.line(pair), owner: Some(owner.into()), data: Json(data) });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> (Vec<String>, Vec<String>) {
        with_tree(text, |index| {
            let (mut routes, mut facts) = (Vec::new(), Vec::new());
            for node in index.tree.nodes() {
                visit_trpc_router(index, node, &mut routes, &mut facts);
            }
            let route = |route: &Route| {
                let input = route.params.first().and_then(|param| param.of.as_deref()).unwrap_or("-");
                let method = route.http_method.as_deref().unwrap_or_default();
                format!("{} {method} {} {} [{}] {input}", route.line, route.path, route.handler.as_deref().unwrap_or("-"), route.middleware.join(","))
            };
            let fact = |fact: &RouteFact| format!("{} {} {} {}", fact.line, fact.kind, fact.owner.as_deref().unwrap_or_default(), fact.data.0);
            (routes.iter().map(route).collect(), facts.iter().map(fact).collect())
        })
    }

    #[test]
    fn a_text_names_trpc_or_a_procedure() {
        assert!(may_define_trpc("from '@tRPC/server'") && may_define_trpc("clubProcedure.query()") && may_define_trpc("procedure"));
        assert!(!may_define_trpc("procedures of a club"));
    }

    #[test]
    fn the_procedures_of_a_router_are_routes() {
        let text = "const club = createTRPCRouter({\n byId: publicProcedure.input(ClubId).query(() => 1),\n\
            'sign': protectedProcedure.input(z.object({ a })).use(x).mutation(kit . sign),\n\
            live: t.procedure.input(z.string()).subscription(run),\n own: t.clubProcedure.query(),\n\
            odd: make().query(1), none: clubs.list(), [`x`]: a.query(b) });";
        let (routes, facts) = read(text);
        assert_eq!(
            routes,
            [
                "2 GET /trpc/byId - [] ClubId",
                "3 POST /trpc/sign kit.sign [protectedProcedure] club.sign.input",
                "4 GET /trpc/live run [] -",
                "5 GET /trpc/own - [clubProcedure] -",
                "6 GET /trpc/odd - [make] -",
                "6 GET /trpc/[`x`] b [a] -",
            ]
        );
        assert_eq!(facts, ["1 trpc-router club {}"]);
    }

    #[test]
    fn routers_stand_in_routers() {
        let text = "const app = t.router({ club: clubRouter, kit: x.kit, deep: router({ a: procedure.query(f), b: { c: procedure.mutation(g) } }),\n z: router(y) });\n\
            const record = ({ list: procedure.input(z.object({})).query(f) } satisfies TRPCRouterRecord);\nconst none = { a: 1 };\nclub = router({ a: procedure.query(f) });";
        let (routes, facts) = read(text);
        assert_eq!(routes, ["1 GET /trpc/deep.a f [] -", "1 POST /trpc/deep.b.c g [] -", "3 GET /trpc/list f [] record.list.input"]);
        assert_eq!(
            facts,
            [
                "1 trpc-router app {}",
                r#"1 trpc-mount app {"key":"club","router":"clubRouter"}"#,
                r#"1 trpc-mount app {"key":"kit","router":"x.kit"}"#,
                "3 trpc-router record {}",
            ]
        );
    }
}
