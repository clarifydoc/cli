//! The routes of axum, actix-web and Rocket (`src/extractors/plugins/rust/routes.ts`).

mod attributes;
mod chains;
mod guards;
mod scopes;
mod told;

use std::rc::Rc;

use file_core::{joined_path, Auth, Guard};
use file_program::{Forms, Route, RouteFact};
use js_regex::js_regex;
use model::trim;

use crate::syntax::closing;
use chains::Reading;

/// The routes that a file registers, read of its lines without comments. What only the project can follow goes to `facts`.
///
// port: src/extractors/plugins/rust/routes.ts#extractRustRoutes@5a3b537d8351
pub fn routes<'t>(forms: &'t Forms<'t>, facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    let mut reading = Reading::new(forms);
    (0..forms.count()).for_each(|row| reading.read_line(row));
    let Reading { found, mut routers, layers, bound, scopes, .. } = reading;
    // A router in a variable that nothing nests is served where its function's is.
    for (router, function) in bound {
        routers.nest(router, "", function);
    }
    if !found.is_empty() || !routers.elsewhere.is_empty() {
        facts.push(routers.fact(forms.kept_text));
    }
    let placed = |Found { mut route, owner, layers: own_layers, own }| {
        let around = routers.around(owner);
        let prefix: String = around.iter().rev().map(|(_, nest)| &*nest.prefix).collect();
        let mut path = route.path.into_owned();
        if !prefix.is_empty() {
            path = joined_path(&prefix, &path);
        }
        let service = route.handler.as_deref().and_then(|handler| scopes.service(handler));
        if let Some(service) = service.filter(|service| !service.prefix.is_empty()) {
            path = joined_path(&service.prefix, &path);
        }
        route.path = path.into();
        let of_routers = around.iter().rev().filter_map(|(router, _)| layers.get(router)).flatten();
        let inherited: Vec<&Guard> = service.iter().flat_map(|service| &service.guards).chain(of_routers).chain(&own_layers).map(|guard| &**guard).collect();
        route.middleware = inherited.iter().copied().chain(own.iter().map(|guard| &**guard)).map(|guard| guard.text.clone().into()).collect();
        let asking = |guard: &&Guard| guard.is_auth();
        route.auth = Auth::of(inherited.iter().copied().filter(asking), own.iter().map(|guard| &**guard).filter(asking)).map(Auth::into_owned);
        route
    };
    found.into_iter().map(placed).collect()
}

/// A route, before it is known where its router is served.
struct Found<'t> {
    route: Route<'t>,
    /// The router that it is added to: a function, or a variable in one (`play#clubs:4`).
    owner: &'t str,
    /// What is laid around it later in its chain.
    layers: Vec<Rc<Guard>>,
    /// What its own handler asks for.
    own: Vec<Rc<Guard>>,
}

/// What stands in the brackets that are opened at a place.
struct Balanced<'t> {
    inside: &'t str,
    /// The place behind the last bracket. Where there is none, the end of the text.
    end: usize,
    is_closed: bool,
}

impl<'t> Balanced<'t> {
    // port: src/extractors/plugins/rust/routes.ts#balanced@742b4b96c7b1
    fn of(text: &'t str, open: usize) -> Self {
        match closing(text, open) {
            Some(close) => Balanced { inside: &text[open + 1..close], end: close + 1, is_closed: true },
            None => Balanced { inside: &text[open + 1..], end: text.len(), is_closed: false },
        }
    }
}

