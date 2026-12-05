import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Real-repo FP: a spec row with no operation id was joined by a name derived from its path to any unique function of
 * that name (`GET /referee` → a record's `referee`, a generated client's `RefereeService.referee`). That last tier
 * now lands only on code of the service: a file holding a code route, or a function a code route names as handler.
 */
const FILES: Record<string, string> = {
  "api/league-openapi.yaml": `openapi: 3.0.3
info: { title: League, version: "1.0.0" }
paths:
  /api/v1/referee:
    get:
      responses: { "200": { description: ok } }
  /api/v1/stadium:
    get:
      responses: { "200": { description: ok } }
  /api/v1/linesman:
    get:
      responses: { "200": { description: ok } }
  /api/v1/kickoff:
    post:
      responses: { "200": { description: ok } }
`,
  "server/package.json": JSON.stringify({ name: "league-server", dependencies: { express: "4.0.0" } }),
  // A record's accessor: no route, no handler.
  "server/src/records.ts": `export function referee(id: string): string {
  return "ref-" + id;
}
`,
  // A file of the service: it holds a code route.
  "server/src/matches.ts": `import express from "express";
const app = express();
app.get("/api/v1/matches", (req, res) => res.json([]));
export function stadium(id: string): string {
  return "stadium-" + id;
}
`,
  // A function a code route of the same verb names as its handler.
  "server/src/kickoff.ts": `export function kickoff(req: unknown, res: { json(v: unknown): void }) {
  res.json({});
}
`,
  // A plain function sharing its leaf name with an unrelated route's method handler in another file.
  "server/src/staff.ts": `export function linesman(id: string): string {
  return "linesman-" + id;
}
`,
  "server/src/crew.ts": `import express from "express";
export class Crew {
  linesman(req: unknown, res: { json(v: unknown): void }) {
    res.json({});
  }
}
const app = express();
const crew = new Crew();
app.get("/api/v2/crew", crew.linesman);
`,
  "server/src/routes.ts": `import express from "express";
import { kickoff } from "./kickoff";
const app = express();
app.post("/api/v2/kickoff-now", kickoff);
`,
};

describe("spec join by a name derived from the path — only code of the service", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 60_000);
  afterAll(async () => {
    await scan.done();
  });

  const joins = () => (scan.summary.symbolLinks ?? []).filter((l) => l.strategy?.startsWith("spec-join")).map((l) => `${l.callName} → ${l.targetFile}`);

  it("joins no path-derived name to a function of a file with no route and no handler", () => {
    expect(joins().filter((j) => j.startsWith("referee"))).toEqual([]);
  });

  it("does not join a plain function to a route whose handler is another class's method of that name", () => {
    expect(joins().filter((j) => j.startsWith("linesman"))).toEqual([]);
  });

  it("still joins a path-derived name inside a file holding a code route", () => {
    expect(joins()).toContain("stadium → server/src/matches.ts");
  });

  it("still joins a path-derived name to the function a code route names as its handler", () => {
    expect(joins()).toContain("kickoff → server/src/kickoff.ts");
  });
});
