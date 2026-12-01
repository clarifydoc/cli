import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../../core/analyzer.js";
import { loadReportSummary } from "../../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../../types/analysis.js";

/**
 * A router another module owns, mounted by a function handed it or by a call that yields it: the prefix reaches the
 * router file's routes; a path that is no literal, a call that yields no router and a router file with no route do not.
 */
const FILES: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
  "api/src/mount.js": `function attachRouter(parent, mountPath, child) {
  parent.use(mountPath, child);
}
function mountFixed(child, app) {
  app.use("/fixed", child);
}
module.exports = { attachRouter, mountFixed };
`,
  "api/src/clubs.js": `const express = require("express");
const router = express.Router();
router.get("/list", (req, res) => res.json([]));
function init() {
  return router;
}
module.exports = { init };
`,
  "api/src/players.js": `const express = require("express");
const router = express.Router();
router.get("/roster", (req, res) => res.json([]));
module.exports = router;
`,
  "api/src/cars.js": `const express = require("express");
const router = express.Router();
router.get("/garage", (req, res) => res.json([]));
function init() {
  return { router };
}
module.exports = { init };
`,
  "api/src/staff.js": `const express = require("express");
const router = express.Router();
router.get("/coaches", (req, res) => res.json([]));
module.exports = router;
`,
  "api/src/league.js": `const express = require("express");
const router = express.Router();
router.get("/table", (req, res) => res.json([]));
function init() {
  return router;
}
module.exports = { init };
`,
  "api/src/fixtures.js": `const express = require("express");
function initHome() {
  const router = express.Router();
  router.get("/home-fixtures", (req, res) => res.json([]));
  return router;
}
function initAway() {
  const router = express.Router();
  router.get("/away-fixtures", (req, res) => res.json([]));
  return router;
}
module.exports = { initHome, initAway };
`,
  "api/src/transfers.js": `const express = require("express");
const router = express.Router();
router.get("/window", (req, res) => res.json([]));
module.exports = router;
`,
  "api/src/other.js": `const express = require("express");
const { attachRouter } = require("./mount");
const transfers = require("./transfers");
const router = express.Router();
attachRouter(router, "/transfers", transfers);
module.exports = router;
`,
  "api/src/shirts.js": `const express = require("express");
const router = express.Router();
router.get("/sizes", (req, res) => res.json([]));
module.exports = router;
`,
  "api/src/team.js": `const express = require("express");
const { attachRouter } = require("./mount");
const shirts = require("./shirts");
const app = express();
const router = express.Router();
app.use("/team", router);
attachRouter(router, "/shirts", shirts);
`,
  "api/src/api.js": `const express = require("express");
const { attachRouter, mountFixed } = require("./mount");
const clubs = require("./clubs");
const cars = require("./cars");
const players = require("./players");
const staff = require("./staff");
const fixtures = require("./fixtures");
function init() {
  const router = express.Router();
  attachRouter(router, "/clubs", clubs.init());
  attachRouter(router, "/players", players);
  attachRouter(router, "/staff", require("./staff"));
  attachRouter(router, "/cars", cars.init());
  attachRouter(router, process.env.SEASON, staff);
  mountFixed(players, router);
  attachRouter(router, "/home", fixtures.initHome());
  attachRouter(router, "/away", fixtures.initAway());
  return router;
}
module.exports = { init };
`,
  "api/src/app.js": `const express = require("express");
const api = require("./api");
const league = require("./league");
const other = require("./other");
const app = express();
const versioned = api.init();
app.use("/v1", versioned);
app.use("/league", league.init());
app.use("/other", other);
app.listen(3000);
`,
  "web/package.json": JSON.stringify({ name: "league-web", dependencies: { react: "18.0.0" } }),
  "web/src/clubs.ts": `export function load() { return fetch("/v1/clubs/list"); }
export function loadTable() { return fetch("/league/table"); }
`,
};

