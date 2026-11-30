import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * Real-repo FP: ~2,700 screen calls on `FixtureService.getFixtureByRound(…)` — the class a generator
 * writes per tag of the repository's own OpenAPI document into a git-ignored folder — were plain
 * cross-file calls: no click reached a route.
 */
const FILES: Record<string, string> = {
  "backend/league/openapi.yaml": `openapi: 3.0.3
info: { title: League, version: "1" }
paths:
  /api/clubs/{club}/players:
    get:
      operationId: listPlayers
      tags: [player]
      parameters:
        - { name: club, in: path, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
  /api/clubs/{club}/transfers:
    post:
      operationId: createTransfer
      tags: [transfer]
      parameters:
        - { name: club, in: path, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
  /api/clubs:
    get:
      operationId: listClubs
      tags: [club]
      responses: { "200": { description: ok } }
`,
  "backend/league/openapi-deref.json": JSON.stringify({
    openapi: "3.0.3",
    info: { title: "League", version: "0.9" },
    paths: { "/api/clubs/{club}/players": { get: { operationId: "listPlayers", tags: ["player"], responses: { "200": { description: "ok" } } } } },
  }),
  "services/clubs/Cargo.toml": '[package]\nname = "clubs"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n',
  "services/clubs/src/lib.rs": `use axum::{routing::{get, post}, Router};

pub fn service() -> Router {
    Router::new()
        .route("/list", get(list_clubs))
        .route("/sign", post(list_players))
}

async fn list_clubs() -> String { String::new() }
async fn list_players() -> String { String::new() }
`,
  "web/package.json": JSON.stringify({ name: "league-web", dependencies: { svelte: "5.0.0" }, scripts: { gen: "openapi-ts --input ../backend/league/openapi.yaml --output ./src/lib/gen" } }),
  "web/src/lib/Squad.svelte": `<script lang="ts">
  import { PlayerService, TransferService, ClubService } from '$lib/gen'
  let players = $state([])
  async function loadSquad() {
    players = await PlayerService.listPlayers({ club: 'fc' })
  }
  async function sign() {
    await TransferService.createTransfer({ club: 'fc', requestBody: {} })
  }
  async function wrongService() {
    await ClubService.listPlayers({ club: 'fc' })
  }
</script>
<button onclick={loadSquad}>Load</button>
<button onclick={sign}>Sign</button>
<button onclick={wrongService}>Other</button>
`,
  "web/src/lib/local.ts": `export class ClubService {
  static listClubs(): string[] { return []; }
}
`,
  "web/src/lib/Clubs.svelte": `<script lang="ts">
  import { ClubService } from './local'
  function show() { return ClubService.listClubs() }
</script>
<button onclick={show}>Clubs</button>
`,
};

describe("a static call on a generated service class the tree does not hold", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-spec-client-calls-"));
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

  it("is a request to the operation of the tag it is named for, and no other; a spec kept twice is one", () => {
    const links = (summary.apiRouteLinks ?? []).map((l) => `${l.source}:${l.sourceLine} → ${l.method ?? "?"} ${l.routePath} ${l.matchedVia} ${l.confidence}`).sort();
    expect(links).toEqual([
      "web/src/lib/Squad.svelte:5 → GET /api/clubs/{club}/players contract EXTRACTED",
      "web/src/lib/Squad.svelte:8 → POST /api/clubs/{club}/transfers contract EXTRACTED",
    ]);
  });

  it("has its spec row implemented by the handler the generator respelled, of the same verb only", () => {
    const row = (op: string) => summary.routeMap.find((r) => r.contract?.method === op);
    expect(row("listClubs")?.implementedBy?.filePath).toBe("services/clubs/src/lib.rs");
    expect(row("listPlayers")?.implementedBy).toBeUndefined();
  });
});
