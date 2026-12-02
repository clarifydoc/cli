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

/**
 * The wrapper's own routes on a router held from the factory call, a function written in place where the factory runs
 * its parameter, and a member of an imported module handed there: all take the wrapper's mounts, with a handler that is
 * a call (`scoped("read", fn)`) too, which the reader keeps only on a receiver it can prove a router.
 */
const HELD: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
  "api/kit.ts": `import express, { type Router } from "express";
export function init(kind: string, filter?: unknown, extra?: (router: Router) => void) {
  const router = express.Router();
  extra?.(router);
  router.get("/:club/:player", scoped("read", showPlayer));
  return router;
}
`,
  "api/bench.ts": `import type { Request, Response } from "express";
import * as kit from "./kit.js";
export function init() {
  const router = kit.init("bench", undefined, (r) => {
    r.get("/:club/:player/bench", guard, scoped("read", listBench));
  });
  router.post("/:club/:player", scoped("write", signPlayer));
  return router;
}
`,
  "api/drill.ts": `import type { Request, Response } from "express";
import * as kit from "./kit.js";
import * as drills from "./drills.js";
export function init() {
  return kit.init("drill", undefined, drills.registerDrills);
}
`,
  "api/drills.ts": `import type { Router } from "express";
export function registerDrills(router: Router) {
  router.get("/:club/drills", scoped("read", listDrills));
}
`,
  // A same-file wrapper with a parameter, an in-place callback and a held router, reached through a function of the file.
  "api/cars.ts": `import type { Request, Response } from "express";
import * as kit from "./kit.js";
function initCategory(category: string) {
  const router = kit.init("car", (c: string) => c === category, (r) => {
    r.get("/:car/wheels", scoped("read", wheels));
  });
  router.post("/:car", scoped("write", buyCar));
  return router;
}
export function initSports() {
  return initCategory("sport");
}
`,
  // Decoys: a function that returns no router, and an arrow handed to a function that never runs it on a router.
  "api/garage.ts": `import type { Request, Response } from "express";
import * as util from "./util.js";
export function init() {
  const router = util.makeThing("garage", (r: unknown) => {
    r.get("/inline-decoy", scoped("read", listGarage));
  });
  router.get("/own-decoy", scoped("read", listGarage));
  return router;
}
`,
  "api/plain.ts": `import express from "express";
export function init(kind: string, extra?: (r: unknown) => void) {
  const router = express.Router();
  router.get("/:club", scoped("read", showClub));
  return router;
}
`,
  "api/misc.ts": `import type { Request, Response } from "express";
import * as plain from "./plain.js";
export function init() {
  const router = plain.init("misc", (r) => {
    r.get("/never-run", scoped("read", listMisc));
  });
  return router;
}
`,
  // Decoys: a `Router` that is no Express one, a router of another name inside the callback, two callbacks on one line.
  "api/client.ts": `import { Router } from "vue-router";
import { makeClient, PATHS } from "./util.js";
export function buildApi() {
  const api = makeClient("x");
  api.get(PATHS.CLUBS, scoped("read", loadClubs));
  return api;
}
export function wire() {
  makeClient("y", undefined, (c: any) => c.get(PATHS.MATCHES, scoped("read", loadMatches)));
}
`,
  "api/client2.ts": `import { Router } from "react-router";
import { makeClient, PATHS } from "./util.js";
export function wire() {
  makeClient("z", undefined, (c: any) => c.get(PATHS.PLAYERS, scoped("read", loadPlayers)));
}
`,
  "api/foreign.ts": `import express from "express";
import * as kit from "./kit.js";
const outer = express.Router();
export function init() {
  return kit.init("foreign", undefined, (r) => {
    outer.get("/outer", scoped("read", listOuter));
    r.get("/mine", scoped("read", listMine));
  });
}
`,
  "api/pair.ts": `import type { Request } from "express";
import * as kit from "./kit.js";
export function init() {
  return kit.init("pair", (q) => q.get("/unrun", scoped("read", u)), (r) => r.get("/run", scoped("read", v)));
}
`,
  "api/util.ts": `export const PATHS = { CLUBS: "/clubs", MATCHES: "/matches", PLAYERS: "/players" };
export function makeClient(kind: string, a?: unknown, b?: unknown) { return { get(..._x: unknown[]) {} }; }
export function makeThing(kind: string, setup: unknown) {
  return { kind, setup };
}
`,
  "api/app.ts": `import express from "express";
import * as bench from "./bench.js";
import * as drill from "./drill.js";
import * as cars from "./cars.js";
import * as garage from "./garage.js";
import * as misc from "./misc.js";
import * as foreign from "./foreign.js";
import * as pair from "./pair.js";
const app = express();
app.use("/bench", bench.init());
app.use("/drill", drill.init());
app.use("/sports", cars.initSports());
app.use("/garage", garage.init());
app.use("/misc", misc.init());
app.use("/foreign", foreign.init());
app.use("/pair", pair.init());
`,
};

describe("routes on a router held from a factory call, and callbacks written in place", () => {
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), "cd-express-held-"));
    try {
      for (const [rel, text] of Object.entries(HELD)) {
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

  it("the wrapper's own route on the held router and its in-place callback take the mount", () => {
    expect(routes("api/bench.ts")).toEqual(["GET /bench/:club/:player/bench", "POST /bench/:club/:player"]);
  });

  it("a member of an imported module handed to the factory takes the wrapper's mount", () => {
    expect(routes("api/drills.ts")).toEqual(["GET /drill/:club/drills"]);
  });

  it("a wrapper with a parameter reached through a function of its file takes the mount of that function's callers", () => {
    expect(routes("api/cars.ts")).toEqual(["GET /sports/:car/wheels", "POST /sports/:car"]);
  });

  it("the factory has one route per wrapper", () => {
    expect(routes("api/kit.ts")).toEqual(["GET /bench/:club/:player", "GET /drill/:club/:player", "GET /sports/:club/:player"]);
  });

  it("a receiver from a function that returns no router, and a callback the factory never runs, get no prefix", () => {
    expect(routes("api/garage.ts").every((r) => !r.includes("/garage/"))).toBe(true);
    expect(routes("api/misc.ts").every((r) => !r.includes("/misc/never-run"))).toBe(true);
  });

  it("a Router of a client-side package proves nothing: a client held in a variable or an argument is no router", () => {
    expect(routes("api/client.ts")).toEqual([]);
    expect(routes("api/client2.ts")).toEqual([]);
  });

  it("only the calls on the callback's own parameter take the mount, and not when two callbacks share the line", () => {
    // The other router's route is no wrapper route, so the file's mount is not read at all: nothing gets a prefix it may not have.
    expect(routes("api/foreign.ts")).not.toContain("GET /foreign/outer");
    expect(routes("api/pair.ts").some((r) => r.includes("/pair/unrun"))).toBe(false);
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
