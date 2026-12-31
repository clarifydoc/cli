import { describe, it, expect } from "vitest";
import type { RouteFact } from "../../../types/analysis.js";
import { extractRustRoutes, type RustNestFacts } from "./routes.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { extractRustDataSources, normalizeRawStrings } from "./data-sources.js";

/** Rust produced ZERO routes and ZERO data sources before this. */
const lines = (src: string) => src.split("\n");

describe("Rust routes: actix-web / Rocket attribute macros", () => {
  it("extracts verb attributes with the fn below (skipping stacked attrs)", () => {
    const routes = extractRustRoutes(lines(`
#[get("/players/{id}")]
async fn get_player(path: web::Path<u32>) -> impl Responder {
    HttpResponse::Ok()
}

#[post("/players")]
#[tracing::instrument]
async fn create_player(body: web::Json<Player>) -> impl Responder {
    HttpResponse::Created()
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`)).toEqual([
      "GET /players/{id} -> get_player",
      "POST /players -> create_player",
    ]);
  });

  it("takes the fn behind the attribute on its own line, not the next one", () => {
    const routes = extractRustRoutes(lines(`
#[get("/kits/<id>")] pub fn kits(id: u8) -> String { load(id) }
#[route("/bays", method = "PUT")] #[log] fn bays() {}
fn drop_club() {}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`)).toEqual(["GET /kits/{id} -> kits", "PUT /bays -> bays"]);
    expect(routes[0]!.params).toEqual([{ name: "id", type: "u8", binding: "route", inferred: true }]);
  });

  it("binds Rocket's rest of the path to its parameter", () => {
    const [route] = extractRustRoutes(lines('#[get("/kits/<rest..>?<page>")]\nfn kits(rest: PathBuf, page: u8) {}'));
    expect(route!.params!.map((p) => `${p.name}: ${p.binding}`)).toEqual(["rest: route", "page: query"]);
  });

  it("rewrites Rocket <param> segments to {param} and handles #[route(...)]", () => {
    const routes = extractRustRoutes(lines(`
#[get("/hello/<name>/<age>")]
fn hello(name: &str, age: u8) -> String { format!("hi") }

#[route("/multi", method = "GET", method = "POST")]
async fn multi() -> impl Responder { HttpResponse::Ok() }
`));
    expect(routes[0]!.path).toBe("/hello/{name}/{age}");
    const multi = routes.filter((r) => r.path === "/multi");
    expect(multi.map((r) => r.httpMethod).sort()).toEqual(["GET", "POST"]);
    expect(multi[0]!.handler).toBe("multi");
  });
});

