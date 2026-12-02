import { describe, it, expect, beforeAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../../core/analyzer.js";
import { loadReportSummary } from "../../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../../types/analysis.js";

/**
 * A router factory that hands the router it makes to a callback argument (`extra?.(router)`): the routes the callback
 * registers on it are served at every prefix the factory's wrapper is mounted at, for that wrapper only. A callback
 * the factory never runs on its router, one that registers nothing, and a function that also registers on a router
 * of its own (`registerStaff(r)`) keep the reading they had.
 */
const FILES: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
  "api/kit.js": `const express = require("express");
function init(kind, opts, extra) {
  const router = express.Router();
  router.get("/:club/:player", showPlayer);
  extra?.(router);
  return router;
}
module.exports = { init };
`,
  "api/plain.js": `const express = require("express");
function init(kind, opts, extra) {
  const router = express.Router();
  router.get("/:club", showClub);
  return router;
}
module.exports = { init };
`,
  // Same-file callback, wrapper by name.
  "api/substitutes.js": `const kit = require("./kit");
function registerBench(router) {
  router.get("/:club/:player/bench", benchPlayer);
}
function init() {
  return kit.init("substitute", undefined, registerBench);
}
module.exports = { init };
`,
  // Callback declared in another module, wrapper holds the router and adds a route of its own.
  "api/training.js": `const express = require("express");
const kit = require("./kit");
const { registerDrills } = require("./drills");
function init() {
  const router = kit.init("training", undefined, registerDrills);
  router.post("/:club/:player", signPlayer);
  return router;
}
module.exports = { init };
`,
  // A typed router parameter and a handler a wrapper call builds.
  "api/drills.ts": `import type { Router } from "express";
import { scoped } from "./scopes";
export function registerDrills(router: Router) {
  router.get("/:club/:player/drills", scoped("read", listDrills));
}
export function registerOther(router: Router) {
  router.get("/other", scoped("read", listOther));
}
`,
  // A callback that registers nothing.
  "api/cars.js": `const kit = require("./kit");
function registerNothing(router) {
  console.log(router);
}
function init() {
  return kit.init("car", undefined, registerNothing);
}
module.exports = { init };
`,
  // A callback passed to a factory that never runs it on its router.
  "api/garage.js": `function registerGarage(router) {
  router.get("/garage", listGarage);
}
module.exports = { registerGarage };
`,
  "api/misc.js": `const plain = require("./plain");
const { registerGarage } = require("./garage");
function init() {
  return plain.init("misc", undefined, registerGarage);
}
module.exports = { init };
`,
  // A function that registers on a router handed to it and is mounted elsewhere keeps its own reading.
  "api/staff.js": `const express = require("express");
const kit = require("./kit");
function registerStaff(router) {
  router.get("/coaches", listCoaches);
}
function init() {
  return kit.init("staff", undefined, registerStaff);
}
const own = express.Router();
registerStaff(own);
express().use("/own", own);
module.exports = { init };
`,
  "api/app.js": `const express = require("express");
const substitutes = require("./substitutes");
const training = require("./training");
const cars = require("./cars");
const misc = require("./misc");
const staff = require("./staff");
const app = express();
app.use("/substitutes", substitutes.init());
app.use("/training", training.init());
app.use("/cars", cars.init());
app.use("/misc", misc.init());
app.use("/staff", staff.init());
`,
};

describe("Express router factory handing its router to a callback", () => {
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), "cd-express-callback-"));
    try {
      for (const [rel, text] of Object.entries(FILES)) {
        await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
        await writeFile(join(dir, "app", rel), text);
      }
      await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      summary = await loadReportSummary(join(dir, "out"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
  const routes = (file: string) => summary.routeMap
    .filter((r) => r.kind === "api" && r.filePath === file)
    .map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`)
    .sort();

  it("a same-file callback's routes take the wrapper's mount", () => {
    expect(routes("api/substitutes.js")).toEqual(["GET /substitutes/:club/:player/bench"]);
  });

  it("a callback from another module takes the mount of the wrapper that hands it on, and no other function of its file does (one nothing calls is dropped as before)", () => {
    expect(routes("api/drills.ts")).toEqual(["GET /training/:club/:player/drills"]);
    expect(routes("api/training.js")).toEqual(["POST /training/:club/:player"]);
  });

  it("the factory keeps one route per wrapper", () => {
    expect(routes("api/kit.js")).toEqual([
      "GET /cars/:club/:player", "GET /staff/:club/:player", "GET /substitutes/:club/:player", "GET /training/:club/:player",
    ]);
  });

  it("a callback the factory never runs on its router, and one that registers nothing, add no prefixed route", () => {
    expect(routes("api/garage.js")).toEqual(["GET /garage"]);
    expect(routes("api/plain.js")).toEqual(["GET /misc/:club"]);
    expect(routes("api/cars.js")).toEqual([]);
  });

  it("a function that registers on a router of its own as well keeps that reading", () => {
    expect(routes("api/staff.js")).toEqual(["GET /own/coaches", "GET /staff/coaches"]);
  });
});

describe("a receiver typed as a router", () => {
  it("proves the router only inside the function whose parameter is typed", async () => {
    const { parseSource } = await import("../../../../parsers/parser-manager.js");
    const { extractExpressRoutes } = await import("./express.js");
    const src = `import type { Router } from "express";
export function registerClubs(router: Router) {
  router.get("/clubs", scoped("read", listClubs));
}
export function loadStandings(router: Fetcher) {
  router.get(STANDINGS_URL, scoped("read", payload));
}
`;
    const tree = await parseSource(src, "typescript" as any, "clubs.ts");
    const routes: Array<{ path: string; declaredIn?: string }> = [];
    extractExpressRoutes(tree.rootNode, routes as never);
    expect(routes.map((r) => `${r.declaredIn} ${r.path}`)).toEqual(["registerClubs /clubs"]);
  });
});