/// Whether the next line that is not blank goes on with a chain: `.route(…)`.
///
// port: src/extractors/plugins/rust/routes.ts#nextLineContinues@3fdd66c02811
fn goes_on(forms: &Forms, row: usize) -> bool {
    forms.kept_from(row + 1).find(|line| !trim(line).is_empty()).is_some_and(|line| js_regex!(r"^\s*\.").test(line))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    /// The routes of a text, each as a line: method, path, handler, what is laid around it and what asks who calls.
    fn told(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let mut facts = Vec::new();
            let routes = routes(forms, &mut facts);
            let line = |route: &Route| {
                let around: Vec<&str> = route.middleware.iter().map(|text| &**text).collect();
                let params: Vec<String> = route
                    .params
                    .iter()
                    .map(|param| format!("{}:{}{}", param.name, param.binding.unwrap_or("?"), if param.inferred { "~" } else { "" }))
                    .collect();
                let mut line = format!("{} {} {}", route.method.as_deref().unwrap_or("any"), route.path, route.handler.as_deref().unwrap_or("-"));
                for (sign, texts) in [("|", around.join(", ")), ("(", params.join(", "))] {
                    if !texts.is_empty() {
                        line += &format!(" {sign} {texts}");
                    }
                }
                line + if route.auth.is_some() { " !" } else { "" }
            };
            routes.iter().map(line).collect()
        })
    }

    #[test]
    fn an_attribute_declares_the_routes_of_the_function_below() {
        let text = "#[get(\"/clubs/{id}\")]\n#[instrument]\n// a kit\npub async fn club(\n    id: web::Path<u32>,\n    kit: web::Query<Kit>,\n) {}\n#[rocket::post(\"/clubs/<id>/<rest..>?<page>&<all..>\", data = \"<form>\")]\nfn add(id: u32, rest: PathBuf, page: u8, form: Form<Kit>, who: CoachToken) {}\n#[route(\"/any\", method = \"GET\", method = \"put\")]\nfn any() {}\n#[route(\"/none\")]\nlet a;\nfn far() {}";
        let all = [
            "GET /clubs/{id} club ( id:route, kit:query",
            "POST /clubs/{id}/{rest} add | CoachToken ( id:route~, rest:route~, page:query, form:form, who:services~ !",
            "GET /any any",
            "PUT /any any",
            "any /none -",
        ];
        assert_eq!(told(text), all);
        assert_eq!(told("// #[get(\"/a\")]\nfn a() {}\n#[get(\"\")]\nfn b() {}\n#[getter(\"/c\")]\nfn c() {}"), [""; 0]);
    }

    #[test]
    fn a_function_can_stand_behind_its_attribute() {
        let text = "#[get(\"/kits/<id>\")] pub fn kits(id: u8) -> Json<u8> { 1 }\n#[route(\"/bays\", method = \"PUT\")] #[log] fn bays() {}\nfn drop_club() {}";
        assert_eq!(told(text), ["GET /kits/{id} kits ( id:route~", "PUT /bays bays"]);
    }

    #[test]
    fn a_call_of_route_ends_at_its_bracket() {
        let body = "            let kit = load();\n".repeat(9);
        let text = format!(
            "fn app() {{\n    Router::new()\n        .route(\n            \"/kits\",\n            get(move || async {{\n{body}                client.delete(url)\n            }})\n            .post(kits::r#match),\n        )\n        .route(\"/open\", get(open))\n}}"
        );
        assert_eq!(told(&text), ["GET /kits -", "POST /kits match", "GET /open open"]);
        // Of a call that nothing closes the lines near to it are read.
        let text = format!("fn app() {{\n    Router::new().route(\"/kits\", get(kits)\n{body}    .post(add)");
        assert_eq!(told(&text), ["GET /kits kits"]);
    }

    #[test]
    fn a_block_chooses_a_handler() {
        let text = "fn app() {\n    Router::new()\n        .route(\n            \"/kits\",\n            {\n                #[cfg(feature = \"kits\")]\n                {\n                    get(shop::kits)\n                }\n                #[cfg(not(feature = \"kits\"))]\n                {\n                    get(|| async { client.delete(url) })\n                }\n            },\n        )\n        .route(\"/bays\", { head(|| async {}).fallback(bays) })\n}";
        assert_eq!(told(text), ["GET /kits kits", "HEAD /bays -"]);
    }

    #[test]
    fn a_member_call_in_the_arguments_of_a_route_is_no_method() {
        let text = "fn app() {\n    Router::new()\n        .route(\"/clubs\", post(add).layer(span(|req| req.headers().get(\"id\"), req.get(key))).put(edit))\n        .route(\"/kits\", post(|Path(id): Path<u32>| kits.cached().get(id)))\n        .route(\"/cars\", limited(\"a) get(\", get(cars).post(park)))\n        .route(\"/bays\", guarded(MethodRouter::new().get(bays).layer(x.get(1)).patch(paint)))\n        .route(\"/cups\", MethodRouter::new().get(cups))\n        .route(\"/open\", {\n            let mode = settings.get(name);\n            routing::get(open).delete(shut)\n        })\n}";
        let all = [
            "POST /clubs add",
            "PUT /clubs edit",
            "POST /kits -",
            "GET /cars cars",
            "POST /cars park",
            "GET /bays bays",
            "PATCH /bays paint",
            "GET /cups cups",
            "GET /open open",
            "DELETE /open shut",
        ];
        let found = told(text);
        assert_eq!(found.iter().map(|route| route.split(" | ").next().unwrap_or("")).collect::<Vec<_>>(), all);
    }

    #[test]
    fn a_router_is_served_where_it_is_nested() {
        let text = "fn clubs() -> Router {\n    Router::new()\n        .route(\"/\", get(list).post(handlers::add))\n        .route(\n            \"/:id\",\n            get(club),\n        )\n        .route_layer(from_fn(require_auth))\n        .route(\"/open\", get(open))\n}\nfn app() -> Router {\n    let kits = Router::new().route(\"/kits\", get(kits)).layer(TraceLayer::new());\n    let api = Router::new().nest(\"/clubs\", clubs()).merge(kits);\n    Router::new().nest(\"/api/\", api)\n}";
        let all = [
            "GET /api/clubs list | from_fn(require_auth) !",
            "POST /api/clubs add | from_fn(require_auth) !",
            "GET /api/clubs/:id club | from_fn(require_auth) !",
            "GET /api/clubs/open open",
            "GET /api/kits kits | TraceLayer::new()",
        ];
        assert_eq!(told(text), all);
        // A second variable of the same name is another router, and one that nothing nests is served with its function's.
        let text = "fn table() {\n    let t = Router::new().route(\"/table\", get(table));\n    let t = Router::new().route(\"/\", get(home)).nest(\"/all\", t);\n    t\n}\nfn app() {\n    Router::new().nest(\"/league\", table())\n}";
        assert_eq!(told(text), ["GET /league/all/table table", "GET /league home"]);
    }

    #[test]
    fn a_scope_holds_the_handlers_that_it_registers() {
        let text = "#[get(\"/{id}\")]\nasync fn club() {}\nasync fn kick() {}\nfn main() {\n    App::new()\n        .wrap(Logger::default())\n        .service(\n            web::scope(\"/clubs\")\n                .wrap(HttpAuthentication::bearer(validator))\n                .service(club)\n                .route(\"/kick\", web::post().to(kick)),\n        )\n        .service(web::resource(\"/kits\").route(web::get().to(kits)))\n        .route(\"/open\", web::get().to(open))\n}";
        let all = [
            "GET /clubs/{id} club | Logger::default(), HttpAuthentication::bearer(validator) !",
            "POST /clubs/kick kick | Logger::default(), HttpAuthentication::bearer(validator) !",
            "GET /kits kits | Logger::default()",
            "GET /open open | Logger::default()",
        ];
        assert_eq!(told(text), all);
    }

    #[test]
    fn what_only_the_project_can_follow_is_told() {
        let facts = |text: &str| {
            with_forms(text, |forms| {
                let mut facts = Vec::new();
                routes(forms, &mut facts);
                facts.iter().map(|fact| fact.data.to_string()).collect::<Vec<_>>()
            })
        };
        let nested = facts(
            "use crate::league::routes as league_routes;\nfn app() {\n    Router::new().nest(\"/league\", league_routes())\n        .merge(kits::router())\n}",
        );
        assert_eq!(
            nested,
            [
                r#"{"local":[{"fn":"league_routes","prefix":"/league","owner":"app"}],"calls":[{"prefix":"/league","callee":"league_routes","owner":"app"},{"prefix":"","callee":"kits::router","owner":"app"}],"owners":{},"uses":{"league_routes":"crate::league::routes"}}"#
            ]
        );
        let configured = facts("fn main() {\n    App::new().service(web::scope(\"/api\").configure(clubs::config))\n}");
        assert_eq!(
            configured,
            [
                r#"{"local":[],"calls":[{"prefix":"","callee":"App::new","owner":"main"},{"prefix":"/api","callee":"clubs::config","owner":"main"}],"owners":{},"uses":{}}"#
            ]
        );
        assert_eq!(facts("fn main() { kick(); }"), [""; 0]);
        // A path is cut from its start, also where three colons stand in a macro.
        let odd = facts("pass! {\nuse kits:::home;\n}\nfn app() { Router::new().nest(\"/a\", clubs::all()); }");
        assert_eq!(odd, [r#"{"local":[],"calls":[{"prefix":"/a","callee":"clubs::all","owner":"app"}],"owners":{},"uses":{}}"#]);
    }
}
