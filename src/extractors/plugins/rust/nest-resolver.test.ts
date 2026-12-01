import { describe, it, expect } from "vitest";
import { createEmptyAnalysis, type FileAnalysis, type RouteFact } from "../../../types/analysis.js";
import type { ProjectContext } from "../../../types/project.js";
import { rustSpec } from "./index.js";
import { rustNestResolver } from "./nest-resolver.js";

const file = (path: string, src: string): FileAnalysis => {
  const facts: RouteFact[] = [];
  const routes = rustSpec.extractRoutes!(src.split("\n"), [], path, [], facts);
  return { ...createEmptyAnalysis(path, "rust"), routes, routeFacts: facts };
};
const paths = (a: FileAnalysis) => a.routes.map((r) => `${r.httpMethod} ${r.path}`);

describe("axum nest across files", () => {
  it("prefixes the routes of the fn another file nests, chained, and not a namesake module", () => {
    const main = file("src/main.rs", `mod api;
mod league;
fn app() -> Router {
    Router::new().nest("/api", api::routes())
}`);
    const api = file("src/api.rs", `use crate::garage;
pub fn routes() -> Router {
    Router::new()
        .route("/clubs", get(list_clubs).post(add_club))
        .nest("/garage", garage::routes())
}`);
    const garage = file("src/garage.rs", `pub fn routes() -> Router {
    Router::new().route("/cars", get(list_cars))
}`);
    const league = file("src/league.rs", `pub fn routes() -> Router {
    Router::new().route("/table", get(table))
}`);
    rustNestResolver.resolve([main, api, garage, league], {} as ProjectContext);
    expect(paths(api)).toEqual(["GET /api/clubs", "POST /api/clubs"]);
    expect(paths(garage)).toEqual(["GET /api/garage/cars"]);
    expect(paths(league)).toEqual(["GET /table"]);
  });

  it("resolves a fn imported by name", () => {
    const main = file("src/main.rs", `use crate::api::routes;
fn app() -> Router { Router::new().nest("/v2", routes()) }`);
    const api = file("src/api.rs", `pub fn routes() -> Router { Router::new().route("/clubs", get(list_clubs)) }`);
    rustNestResolver.resolve([main, api], {} as ProjectContext);
    expect(paths(api)).toEqual(["GET /v2/clubs"]);
  });
});

describe("actix configure across files", () => {
  it("serves a cfg fn's resources under the scope that configures it", () => {
    const main = file("src/main.rs", `fn run() {
    App::new()
        .service(web::scope("/shop").configure(shop::cfg))
        .service(web::scope("/garage").route("/cars", web::get().to(list_cars)))
        .service(web::resource("/p").route(web::post().to(post_part)));
}`);
    const shop = file("src/shop.rs", `pub fn cfg(c: &mut web::ServiceConfig) {
    c.service(web::resource("/wheels").route(web::get().to(list_wheels)))
     .service(web::resource("/tyres").route(web::get().to(list_tyres)));
}`);
    rustNestResolver.resolve([main, shop], {} as ProjectContext);
    expect(paths(main)).toEqual(["GET /garage/cars", "POST /p"]);
    expect(paths(shop)).toEqual(["GET /shop/wheels", "GET /shop/tyres"]);
  });

  it("gives a one-line resource outside any App chain its route, and a same-file configure its scope", () => {
    const a = file("src/lib.rs", `fn cfg(c: &mut web::ServiceConfig) {
    c.service(web::resource("/p").route(web::post().to(h)));
}
fn run() { App::new().service(web::scope("/x").configure(cfg)); }`);
    expect(paths(a)).toEqual(["POST /x/p"]);
  });
});

describe("axum nests spanning lines and inline routers", () => {
  it("prefixes what a multi-line nest and an inline router's own nests and routes sit under", () => {
    const main = file("src/main.rs", `fn app() -> Router {
    Router::new()
        .nest(
            "/api",
            Router::new()
                .nest("/league/{id}", Router::new()
                    .nest("/clubs", clubs::service())
                    .route("/table", get(table)))
                .nest(
                    "/garage",
                    garage::service().layer(cors()),
                )
                .nest(PREFIX, other::service())
                .nest_service("/files", files::service()),
        )
}`);
    const clubs = file("src/clubs.rs", `pub fn service() -> Router { Router::new().route("/list", get(list_clubs)) }`);
    const garage = file("src/garage.rs", `pub fn service() -> Router { Router::new().route("/cars", get(list_cars)) }`);
    const other = file("src/other.rs", `pub fn service() -> Router { Router::new().route("/x", get(x)) }`);
    const files = file("src/files.rs", `pub fn service() -> Router { Router::new().route("/f", get(f)) }`);
    rustNestResolver.resolve([main, clubs, garage, other, files], {} as ProjectContext);
    expect(paths(main)).toEqual(["GET /api/league/{id}/table"]);
    expect(paths(clubs)).toEqual(["GET /api/league/{id}/clubs/list"]);
    expect(paths(garage)).toEqual(["GET /api/garage/cars"]);
    expect(paths(other)).toEqual(["GET /x"]);
    expect(paths(files)).toEqual(["GET /api/files/f"]);
  });
});

describe("axum nest callee fallbacks stay inside the project", () => {
  const cargo = (dir: string) => ({ ...createEmptyAnalysis(`${dir}Cargo.toml`, "rust") });
  it("does not take a namesake module for an external crate's path, nor an example program", () => {
    const main = file("league/src/main.rs", `fn app() -> Router {
    Router::new()
        .nest("/E", axum_extra::routes::router())
        .nest("/T", tokio::helpers::router())
}`);
    const routes = file("other/src/routes.rs", `pub fn router() -> Router { Router::new().route("/mine", get(mine)) }`);
    const helpers = file("league/examples/helpers.rs", `pub fn router() -> Router { Router::new().route("/helpers", get(h)) }`);
    rustNestResolver.resolve([cargo("league/"), cargo("other/"), main, routes, helpers], {} as ProjectContext);
    expect(paths(routes)).toEqual(["GET /mine"]);
    expect(paths(helpers)).toEqual(["GET /helpers"]);
  });

  it("follows a module the calling file loads by #[path]", () => {
    const main = file("league/src/main.rs", `#[path = "../shared/pitch.rs"]
mod pitch;
fn app() -> Router { Router::new().nest("/p", pitch::router()) }`);
    main.imports = [{ source: "../shared/pitch.rs", specifiers: ["pitch"] } as FileAnalysis["imports"][number]];
    const pitch = file("league/shared/pitch.rs", `pub fn router() -> Router { Router::new().route("/grass", get(g)) }`);
    rustNestResolver.resolve([cargo("league/"), main, pitch], {} as ProjectContext);
    expect(paths(pitch)).toEqual(["GET /p/grass"]);
  });
});
