//! The routes that a file declares, in the order in which each kind of them is looked for (`routes/index.ts`).

pub mod adonis;
pub mod angularjs;
pub mod astro_middleware;
pub mod azure_functions;
pub mod cdk;
pub mod convex;
pub mod express;
pub mod express_mounted_routers;
pub mod express_router_functions;
pub mod fastify_hapi;
pub mod file_routes;
pub mod graphql_code_first;
pub mod graphql_sdl_inline;
pub mod grpc_server;
pub mod koa_middleware;
pub mod nestjs;
pub mod next_middleware;
pub mod node_http;
pub mod objects;
pub mod options;
pub mod path_helpers;
pub mod placed_routes;
pub mod react_navigation;
pub mod react_router;
pub mod render_mode;
pub mod screen_tables;
pub mod tanstack_router;
pub mod trpc;
pub mod verb_call;
pub mod verb_shapes;
pub mod vue_router;

use js_regex::js_regex;
use model::Writer;

use crate::contract_handlers::contract_members_at;
use crate::index::Index;
use crate::records::{Json, Route, RouteFact};
use crate::shared::static_mounts::static_mount_facts;
use crate::shared::thrift_handlers::thrift_handler_facts;

/// A fact of no owner, whose data is an object.
pub fn fact<'t>(kind: &'static str, line: u32, write: impl FnOnce(&mut Writer)) -> RouteFact<'t> {
    RouteFact { kind, line, data: Json(Writer::text_of(|out| out.object(write))), ..RouteFact::default() }
}

/// The routes of a file, and what it says of those of others.
// port: src/extractors/plugins/javascript/routes/index.ts#javascriptRouteExtractor.extractRoutes@f5976b4ab5f3
pub fn extract_routes<'t>(index: &Index<'t>) -> (Vec<Route<'t>>, Vec<RouteFact<'t>>) {
    let text = index.text;
    let mut facts = Vec::new();
    let [mut express, mut objects, mut react, mut nest, mut vue] = [const { Vec::new() }; 5];
    let [mut tanstack, mut procedures, mut functions, mut screens, mut graphql] = [const { Vec::new() }; 5];

    let may_have_objects = fastify_hapi::may_declare_route_objects(text);
    let may_be_azure = azure_functions::may_declare_azure_functions(text);
    let may_be_trpc = trpc::may_define_trpc(text);
    let may_be_convex = convex::may_define_convex(text);
    let module = convex_module(index, may_be_convex);
    let convex_texts = (may_be_convex && text.contains("httpRouter")).then(|| convex::string_constants(text));
    if may_be_convex {
        facts.extend(convex::convex_exported_builders(text));
    }
    let may_navigate = react_navigation::may_declare_react_navigation(text);
    let may_be_tanstack = text.contains("FileRoute(") || text.contains("createRoute(");
    let may_be_angular_js = angularjs::may_declare_angular_js_routes(text);

    for node in index.tree.nodes() {
        express::visit_express_route(index, node, &mut express);
        if may_have_objects {
            fastify_hapi::visit_route_objects(index, node, &mut objects);
        }
        if may_be_azure {
            azure_functions::visit_azure_function(index, node, &mut objects);
        }
        react_router::visit_react_router_route(index, node, &mut react, &mut facts);
        nestjs::visit_nestjs_route(index, node, &mut nest);
        vue_router::visit_vue_router_route(index, node, &mut vue, &mut facts);
        if may_be_angular_js {
            angularjs::visit_angular_js_route(index, node, &mut vue);
        }
        if may_be_tanstack {
            tanstack_router::visit_tanstack_file_route(index, node, &mut tanstack);
        }
        if may_be_trpc {
            trpc::visit_trpc_router(index, node, &mut procedures, &mut facts);
        }
        if let Some(module) = &module {
            convex::visit_convex_function(index, node, module, &mut functions, &mut facts);
        }
        if let Some(texts) = &convex_texts {
            convex::visit_convex_http_route(index, node, texts, &mut functions);
        }
        if may_navigate {
            react_navigation::visit_react_navigation_screen(index, node, &mut screens);
            react_navigation::visit_static_navigator(index, node, &mut screens);
        }
    }

    if !react.is_empty() {
        react_router::resolve_route_wrappers(index, &mut react);
    }
    if adonis::may_declare_adonis_routes(text) {
        adonis::extract_adonis_chains(index, &mut express);
    }
    express::apply_router_level_guards(index, &mut express, &mut facts);
    path_helpers::collect_path_helper_calls(index, &mut facts);
    express_mounted_routers::collect_mounted_routers(index, &mut facts);
    if fastify_hapi::may_register_plugins(text) {
        let scopes = fastify_hapi::collect_plugin_prefixes(index, &mut objects);
        fastify_hapi::apply_prefix_scopes(&scopes, &mut express);
        fastify_hapi::apply_prefix_scopes(&scopes, &mut objects);
    }
    if js_regex!(r"\bpath\s*:").test(text) || text.contains("Object.entries(") {
        react_router::collect_route_arrays(index, &mut facts);
    }
    screen_tables::collect_screen_tables(index, &mut facts);
    facts_of_nest(index, &nest, &mut facts);
    koa_middleware::collect_koa_app_middleware(index, &mut facts);

    if may_be_tanstack {
        tanstack_router::collect_tanstack_code_routes(index, &mut tanstack);
    }
    cdk::collect_cdk_routes(index, &mut facts);
    facts.extend(static_mount_facts(index));
    if graphql_code_first::may_define_graphql_code(text) {
        graphql_code_first::extract_graphql_code_first(index, &mut graphql);
    }
    graphql.extend(graphql_sdl_inline::extract_inline_sdl_routes(index));
    if node_http::may_dispatch_by_hand(text) {
        node_http::extract_node_http_routes(index, &mut objects);
    }
    let services = grpc_server::extract_grpc_js_services(index);
    facts.extend(thrift_handler_facts(text, &|at| contract_members_at(index, at)));

    let routes = [express, objects, react, nest, vue, tanstack, procedures, functions, screens, graphql, services];
    (routes.into_iter().flatten().collect(), facts)
}

