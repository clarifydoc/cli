import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * An axum router nested from another crate: `Router::new().nest("/api", league_api::routes())`. Decoys: a crate of the
 * same fn name that nothing nests, a nest whose prefix is a constant, and a router nested inside a nested crate fn.
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[workspace]\nmembers = ["league_api", "league_shop", "garage_api", "garage_server"]\n`,
  "league_api/Cargo.toml": `[package]\nname = "league_api"\nversion = "0.1.0"\n`,
  "league_api/src/lib.rs": `use axum::{routing::get, Router};\npub mod squad;\npub fn routes() -> Router {\n    Router::new()\n        .route("/clubs", get(list_clubs))\n        .nest("/squad", squad::routes())\n}\n`,
  "league_api/src/squad.rs": `pub fn routes() -> Router { Router::new().route("/players", get(list_players)) }\n`,
  "league_shop/Cargo.toml": `[package]\nname = "league_shop"\nversion = "0.1.0"\n`,
  "league_shop/src/lib.rs": `pub fn routes() -> Router { Router::new().route("/shirts", get(list_shirts)) }\n`,
  "garage_api/Cargo.toml": `[package]\nname = "garage-api"\nversion = "0.1.0"\n`,
  "garage_api/src/lib.rs": `pub fn routes() -> Router { Router::new().route("/cars", get(list_cars)) }\n`,
  "garage_server/Cargo.toml": `[package]\nname = "garage_server"\nversion = "0.1.0"\n[dependencies]\nleague_api = { path = "../league_api" }\ngarage-api = { path = "../garage_api" }\n`,
  "garage_server/src/main.rs": `use axum::Router;\nuse garage_api as garage;\nfn main() {\n    let app = Router::new()\n        .nest("/api", league_api::routes())\n        .nest(GARAGE_PREFIX, garage::routes());\n}\n`,
};

describe("axum nest across crates", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-nest-crates-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states the nested crate's routes under the prefix, not a namesake crate's, nor a constant prefix's", () => {
    const rows = (summary.routeMap ?? []).map((r) => `${r.httpMethod} ${r.path} ${r.handler}`).sort();
    expect(rows).toEqual(["GET /api/clubs list_clubs", "GET /api/squad/players list_players", "GET /cars list_cars", "GET /shirts list_shirts"]);
  });
});
