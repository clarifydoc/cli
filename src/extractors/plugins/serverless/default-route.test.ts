import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * An HTTP API's default route (`httpApi: '*'`) wraps a whole app: every call
 * the app's own routes do not name goes through it. No call can name it, so
 * it is never listed as uncalled, while the explicit route next to it still is.
 */
const FILES: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.19.0", "serverless-http": "3.2.0" } }),
  "api/serverless.yml": `service: league
provider:
  name: aws
functions:
  app:
    handler: src/handler.handler
    events:
      - httpApi: '*'
  clubs:
    handler: src/clubs.list
    events:
      - httpApi: 'GET /clubs'
  players:
    handler: src/players.create
    events:
      - httpApi: 'POST /players'
`,
  "api/src/handler.js": `const serverless = require("serverless-http");
const app = require("./app");
module.exports.handler = serverless(app);
`,
  "api/src/app.js": `const express = require("express");
const app = express();
module.exports = app;
`,
  "api/src/clubs.js": `module.exports.list = async () => ({ statusCode: 200, body: "[]" });
`,
  "api/src/players.js": `module.exports.create = async () => ({ statusCode: 201, body: "{}" });
`,
  "web/package.json": JSON.stringify({ name: "league-web", dependencies: { axios: "1.7.0" } }),
  "web/src/clubs.js": `import axios from "axios";

export function loadClubs() {
  return axios.get("/clubs");
}

export function loadReferees() {
  return axios.get("/referees");
}
`,
};

describe("an HTTP API's default route in the route gaps", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-default-route-"));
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

  it("reads the default route and links the explicit one", () => {
    const paths = summary.routeMap.filter((r) => r.kind === "api").map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`).sort();
    expect(paths).toEqual(["ANY /{proxy+}", "GET /clubs", "POST /players"]);
    expect((summary.apiRouteLinks ?? []).map((l) => `${l.method} ${l.routePath}`)).toEqual(["GET /clubs"]);
  });

  it("lists the explicit route no call reaches as uncalled, never the default route", () => {
    const uncalled = (summary.apiRouteLinkStats?.uncalled ?? []).map((u) => `${u.method ?? "ANY"} ${u.path}`);
    expect(uncalled).toEqual(["POST /players"]);
  });
});