describe("Express router mounted by a function or a call", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-express-mounted-"));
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

  const routes = (file: string) => summary.routeMap
    .filter((r) => r.kind === "api" && r.filePath === file)
    .map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`)
    .sort();

  it("a router a call yields is prefixed by the helper's path and by the mount of the router that holds it", () => {
    expect(routes("api/src/clubs.js")).toEqual(["GET /v1/clubs/list"]);
  });

  it("an imported binding and a required module take the helper's path; a parameter path binds the call's literal", () => {
    expect(routes("api/src/players.js")).toEqual(["GET /v1/fixed/roster", "GET /v1/players/roster"]);
    expect(routes("api/src/staff.js")).toEqual(["GET /v1/staff/coaches"]);
  });

  it("a mount of a call's result in the same call chain takes its own path", () => {
    expect(routes("api/src/league.js")).toEqual(["GET /league/table"]);
  });

  it("a callee returning something else, and a path that is no literal, join nothing", () => {
    expect(routes("api/src/cars.js")).toEqual(["GET /garage"]);
  });

  it("two routers one file makes in two functions each take the prefix of the call that returned them", () => {
    expect(routes("api/src/fixtures.js")).toEqual(["GET /v1/away/away-fixtures", "GET /v1/home/home-fixtures"]);
  });

  it("a router mounted by a helper into a router that is itself mounted takes both prefixes", () => {
    expect(routes("api/src/transfers.js")).toEqual(["GET /other/transfers/window"]);
  });

  it("the prefix the parent router is mounted at in the caller's own file comes first", () => {
    expect(routes("api/src/shirts.js")).toEqual(["GET /team/shirts/sizes"]);
  });

  it("no mount row is left in the files that mounted", () => {
    expect(routes("api/src/api.js")).toEqual([]);
    expect(routes("api/src/app.js")).toEqual([]);
  });

  it("links a client call to a prefixed route", () => {
    const urls = (summary.apiRouteLinks ?? []).map((l) => l.url).sort();
    expect(urls).toEqual(["/league/table", "/v1/clubs/list"]);
  });
});

/** Spellings of the same shapes: assigned and keyed returners, an aliased import, a Koa router with its own prefix, unknown outer prefixes. */
const MORE: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0", "koa-router": "12.0.0" } }),
  "api/mount.js": `function attachRouter(parent, path, child) { parent.use(path, child); }
module.exports = { attachRouter };
`,
  "api/kits.js": `const express = require("express");
const router = express.Router();
router.get("/kits", (req, res) => res.json([]));
exports.init = () => router;
`,
  "api/shirts.js": `const express = require("express");
const api = express.Router();
api.get("/shirts", (req, res) => res.json([]));
module.exports = { init: () => api };
`,
  "api/boots.js": `import express from "express";
const router = express.Router();
router.get("/boots", (req, res) => res.json([]));
export function init() { return router; }
`,
  "api/gloves.js": `const express = require("express");
const router = express.Router();
router.get("/gloves", (req, res) => res.json([]));
module.exports = { init() { return router; } };
`,
  "api/club.js": `const express = require("express");
const router = express.Router();
router.get("/list", (req, res) => res.json([]));
function init() { return router; }
module.exports = { init };
`,
  "api/lost.js": `const express = require("express");
const { attachRouter } = require("./mount");
const club = require("./club");
const lost = express.Router();
attachRouter(lost, "/club", club.init());
module.exports = { init: function () { return lost; } };
`,
  "api/wrong.js": `const express = require("express");
const { attachRouter } = require("./mount");
const club = require("./club");
const wrong = express.Router();
attachRouter(wrong, "/club", club.init());
function init() { return wrong; }
module.exports = { init };
`,
  "api/opaque.js": `const express = require("express");
const { attachRouter } = require("./mount");
const kits = require("./kits");
const app = express();
const inner = express.Router();
app.use(process.env.BASE + "/inner", inner);
attachRouter(inner, "/kits", kits.init());
`,
  "api/app.js": `const express = require("express");
const { init: bootsInit } = require("./boots");
const kits = require("./kits");
const shirts = require("./shirts");
const gloves = require("./gloves");
const wrong = require("./wrong");
const lost = require("./lost");
const { attachRouter } = require("./mount");
const app = express();
attachRouter(app, "/kits", kits.init());
attachRouter(app, "/shirts", shirts.init());
attachRouter(app, "/gloves", gloves.init());
attachRouter(app, "/boots", bootsInit());
app.use("/v1", wrong.init());
app.use(process.env.PREFIX + "/lost", lost.init());
`,
  "api/koa.js": `const Router = require("koa-router");
const clubs = require("./koa-clubs");
const router = new Router({ prefix: "/p" });
router.use("/clubs2", clubs.routes());
module.exports = router;
`,
  "api/koa-clubs.js": `const Router = require("koa-router");
const router = new Router();
router.get("/koa-list", async (ctx) => { ctx.body = []; });
module.exports = router;
`,
};

describe("Express mounted routers: other spellings", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-express-mounted2-"));
    for (const [rel, text] of Object.entries(MORE)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const routes = (file: string) => summary.routeMap
    .filter((r) => r.kind === "api" && r.filePath === file)
    .map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`)
    .sort();

  it("a function assigned to exports, held by an object key or written as a method returns its router", () => {
    expect(routes("api/kits.js")).toEqual(["GET /kits/kits"]);
    expect(routes("api/shirts.js")).toEqual(["GET /shirts/shirts"]);
    expect(routes("api/gloves.js")).toEqual(["GET /gloves/gloves"]);
  });

  it("an import renamed where it is imported names the function the module declares", () => {
    expect(routes("api/boots.js")).toEqual(["GET /boots/boots"]);
  });

  it("a Koa router's own prefix stays in front of a mount the reader composed", () => {
    expect(routes("api/koa-clubs.js")).toEqual(["GET /p/clubs2/koa-list"]);
  });

  it("a chain whose outer mount is resolved carries every prefix", () => {
    expect(routes("api/club.js")).toEqual(["GET /v1/club/list"]);
  });

  it("a chain whose outer prefix is no literal, or a router mounted at one, states no partial prefix", () => {
    // `lost` is mounted at a computed prefix: club.js keeps the part that mount would have completed only through wrong.js.
    expect(routes("api/lost.js")).toEqual([]);
  });
});

