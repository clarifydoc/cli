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

  it("two routers one file makes in two functions are left as written: the pass prefixes a whole file", () => {
    expect(routes("api/src/fixtures.js")).toEqual(["GET /away-fixtures", "GET /home-fixtures"]);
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
