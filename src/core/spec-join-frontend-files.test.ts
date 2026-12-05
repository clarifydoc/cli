import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";
import { isTestFile } from "./test-file-detector.js";

/**
 * Real-repo FP: a spec row's join by operation name picked a page component's function in a frontend project
 * (`fetchLeagues`) and a Playwright harness client's method (`playwright/fixtures/api.ts`) as the operation's handler.
 */
const FILES: Record<string, string> = {
  "api/league-openapi.yaml": `openapi: 3.0.3
info: { title: League, version: "1.0.0" }
paths:
  /api/v1/leagues:
    get:
      operationId: fetchLeagues
      responses: { "200": { description: ok } }
  /api/v1/clubs:
    get:
      operationId: getClubs
      responses: { "200": { description: ok } }
  /api/v1/players:
    get:
      operationId: listPlayers
      responses: { "200": { description: ok } }
  /api/v1/squad:
    get:
      operationId: fetchSquadList
      responses: { "200": { description: ok } }
`,
  "web/package.json": JSON.stringify({ name: "league-web", dependencies: { react: "18.2.0" } }),
  "web/src/Leagues.tsx": `import { Badge } from "./Badge";

export function fetchLeagues(): string[] {
  return ["premier"];
}

export function fetchSquadList(): string[] {
  return ["keeper"];
}

export function Leagues() {
  return <div><Badge /></div>;
}
`,
  "web/src/Badge.tsx": `export function Badge() {
  return <span>badge</span>;
}
`,
  "server/package.json": JSON.stringify({ name: "league-server", dependencies: { express: "4.18.0" } }),
  "server/src/app.ts": `import express from "express";

const app = express();
app.get("/health", (_req, res) => res.send("ok"));
app.listen(3000);
`,
  "server/playwright/fixtures/api.ts": `export function getClubs(): string[] {
  return ["rovers"];
}
`,
  "server/src/squad.ts": `export function squad(): string[] {
  return ["keeper"];
}
`,
  "server/src/players.ts": `export function listPlayers(): string[] {
  return ["keeper"];
}
`,
};

describe("spec join by operation name — a frontend or test-support file is no handler (real-repo FP)", () => {
  let scan: Scan;
  const joins = () => (scan.summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetFile}`);

  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 60_000);

  afterAll(async () => {
    await scan.done();
  });

  it("joins no row to a function of a project that serves no route and holds screens", () => {
    expect(joins().filter((j) => j.startsWith("fetchLeagues"))).toEqual([]);
  });

  it("lets a weaker name stand in for none when the operation's own name leads to a frontend function", () => {
    expect(joins().filter((j) => j.startsWith("fetchSquadList") || j.startsWith("squad"))).toEqual([]);
  });

  it("joins no row to a Playwright harness client", () => {
    expect(joins().filter((j) => j.startsWith("getClubs"))).toEqual([]);
  });

  it("still joins a namesake in a server file", () => {
    expect(joins()).toContain("listPlayers → server/src/players.ts");
  });
});

describe("the Playwright harness folder", () => {
  it("is test code only where it holds a harness folder", () => {
    expect(isTestFile("playwright/fixtures/api.ts")).toBe(true);
    expect(isTestFile("web/playwright/pages/ClubPage.ts")).toBe(true);
    expect(isTestFile("packages/playwright/src/client/page.ts")).toBe(false);
  });
});

/** One package holding a server whose routes are registered by operation id (no route read) and one page. */
const MIXED: Record<string, string> = {
  "api/league-openapi.yaml": `openapi: 3.0.3
info: { title: League, version: "1.0.0" }
paths:
  /api/v1/clubs:
    get:
      operationId: listClubs
      responses: { "200": { description: ok } }
`,
  "package.json": JSON.stringify({ name: "league", dependencies: { react: "18.2.0", fastify: "4.0.0" } }),
  "src/clubs.ts": `export function listClubs(): string[] {
  return ["rovers"];
}
`,
  "src/count.ts": `export function clubCount(): number {
  return 3;
}
`,
  "src/players.ts": `export function playerCount(): number {
  return 3;
}
`,
  "src/Page.tsx": `export function Page() {
  return <button onClick={() => 1}>kickoff</button>;
}
`,
};

describe("spec join in a project holding a server and one page", () => {
  it("keeps the join to the handler", async () => {
    const scan = await scanFiles(MIXED);
    try {
      const joins = (scan.summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetFile}`);
      expect(joins.some((j) => j === "listClubs → src/clubs.ts")).toBe(true);
    } finally {
      await scan.done();
    }
  }, 60_000);
});