/** Two routers one file makes in two functions: each mount prefixes only the routes its own function declared. */
const SCOPED: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
  "api/mount.js": `function attachRouter(parent, path, child) { parent.use(path, child); }
module.exports = { attachRouter };
`,
  "api/pitch.js": `const express = require("express");
function init() {
  const router = express.Router();
  router.get("/:id/lines", (req, res) => res.json([]));
  return router;
}
function initSquad() {
  const router = express.Router();
  router.get("/", (req, res) => res.json([]));
  router.delete("/:squadId", (req, res) => res.json([]));
  return router;
}
module.exports = { init, initSquad };
`,
  "api/transfer-routes.js": `const express = require("express");
function initDeals() {
  const router = express.Router();
  router.get("/deals", (req, res) => res.json([]));
  return router;
}
function initWindows() {
  const router = express.Router();
  router.get("/windows", (req, res) => res.json([]));
  return router;
}
module.exports = { initDeals, initWindows };
`,
  "api/shared-routes.js": `const express = require("express");
const router = express.Router();
router.get("/shared", (req, res) => res.json([]));
function initOne() {
  const router = express.Router();
  router.get("/one", (req, res) => res.json([]));
  return router;
}
function initTwo() {
  const router = express.Router();
  router.get("/two", (req, res) => res.json([]));
  return router;
}
module.exports = { initOne, initTwo };
`,
  "api/dynamic-routes.js": `const express = require("express");
function initFirst() {
  const router = express.Router();
  router.get("/first", (req, res) => res.json([]));
  return router;
}
function initSecond() {
  const router = express.Router();
  router.get("/second", (req, res) => res.json([]));
  return router;
}
module.exports = { initFirst, initSecond };
`,
  "api/kinds.js": `const express = require("express");
function init(kind) {
  const router = express.Router();
  router.get("/", (req, res) => res.json([kind]));
  router.get("/:id", (req, res) => res.json([kind]));
  return router;
}
module.exports = { init };
`,
  "api/clubs.js": `const kinds = require("./kinds");
function init() {
  return kinds.init("club");
}
module.exports = { init };
`,
  "api/cars.js": `const kinds = require("./kinds");
function init() {
  const router = kinds.init("car");
  router.post("/:id/service", (req, res) => res.json([]));
  return router;
}
module.exports = { init };
`,
  "api/kind-routes.js": `const express = require("express");
const kinds = require("./kinds");
function initKind(kind) {
  const router = kinds.init(kind);
  router.post("/:id/run", (req, res) => res.json([kind]));
  return router;
}
function initMatches() {
  return initKind("match");
}
function initTrainings() {
  return initKind("training");
}
module.exports = { initMatches, initTrainings };
`,
  "api/garage.js": `const helpers = require("./helpers");
function init() {
  return helpers.init("garage");
}
module.exports = { init };
`,
  "api/helpers.js": `function init(name) {
  return { name };
}
module.exports = { init };
`,
  "api/api.js": `const express = require("express");
const { attachRouter } = require("./mount");
const pitch = require("./pitch");
const clubs = require("./clubs");
const cars = require("./cars");
const garage = require("./garage");
const kindRoutes = require("./kind-routes");
const transferRoutes = require("./transfer-routes");
const sharedRoutes = require("./shared-routes");
const dynamicRoutes = require("./dynamic-routes");
function init() {
  const router = express.Router();
  attachRouter(router, "/pitches", pitch.init());
  attachRouter(router, "/squads", pitch.initSquad());
  attachRouter(router, "/deals", transferRoutes.initDeals());
  attachRouter(router, "/windows", transferRoutes.initWindows());
  attachRouter(router, "/one", sharedRoutes.initOne());
  attachRouter(router, "/two", sharedRoutes.initTwo());
  attachRouter(router, "/clubs", clubs.init());
  attachRouter(router, "/cars", cars.init());
  attachRouter(router, "/garage", garage.init());
  attachRouter(router, "/matches", kindRoutes.initMatches());
  attachRouter(router, "/trainings", kindRoutes.initTrainings());
  attachRouter(router, "/first", dynamicRoutes.initFirst());
  attachRouter(router, process.env.SEASON, dynamicRoutes.initSecond());
  return router;
}
module.exports = { init };
`,
  "api/app.js": `const express = require("express");
const api = require("./api");
const app = express();
app.use("/v1", api.init());
`,
};

