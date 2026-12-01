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
  "backend/clubs/Cargo.toml": '[package]\nname = "clubs"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n',
  "backend/clubs/src/lib.rs": `use axum::{routing::{get, post}, Router};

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
    expect(row("listClubs")?.implementedBy?.filePath).toBe("backend/clubs/src/lib.rs");
    expect(row("listPlayers")?.implementedBy).toBeUndefined();
  });

  it("records a respelled handler under its own strategy, INFERRED; an exact-name handler keeps spec-join", async () => {
    const { summary, done } = await analyzeFiles({
      "league/openapi.yaml": `openapi: 3.0.3
info: { title: League, version: "1" }
paths:
  /api/clubs:
    get: { operationId: listClubs, tags: [club], responses: { "200": { description: ok } } }
  /api/cars:
    get: { operationId: list_cars, tags: [car], responses: { "200": { description: ok } } }
`,
      "league/Cargo.toml": '[package]\nname = "league"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n',
      "league/src/lib.rs": `use axum::{routing::get, Router};

pub fn service() -> Router {
    Router::new().route("/clubs", get(list_clubs)).route("/cars", get(list_cars))
}

async fn list_clubs() -> String { String::new() }
async fn list_cars() -> String { String::new() }
`,
    });
    try {
      const joins = (summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetSymbol} ${l.strategy} ${l.confidence}`).sort();
      expect(joins).toEqual(["listClubs → list_clubs spec-join-loose INFERRED", "list_cars → list_cars spec-join INFERRED"]);
    } finally {
      await done();
    }
  }, 180_000);
});

const SPEC = (title: string, route = "/api/players") => `openapi: 3.0.3
info: { title: ${title}, version: "1" }
paths:
  ${route}:
    get:
      operationId: listPlayers
      tags: [player]
      responses: { "200": { description: ok } }
`;

async function analyzeFiles(files: Record<string, string>): Promise<{ summary: ProjectAnalysis; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "cd-spec-client-calls-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  return { summary: await loadReportSummary(join(dir, "out")), done: () => rm(dir, { recursive: true, force: true }) };
}
const linkLines = (s: ProjectAnalysis) => (s.apiRouteLinks ?? []).map((l) => `${l.source}:${l.sourceLine} ${l.confidence}`).sort();

describe("which imports name a generated class", () => {
  it("is a folder that is not there, never a package or a class the project declares", async () => {
    const { summary, done } = await analyzeFiles({
      "billing/openapi.yaml": SPEC("Billing"),
      "web/package.json": JSON.stringify({ name: "web", dependencies: { react: "18.0.0", "@sdk/club": "1.0.0" } }),
      "web/src/client/index.ts": "export class PlayerApi { static listPlayers() { return 1; } }\n",
      "web/src/A.tsx": `import { PlayerService } from '@sdk/club'
import { PlayerApi } from '@/client'
import { PlayerClient } from '../gen'
export function A() {
  const a = () => PlayerService.listPlayers()
  const b = () => PlayerApi.listPlayers()
  const c = () => PlayerClient.listPlayers()
  return <button onClick={a}>x</button>
}
`,
    });
    try {
      expect(linkLines(summary)).toEqual(["web/src/A.tsx:7 EXTRACTED"]);
    } finally {
      await done();
    }
  }, 180_000);
});

describe("one spec kept twice, and two specs of one operation name", () => {
  it("leaves the choice between two services' documents ambiguous", async () => {
    const { summary, done } = await analyzeFiles({
      "billing/package.json": JSON.stringify({ name: "billing", dependencies: { express: "4.0.0" } }),
      "billing/openapi.yaml": SPEC("Billing"),
      "ticketing/package.json": JSON.stringify({ name: "ticketing", dependencies: { express: "4.0.0" } }),
      "ticketing/openapi.yaml": SPEC("Ticketing"),
      "web/package.json": JSON.stringify({ name: "web", dependencies: { react: "18.0.0" } }),
      "web/src/A.tsx": `import { PlayerService } from '../gen'
export function A() {
  const a = () => PlayerService.listPlayers()
  return <button onClick={a}>x</button>
}
`,
    });
    try {
      expect(linkLines(summary)).toEqual(["web/src/A.tsx:3 AMBIGUOUS"]);
    } finally {
      await done();
    }
  }, 180_000);
});

