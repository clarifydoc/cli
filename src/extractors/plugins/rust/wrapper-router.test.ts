import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * An axum router fn that returns another crate's router, extended: `league_core::clubs::routes().route("/badge", …)`.
 * Decoys: a `let` binding of a callee, a wrapper of an external crate's router, and a merge of two routers.
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[workspace]\nmembers = ["league_core", "league_web", "garage_core", "garage_web", "server"]\n`,
  "league_core/Cargo.toml": `[package]\nname = "league_core"\nversion = "0.1.0"\n`,
  "league_core/src/lib.rs": `pub mod clubs;\n`,
  "league_core/src/clubs.rs": `pub fn routes() -> Router { Router::new().route("/list", get(list_clubs)) }\n`,
  "league_web/Cargo.toml": `[package]\nname = "league_web"\nversion = "0.1.0"\n`,
  "league_web/src/lib.rs": `pub mod clubs;\n`,
  "league_web/src/clubs.rs": `pub fn routes() -> Router {\n    league_core::clubs::routes()\n        .route("/badge", get(badge))\n}\n`,
  "garage_core/Cargo.toml": `[package]\nname = "garage_core"\nversion = "0.1.0"\n`,
  "garage_core/src/lib.rs": `pub fn routes() -> Router { Router::new().route("/cars", get(list_cars)) }\n`,
  "garage_web/Cargo.toml": `[package]\nname = "garage_web"\nversion = "0.1.0"\n`,
  "garage_web/src/lib.rs": `pub fn routes() -> Router { garage_core::routes().route("/paint", get(paint)) }\n`,
  "server/Cargo.toml": `[package]\nname = "server"\nversion = "0.1.0"\n`,
  "server/src/main.rs": `use axum::Router;\nfn main() {\n    let app = Router::new()\n        .nest("/api/clubs", league_web::clubs::routes())\n        .nest("/api/garage", garage_web::routes())\n        .nest("/api/ext", tower_extra::routes().route("/x", get(ext)));\n}\n`,
};

describe("axum router fn extending another crate's router", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-wrapper-"));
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

  it("gives the callee's routes the prefix the wrapper is nested at", () => {
    const rows = (summary.routeMap ?? []).map((r) => `${r.httpMethod} ${r.path} ${r.handler}`).sort();
    expect(rows).toEqual([
      "GET /api/clubs/badge badge",
      "GET /api/clubs/list list_clubs",
      "GET /api/ext/x ext",
      "GET /api/garage/cars list_cars",
      "GET /api/garage/paint paint",
    ]);
  });
});