/// A module of Convex names the server that is generated for it, or takes what builds its functions from a file beside it.
fn convex_module<'t>(index: &Index<'t>, defines: bool) -> Option<convex::ConvexModule<'t>> {
    let text = index.text;
    let is_beside = || js_regex!(r"(?:^|\/)convex\/").test(index.file.path) && js_regex!(r#"\bimport\b[^;]*from\s*["']\.{1,2}\/"#).test(text);
    let path = convex::convex_module_path(index.file.path, text).filter(|_| defines || is_beside())?;
    Some(convex::ConvexModule { path, custom: convex::convex_custom_builders(text), imported: convex::relative_import_names(text) })
}

/// What guards the routes of NestJS from another file, and what wraps them all.
fn facts_of_nest<'t>(index: &Index<'t>, routes: &[Route<'t>], facts: &mut Vec<RouteFact<'t>>) {
    let text = index.text;
    if js_regex!(r"\bextends\b|@UseGuards\b").test(text) && (!routes.is_empty() || js_regex!(r"@(?:UseGuards|Roles|Public)\b").test(text)) {
        nestjs::collect_nest_class_guards(index, routes, facts);
    }
    if !routes.is_empty() || text.contains("@Controller") && js_regex!(r"\bextends\b").test(text) {
        nestjs::collect_nest_inherited_routes(index, routes, facts);
    }
    if js_regex!(r"\buseGlobalGuards\b").test(text) {
        nestjs::collect_nest_global_guards(index, facts);
    }
    if js_regex!(r"\bAPP_GUARD\b").test(text) {
        nestjs::collect_nest_app_guards(index, facts);
    }
    if js_regex!(r"\buseGlobalInterceptors\b").test(text) {
        nestjs::collect_nest_global_interceptors(index, facts);
    }
    if js_regex!(r"\bAPP_INTERCEPTOR\b").test(text) {
        nestjs::collect_nest_app_interceptors(index, facts);
    }
}