describe("Express routers two functions of one file return", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-express-scoped-"));
    for (const [rel, text] of Object.entries(SCOPED)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const routes = (file: string) => summary.routeMap
    .filter((r) => r.kind === "api" && r.filePath === file)
    .map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`)
    .sort();

  it("each mount prefixes only the routes its own function declared", () => {
    expect(routes("api/pitch.js")).toEqual(["DELETE /v1/squads/:squadId", "GET /v1/pitches/:id/lines", "GET /v1/squads"]);
  });

  it("a returner other than init named on a module object joins like init", () => {
    expect(routes("api/transfer-routes.js")).toEqual(["GET /v1/deals/deals", "GET /v1/windows/windows"]);
  });

  it("a file whose routers share a route declared outside both functions stays as written", () => {
    expect(routes("api/shared-routes.js")).toEqual(["GET /one", "GET /shared", "GET /two"]);
  });

  it("a mount whose path is no literal leaves its function's routes as written", () => {
    expect(routes("api/dynamic-routes.js")).toEqual(["GET /second", "GET /v1/first/first"]);
  });

  it("a function returning what another module's returner returns takes the mount, and so do that module's routes", () => {
    expect(routes("api/kinds.js")).toEqual([
      "GET /v1/cars", "GET /v1/cars/:id", "GET /v1/clubs", "GET /v1/clubs/:id",
      "GET /v1/matches", "GET /v1/matches/:id", "GET /v1/trainings", "GET /v1/trainings/:id",
    ]);
    expect(routes("api/cars.js")).toEqual(["POST /v1/cars/:id/service"]);
  });

  it("a function returning what an imported function that returns no router returns joins nothing", () => {
    expect(routes("api/helpers.js")).toEqual([]);
    expect(routes("api/garage.js")).toEqual([]);
  });

  it("a function returning what another function of its file returns takes that function's routes", () => {
    expect(routes("api/kind-routes.js")).toEqual(["POST /v1/matches/:id/run", "POST /v1/trainings/:id/run"]);
  });
});

/** A file holding a wrapper and a router function of its own: each mount reaches only its function's routes. */
const MIXED: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
  "api/kinds.js": `const express = require("express");
function init(kind) {
  const router = express.Router();
  router.get("/list", (req, res) => res.json([kind]));
  return router;
}
module.exports = { init };
`,
  "api/wrapper.js": `const express = require("express");
const kinds = require("./kinds");
function init() {
  return kinds.init("club");
}
function adminRouter() {
  const router = express.Router();
  router.get("/admin", (req, res) => res.json([]));
  return router;
}
module.exports = { init, adminRouter };
`,
  "api/app.js": `const express = require("express");
const wrapper = require("./wrapper");
const app = express();
app.use("/club", wrapper.init());
app.use("/ctl", wrapper.adminRouter());
`,
};

/** Many wrappers over one factory file: the passes read each function once, not once per wrapper. */
const MANY = 2000;
const BULK: Record<string, string> = {
  "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0" } }),
  "api/big.js": `const express = require("express");
${Array.from({ length: MANY }, (_, i) => `function init${i}() { const r = express.Router(); r.get("/p${i}", h); return r; }`).join("\n")}
`,
  "api/w.js": `const big = require("./big");
${Array.from({ length: MANY }, (_, i) => `function init${i}() { return big.init${i}(); }`).join("\n")}
`,
  "api/app.js": `const express = require("express");
const w = require("./w");
const app = express();
${Array.from({ length: 100 }, (_, i) => `app.use("/a${i}", w.init${i}());`).join("\n")}
`,
};

describe("Express wrapper beside a router function of its own", () => {
  const run = async (files: Record<string, string>) => {
    const dir = await mkdtemp(join(tmpdir(), "cd-express-mixed-"));
    try {
      for (const [rel, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
        await writeFile(join(dir, "app", rel), text);
      }
      await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      return await loadReportSummary(join(dir, "out"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const routesOf = (summary: ProjectAnalysis, file: string) => summary.routeMap
    .filter((r) => r.kind === "api" && r.filePath === file)
    .map((r) => `${r.httpMethod ?? "ANY"} ${r.path}`)
    .sort();

  it("a mount of the wrapper does not prefix the file's other router, and the other way round", async () => {
    const summary = await run(MIXED);
    expect(routesOf(summary, "api/kinds.js")).toEqual(["GET /club/list"]);
    expect(routesOf(summary, "api/wrapper.js")).toEqual(["GET /ctl/admin"]);
  }, 180_000);

  it("a file of two thousand wrappers is read in seconds", async () => {
    const t0 = Date.now();
    const summary = await run(BULK);
    expect(routesOf(summary, "api/big.js")).toHaveLength(MANY);
    expect(routesOf(summary, "api/big.js")).toContain("GET /a99/p99");
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 120_000);
});