describe("Rust routes: axum method routers", () => {
  it("ends a .route( call at its own bracket, and takes no verb out of a handler written in it", () => {
    const body = Array.from({ length: 9 }, () => "            let kit = load();");
    const told = (src: string[]) => extractRustRoutes(src).map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`);
    expect(told([
      "fn app() -> Router {",
      "    Router::new()",
      "        .route(",
      '            "/kits",',
      "            get(move || async {",
      ...body,
      "                client.delete(url).await",
      "            })",
      "            .post(kits::r#match),",
      "        )",
      '        .route("/open", get(open))',
      "}",
    ])).toEqual(["GET /kits -> null", "POST /kits -> match", "GET /open -> open"]);
    // Nothing closes the call: only the lines near it are read.
    expect(told(["fn app() {", '    Router::new().route("/kits", get(kits)', ...body, "    .post(add)"])).toEqual(["GET /kits -> kits"]);
  });

  it("reads the handlers that a block given to .route( chooses between", () => {
    const told = (src: string) => extractRustRoutes(lines(src)).map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`);
    expect(told(`
fn app() -> Router {
    Router::new()
        .route(
            "/kits",
            {
                #[cfg(feature = "kits")]
                {
                    get(shop::kits)
                }
                #[cfg(not(feature = "kits"))]
                {
                    get(|| async { client.delete(url) })
                }
            },
        )
        .route("/bays", { head(|| async {}).fallback(bays) })
}
`)).toEqual(["GET /kits -> kits", "HEAD /bays -> null"]);
  });

  it("takes no member call in the arguments of a route for one of its methods", () => {
    const told = (src: string) => extractRustRoutes(lines(src)).map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`);
    expect(told(`
fn app() -> Router {
    Router::new()
        .route(
            "/clubs",
            post(add_club)
                .layer(TraceLayer::new_for_http().make_span_with(|req: &Request| span(
                    req.headers().get("x-id"),
                    req.extensions().get(key),
                )))
                .put(edit_club),
        )
        .route("/seats", post(add_seat).layer(cache(store.get(key), opts.delete(old))))
        .route("/kits", post(|State(s): State<App>, Path(id): Path<u32>| s.kits().cached().get(id).map(Json)))
        .route("/cars", limited("a) get(", get(cars).post(add_car)))
        .route("/bays", guarded(MethodRouter::new().get(bays).layer(x.get(1)).patch(edit_bay)))
        .route("/cups", MethodRouter::new().get(cups))
        .route("/open", {
            #[cfg(feature = "open")]
            {
                let mode = settings.get(name);
                axum::routing::get(open).delete(shut)
            }
            #[cfg(not(feature = "open"))]
            {
                get(|| async { NOT_FOUND })
            }
        })
}
`)).toEqual([
      "POST /clubs -> add_club", "PUT /clubs -> edit_club", "POST /seats -> add_seat", "POST /kits -> null", "GET /cars -> cars", "POST /cars -> add_car",
      "GET /bays -> bays", "PATCH /bays -> edit_bay", "GET /cups -> cups", "GET /open -> open", "DELETE /open -> shut",
    ]);
  });

  it("tells the nest resolver what a use with lists in lists imports", () => {
    const facts: RouteFact[] = [];
    extractRustRoutes(lines('use crate::{league::{self, clubs::{routes as club_routes, Club}}, kits};\nfn app() -> Router { Router::new().route("/", get(home)) }'), facts);
    expect((facts[0]!.data as RustNestFacts).uses).toEqual({
      league: "crate::league", club_routes: "crate::league::clubs::routes", Club: "crate::league::clubs::Club", kits: "crate::kits",
    });
  });

  it("emits one route per verb in the chain, resolving handler names", () => {
    const routes = extractRustRoutes(lines(`
let app = Router::new()
    .route("/players", get(list_players).post(create_player))
    .route("/players/:id", get(handlers::get_player).delete(delete_player));
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`)).toEqual([
      "GET /players -> list_players",
      "POST /players -> create_player",
      "GET /players/:id -> get_player",
      "DELETE /players/:id -> delete_player",
    ]);
  });
});

describe("Rust routes: axum .nest() prefix resolution", () => {
  it("applies same-file nest prefixes to routes declared in the nested fn, transitively", () => {
    const routes = extractRustRoutes(lines(`
fn ball_routes() -> Router {
    Router::new()
        .route("/", get(list_balls))
        .route("/:id", get(get_ball))
}

fn player_routes() -> Router {
    Router::new()
        .route("/", get(list_players))
        .nest("/balls", ball_routes())
}

pub fn app() -> Router {
    Router::new()
        .route("/health", get(health))
        .nest("/api/players", player_routes())
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual([
      "GET /api/players",
      "GET /api/players/balls",
      "GET /api/players/balls/:id",
      "GET /health",
    ].sort());
  });
});