describe("a spec row and a handler of another service", () => {
  it("are not joined by a respelled name", async () => {
    const { summary, done } = await analyzeFiles({
      "billing/openapi.yaml": SPEC("Billing"),
      "ticketing/Cargo.toml": '[package]\nname = "ticketing"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n',
      "ticketing/src/lib.rs": `use axum::{routing::get, Router};

pub fn service() -> Router {
    Router::new().route("/list", get(list_players))
}

async fn list_players() -> String { String::new() }
`,
    });
    try {
      expect(summary.routeMap.find((r) => r.contract?.method === "listPlayers")?.implementedBy).toBeUndefined();
    } finally {
      await done();
    }
  }, 180_000);
});

/**
 * Real-repo FP: calls on instances of the classes a generator writes from the repository's own spec into a folder
 * the tree lacks reached no route — a module's exported instance read elsewhere, an arrow factory
 * (`const clubsApi = () => new ClubsApi(config)`), a static factory method, an inline `new`, and the functions of a
 * namespace import.
 */
describe("an instance of a generated class, a factory of one, and a namespace import", () => {
  const LEAGUE = `openapi: 3.0.3
info: { title: League, version: "1" }
paths:
  /api/clubs:
    get: { operationId: listClubs, tags: [club-controller], responses: { "200": { description: ok } } }
  /api/clubs/{id}:
    get:
      operationId: getClub
      tags: [club-controller]
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
  /api/clubs/{id}/archive:
    post:
      operationId: archive
      tags: [club-controller]
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
  /api/players:
    get: { operationId: listPlayers, tags: [player-controller], responses: { "200": { description: ok } } }
  /api/players/{id}/archive:
    post:
      operationId: archive
      tags: [player-controller]
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
`;
  it("is a request to the tag's operation through each binding; a package, a project class and another tag's operation are not", async () => {
    const { summary, done } = await analyzeFiles({
      "league/openapi.yaml": LEAGUE,
      "web/package.json": JSON.stringify({ name: "web", dependencies: { react: "18.0.0", "league-sdk": "1.0.0", "player-sdk": "1.0.0" } }),
      "web/src/lib/clients.ts": `import { PlayerControllerApi, ClubControllerApi, Configuration } from './match-output'
const cfg = new Configuration()
export const playerApi = new PlayerControllerApi(cfg)
export const clubApi = () => new ClubControllerApi(cfg)
export class LeagueApi {
  static players() {
    return new PlayerControllerApi(cfg)
  }
}
`,
      "web/src/lib/helpers.ts": "export function listPlayers() { return []; }\n",
      "web/src/lib/garage.ts": "export class ClubControllerApi { listClubs() { return []; } }\n",
      "web/src/Squad.tsx": `import { playerApi, clubApi, LeagueApi } from './lib/clients'
import { ClubControllerApi } from './lib/match-output'
import * as league from './lib/sdk-output'
export function Squad() {
  const a = () => playerApi.listPlayers()
  const b = () => clubApi().listClubs()
  const c = () => { const p = LeagueApi.players(); return p.listPlayers() }
  const d = () => LeagueApi.players().listPlayers()
  const e = () => new ClubControllerApi().getClub({ id: '1' })
  const f = () => league.listClubs()
  const g = () => league.archive({ id: '1' })
  const h = () => playerApi.withMiddleware()
  const i = () => clubApi().listPlayers()
  return <button onClick={a}>x</button>
}
`,
      "web/src/Decoys.tsx": `import * as other from 'league-sdk'
import * as helpers from './lib/helpers'
import { PlayerControllerApi } from 'player-sdk'
import { ClubControllerApi } from './lib/garage'
export function Decoys() {
  const a = () => other.listClubs()
  const b = () => helpers.listPlayers()
  const c = () => new PlayerControllerApi().listPlayers()
  const d = () => new ClubControllerApi().listClubs()
  return <button onClick={a}>x</button>
}
`,
    });
    try {
      expect(linkLines(summary)).toEqual([5, 6, 7, 8, 9, 10].map((n) => `web/src/Squad.tsx:${n} EXTRACTED`).sort());
    } finally {
      await done();
    }
  }, 180_000);
});
