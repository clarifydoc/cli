import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * Real-repo FP: a frontend names each request wrapper after the operation it calls (`logoutClub` for
 * `operationId: logoutClub`), and no code route serves the spec's paths in the analysis — so the spec row's
 * join by operation name picked the client wrapper as the operation's handler.
 */
const FILES: Record<string, string> = {
  "api/league-openapi.yaml": `openapi: 3.0.3
info: { title: League, version: "0.4.0-SNAPSHOT" }
paths:
  /api/v1/clubs/{id}/logout:
    post:
      operationId: logoutClub
      responses: { "200": { description: ok } }
  /api/v1/clubs/{id}/badge:
    get:
      operationId: clubBadge
      responses: { "200": { description: ok } }
  /api/v1/players:
    get:
      operationId: listPlayers
      responses: { "200": { description: ok } }
`,
  "web/elm/Squad.elm": `module Squad exposing (listPlayers)


listPlayers : List String -> List String
listPlayers names =
    List.sort names
`,
  "web/package.json": JSON.stringify({ name: "league-web", dependencies: { axios: "1.6.0" } }),
  "web/src/api.ts": `import axios from "axios";

export function logoutClub(id: string) {
  return axios.post(\`/api/v1/clubs/\${id}/logout\`);
}
`,
  "server/package.json": JSON.stringify({ name: "league-server" }),
  "server/src/badges.ts": `export function clubBadge(id: string): string {
  return "badge-" + id;
}
`,
};

describe("spec join by operation name — a client wrapper is not the handler (real-repo FP)", () => {
  let dir: string;
  let summary: ProjectAnalysis;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-spec-client-wrapper-"));
    for (const [rel, text] of Object.entries(FILES)) {
      const abs = join(dir, "app", rel);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("joins no spec row to a function that sends that row's own request", () => {
    const joins = (summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetFile}`);
    expect(joins).not.toContain("logoutClub → web/src/api.ts");
  });

  it("still joins a namesake that sends no such request", () => {
    const joins = (summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetFile}`);
    expect(joins).toContain("clubBadge → server/src/badges.ts");
  });

  it("joins no spec row to a function of a language that serves no endpoint (clientOnly)", () => {
    const joins = (summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetFile}`);
    expect(joins.filter((j) => j.endsWith(".elm"))).toEqual([]);
  });

  it("links the client's call to the spec route, confident although the document's version is no API version", () => {
    const link = (summary.apiRouteLinks ?? []).find((l) => l.source === "web/src/api.ts");
    expect(link).toMatchObject({ target: "api/league-openapi.yaml", confidence: "EXTRACTED" });
  });
});