describe("Rust routes: axum routers bound by let", () => {
  it("keeps each chained .route path on one line, and nests a let router by its name", () => {
    const routes = extractRustRoutes(lines(`
async fn serve() {
    let players = Router::new().route("/:id", get(get_player)).route("/", post(create_player));
    let garage = Router::new().route("/cars", get(list_cars));
    let api = Router::new().nest("/players", players);
    let app = Router::new().nest("/api/v3", api).merge(garage);
    axum::serve(listener, app).await.unwrap();
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`).sort()).toEqual([
      "GET /api/v3/players/:id -> get_player",
      "GET /cars -> list_cars",
      "POST /api/v3/players -> create_player",
    ].sort());
  });

  it("leaves a let router nobody nests under its fn's own prefix, and reads a shadowing let as a new router", () => {
    const routes = extractRustRoutes(lines(`
fn club_routes() -> Router {
    let clubs = Router::new()
        .route("/", get(list_clubs));
    clubs
}

fn league_routes() -> Router {
    let table = Router::new().route("/table", get(league_table));
    let table = Router::new().route("/", get(league_home)).nest("/standings", table);
    table
}

pub fn app() -> Router {
    Router::new()
        .nest("/clubs", club_routes())
        .nest("/league", league_routes())
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} -> ${r.handler}`).sort()).toEqual([
      "GET /clubs -> list_clubs",
      "GET /league -> league_home",
      "GET /league/standings/table -> league_table",
    ].sort());
  });

  it("carries a layer on the chain that nests a let router down to its routes", () => {
    const routes = extractRustRoutes(lines(`
fn app() -> Router {
    let referees = Router::new().route("/", get(list_referees));
    Router::new()
        .nest("/referees", referees)
        .layer(from_fn(require_auth));
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /referees"]);
    expect(routes[0]!.middleware).toEqual(["from_fn(require_auth)"]);
  });

  it("keeps an inline router written on a continuation line inside the let chain it continues", () => {
    const routes = extractRustRoutes(lines(`
fn app() -> Router {
    let api = Router::new()
        .route("/clubs", get(list_clubs))
        .nest("/cups", Router::new().route("/", get(list_cups)))
        .route("/players", get(list_players));
    Router::new().nest("/api", api)
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual([
      "GET /api/clubs",
      "GET /api/cups",
      "GET /api/players",
    ]);
  });

  it("reads a chain that starts at a let router as that router merged: prefix and layers reach it", () => {
    const routes = extractRustRoutes(lines(`
fn api() -> Router {
    let squads = Router::new()
        .route("/squads", get(list_squads));
    let transfers = Router::new().route("/transfers", get(list_transfers));
    let guarded = squads
        .merge(transfers)
        .layer(from_fn(require_auth));
    let open = Router::new().route("/fixtures", get(list_fixtures));
    let app = Router::new().nest("/api", guarded);
    app.merge(open)
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} [${r.middleware.join(",")}]`).sort()).toEqual([
      "GET /api/squads [from_fn(require_auth)]",
      "GET /api/transfers [from_fn(require_auth)]",
      "GET /fixtures []",
    ].sort());
  });

  it("gives a layer on an inline router only to that router's routes", () => {
    const routes = extractRustRoutes(lines(`
fn fixtures_app() -> Router {
    let app = Router::new()
        .route("/fixtures", get(public_fixtures))
        .nest("/admin", Router::new()
            .route("/users", get(admin_users))
            .layer(middleware::from_fn(require_admin)));
    Router::new().nest("/a", app)
}

fn transfers_app() -> Router {
    Router::new()
        .route("/squad", get(squad))
        .merge(Router::new().route("/transfers", get(transfers)).route_layer(middleware::from_fn(require_admin)))
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} [${r.middleware.join(",")}]`).sort()).toEqual([
      "GET /a/admin/users [middleware::from_fn(require_admin)]",
      "GET /a/fixtures []",
      "GET /squad []",
      "GET /transfers [middleware::from_fn(require_admin)]",
    ].sort());
  });

  it("reads a let router named as a call's argument on its own line as part of the open chain", () => {
    const routes = extractRustRoutes(lines(`
fn app() -> Router {
    let players = Router::new().route("/:id", get(get_player));
    Router::new()
        .route("/health", get(health))
        .nest(
            "/players",
            players.clone(),
        )
        .route("/status", get(status))
        .layer(from_fn(require_auth))
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} [${r.middleware.join(",")}]`).sort()).toEqual([
      "GET /health [from_fn(require_auth)]",
      "GET /players/:id [from_fn(require_auth)]",
      "GET /status [from_fn(require_auth)]",
    ]);
  });

  it("layers only the routes a one-line chain adds before the layer", () => {
    const routes = extractRustRoutes(lines(`
fn score_app() -> Router {
    Router::new().route("/score", get(score)).layer(middleware::from_fn(require_auth)).route("/referee", get(referee))
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} [${r.middleware.join(",")}]`)).toEqual([
      "GET /score [middleware::from_fn(require_auth)]",
      "GET /referee []",
    ]);
  });

  it("keeps an inline router written as an argument on its own line inside the let chain", () => {
    const routes = extractRustRoutes(lines(`
fn app() -> Router {
    let api = Router::new()
        .nest(
            "/cups",
            Router::new().route("/", get(list_cups)),
        )
        .route("/clubs", get(list_clubs));
    Router::new().nest("/v4", api)
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual(["GET /v4/clubs", "GET /v4/cups"]);
  });
});

describe("Rust routes: attribute-macro handler params", () => {
  it("reads a list on many lines", () => {
    const more = Array.from({ length: 14 }, (_, n) => `    kit_${n}: web::Data<Kit>, // the ${n}th (of all`).join("\n");
    const code = `#[post("/clubs")]\nasync fn found(\n${more}\n    club: web::Json<Club>,\n) {}\n`;
    const route = extractWithRegex(code, "src/clubs.rs", "rust").routes[0]!;
    expect(route.params?.at(-1)).toEqual({ name: "club", type: "Club", binding: "body" });
    expect(route.params).toHaveLength(15);
  });

  it("binds actix extractors explicitly, with the payload type inside the wrapper", () => {
    const routes = extractRustRoutes(lines(`
#[post("/players/{id}")]
async fn update_player(
    path: web::Path<u32>,
    body: web::Json<UpdatePlayer>,
    query: web::Query<ListParams>,
    form: web::Form<Login>,
    req: HttpRequest,
    state: web::Data<AppState>,
) -> impl Responder {
    HttpResponse::Ok()
}
`));
    expect(routes[0]!.params).toEqual([
      { name: "path", type: "u32", binding: "route" },
      { name: "body", type: "UpdatePlayer", binding: "body" },
      { name: "query", type: "ListParams", binding: "query" },
      { name: "form", type: "Login", binding: "form" },
      { name: "req", type: "HttpRequest", binding: "services", inferred: true },
      { name: "state", type: "web::Data<AppState>", binding: "services", inferred: true },
    ]);
    expect(routes[0]!.auth).toBeUndefined();
  });

  it("reads Rocket path, query and data names and turns a guard-typed param into auth", () => {
    const routes = extractRustRoutes(lines(`
#[get("/balls/<id>?<page>&<limit>")]
fn list(id: u64, page: Option<u32>, limit: Option<u32>, user: AuthUser, cookies: &CookieJar<'_>) -> Json<Vec<Ball>> { todo!() }

#[post("/players", data = "<player>")]
fn create(player: Json<NewPlayer>, admin: AdminUser) -> Status { todo!() }

#[put("/cars/<id>", data = "<car>")]
fn replace(id: u64, car: Car) -> Status { todo!() }
`));
    expect(routes[0]!.path).toBe("/balls/{id}");
    expect(routes[0]!.params).toEqual([
      { name: "id", type: "u64", binding: "route", inferred: true },
      { name: "page", type: "Option<u32>", binding: "query" },
      { name: "limit", type: "Option<u32>", binding: "query" },
      { name: "user", type: "AuthUser", binding: "services", inferred: true },
      { name: "cookies", type: "CookieJar<'_>", binding: "services", inferred: true },
    ]);
    expect(routes[0]!.middleware).toEqual(["AuthUser"]);
    expect(routes[0]!.auth).toEqual({ policies: ["AuthUser"], roles: [], schemes: [], anonymous: false, inherited: false });
    expect(routes[1]!.params).toEqual([
      { name: "player", type: "NewPlayer", binding: "body" },
      { name: "admin", type: "AdminUser", binding: "services", inferred: true },
    ]);
    expect(routes[1]!.auth!.policies).toEqual(["AdminUser"]);
    // `data = "<car>"` names the body even though `Car` carries no wrapper.
    expect(routes[2]!.params).toEqual([
      { name: "id", type: "u64", binding: "route", inferred: true },
      { name: "car", type: "Car", binding: "body" },
    ]);
  });

  it("names a destructured axum-style param after its binding", () => {
    const routes = extractRustRoutes(lines(`
#[get("/players/{id}")]
async fn get_player(Path(id): Path<u64>, Json(payload): Json<CreatePlayer>) -> String { todo!() }
`));
    expect(routes[0]!.params).toEqual([
      { name: "id", type: "u64", binding: "route" },
      { name: "payload", type: "CreatePlayer", binding: "body" },
    ]);
  });
});

describe("Rust routes: axum layers", () => {
  it("applies layer/route_layer to the routes added before them on the chain, not after", () => {
    const routes = extractRustRoutes(lines(`
let app = Router::new()
    .route("/health", get(health))
    .route("/api/cars", get(list_cars).post(create_car))
    .route_layer(middleware::from_fn(auth))
    .route("/public", get(public_page))
    .layer(TraceLayer::new_for_http());
`));
    const byPath = Object.fromEntries(routes.map((r) => [`${r.httpMethod} ${r.path}`, r]));
    expect(byPath["GET /health"]!.middleware).toEqual(["middleware::from_fn(auth)", "TraceLayer::new_for_http()"]);
    expect(byPath["GET /health"]!.auth).toEqual({ policies: ["auth"], roles: [], schemes: [], anonymous: false, inherited: true });
    expect(byPath["POST /api/cars"]!.auth!.policies).toEqual(["auth"]);
    expect(byPath["GET /public"]!.middleware).toEqual(["TraceLayer::new_for_http()"]);
    expect(byPath["GET /public"]!.auth).toBeUndefined();
    // Handler names stay bare — the project-level join resolves them.
    expect(byPath["POST /api/cars"]!.handler).toBe("create_car");
    expect(byPath["POST /api/cars"]!.params).toBeUndefined();
  });

  it("carries a layer on the outer router down into a same-file nested router", () => {
    const routes = extractRustRoutes(lines(`
fn admin_routes() -> Router {
    Router::new()
        .route("/players", get(list_players))
        .route_layer(from_fn_with_state(state, require_admin))
}

pub fn app() -> Router {
    Router::new()
        .route("/login", post(login))
        .nest("/admin", admin_routes())
        .layer(RequireAuthorizationLayer::bearer("secret"))
        .layer(CorsLayer::permissive())
}
`));
    const byPath = Object.fromEntries(routes.map((r) => [`${r.httpMethod} ${r.path}`, r]));
    expect(byPath["GET /admin/players"]!.middleware).toEqual([
      'RequireAuthorizationLayer::bearer("secret")', "CorsLayer::permissive()", "from_fn_with_state(state, require_admin)",
    ]);
    expect(byPath["GET /admin/players"]!.auth).toEqual({
      policies: ["require_admin"], roles: [], schemes: ["bearer"], anonymous: false, inherited: true,
    });
    expect(byPath["POST /login"]!.auth!.schemes).toEqual(["bearer"]);
    expect(byPath["POST /login"]!.auth!.policies).toEqual([]);
  });
});

describe("Rust routes: actix App wiring", () => {
  it("gives .service()d attribute routes the scope prefix and the wrap() guards above them", () => {
    const routes = extractRustRoutes(lines(`
#[get("/players/{id}")]
async fn get_player(path: web::Path<u32>) -> impl Responder { HttpResponse::Ok() }

#[get("/health")]
async fn health() -> impl Responder { HttpResponse::Ok() }

#[actix_web::main]
async fn main() -> std::io::Result<()> {
    HttpServer::new(|| {
        App::new()
            .wrap(Logger::default())
            .service(health)
            .service(
                web::scope("/api")
                    .wrap(HttpAuthentication::bearer(validator))
                    .service(get_player)
                    .route("/ping", web::get().to(ping)),
            )
    })
    .bind(("127.0.0.1", 8080))?
    .run()
    .await
}
`));
    const byPath = Object.fromEntries(routes.map((r) => [`${r.httpMethod} ${r.path}`, r]));
    expect(Object.keys(byPath).sort()).toEqual(["GET /api/ping", "GET /api/players/{id}", "GET /health"]);
    expect(byPath["GET /health"]!.middleware).toEqual(["Logger::default()"]);
    expect(byPath["GET /health"]!.auth).toBeUndefined();
    expect(byPath["GET /api/players/{id}"]!.middleware).toEqual(["Logger::default()", "HttpAuthentication::bearer(validator)"]);
    expect(byPath["GET /api/players/{id}"]!.auth).toEqual({
      policies: ["validator"], roles: [], schemes: ["bearer"], anonymous: false, inherited: true,
    });
    expect(byPath["GET /api/players/{id}"]!.params).toEqual([{ name: "path", type: "u32", binding: "route" }]);
    expect(byPath["GET /api/ping"]!.handler).toBe("ping");
    expect(byPath["GET /api/ping"]!.auth!.schemes).toEqual(["bearer"]);
  });
});

describe("actix nested scopes", () => {
  it("composes a nested scope's prefix once", () => {
    const routes = extractRustRoutes(lines(`
pub fn config(cfg: &mut ServiceConfig) {
    cfg.service(
        scope("/api/v4")
            .wrap(rate_limit.message())
            .service(
                scope("/site")
                    .route("", get().to(get_site))
                    .route("/icon", post().to(upload_site_icon)),
            )
            .route("/modlog", get().to(get_mod_log)),
    );
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path}`).sort()).toEqual([
      "GET /api/v4/modlog", "GET /api/v4/site", "POST /api/v4/site/icon",
    ]);
  });
});

describe("Rust data sources", () => {
  it("normalizes r#\"...\"# raw strings into per-line quoted fragments", () => {
    expect(normalizeRawStrings(`['🏆', '"']\nb`)).toBe(`['🏆', '"']\nb`);
    const norm = normalizeRawStrings('sqlx::query(r#"SELECT id\nFROM cars"#)');
    expect(norm.split("\n")).toEqual(['sqlx::query("SELECT id"', '"FROM cars")']);
  });

  it("reads SQL in an ordinary string that runs over lines, and never takes a table! macro for a table", () => {
    const s = extractRustDataSources(lines(`
diesel::table! {
  garage (id) { id -> Text, }
}
let quote = '"';
tx.execute(
  "DELETE FROM car_parts
           WHERE garage_id = ?1",
  params![garage_id],
)?;
let insert = tx.prepare(
  "INSERT INTO car_parts
       (garage_id, part)
     VALUES (?1, ?2)",
)?;
`));
    const db = s.filter((d) => d.kind === "database");
    expect(db.map((d) => d.entity)).not.toContain("diesel");
    expect(db.filter((d) => d.entity === "car_parts").map((d) => d.line)).toEqual([7, 12]);
  });

  it("extracts tables from sqlx raw SQL and diesel ::table refs", () => {
    const s = extractRustDataSources(lines(`
let rows = sqlx::query_as::<_, Car>(r#"
    SELECT id, total
    FROM cars
    WHERE status = $1"#)
    .fetch_all(&pool).await?;
let results = players::table.filter(dsl::active.eq(true)).load::<Player>(conn)?;
`));
    expect(s.some((d) => d.kind === "database" && d.entity === "cars")).toBe(true);
    expect(s.some((d) => d.kind === "database" && d.entity === "players" && d.name === "diesel")).toBe(true);
  });

  it("captures reqwest calls, env reads and lapin AMQP", () => {
    const s = extractRustDataSources(lines(`
let resp = client.get("https://api.example.com/balls").send().await?;
let key = env::var("API_KEY")?;
channel.basic_publish("cars", "car.created", opts, payload, props).await?;
let consumer = channel.basic_consume("cars-queue", "tag", opts, table).await?;
`));
    expect(s.some((d) => d.kind === "api-call" && d.name === "GET" && d.target === "https://api.example.com/balls")).toBe(true);
    expect(s.some((d) => d.kind === "env" && d.target === "API_KEY")).toBe(true);
    expect(s.some((d) => d.kind === "queue-publish" && d.target === "cars")).toBe(true);
    expect(s.some((d) => d.kind === "queue-consume" && d.target === "cars-queue")).toBe(true);
  });
});

describe("Rust routes: actix resources and routes over several lines", () => {
  it("serves a resource's path-less routes at its path, and reads .route( split across lines (real-repo FP: ~34 routes)", () => {
    const routes = extractRustRoutes(lines(`
pub fn config(cfg: &mut web::ServiceConfig) {
    cfg.service(
        web::scope("/api/v4")
            .service(
                web::resource("/club")
                    .guard(guard::Post())
                    .wrap(rate_limit.post())
                    .route(post().to(create_club)),
            )
            .service(web::resource("/search").route(get().to(search)))
            .route(
                "/c/{name}/followers",
                web::get().to(get_club_followers),
            ),
    );
}
`));
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "POST /api/v4/club create_club",
      "GET /api/v4/search search",
      "GET /api/v4/c/{name}/followers get_club_followers",
    ]);
  });
});
