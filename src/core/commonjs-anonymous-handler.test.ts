import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A module that is one function without a name (`module.exports = async (req, res) => …`): the function is the module's
 * default, a route handed the module reaches it, and through it the table. `legacy/names.js` is the namesake decoy.
 */
const handler = (assign: string, query: string): string => `const Club = require("../models/club");\n${assign}async (req, res) => {\n  await Club.${query};\n}`;
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league", dependencies: { express: "4.18.0", mongoose: "7.0.0" } }),
  "models/club.js": `const mongoose = require("mongoose");
const clubSchema = new mongoose.Schema({ name: String });
module.exports = mongoose.model("Club", clubSchema);
`,
  "lib/guard.js": `function asyncWrap(fn) { return (req, res, next) => fn(req, res, next).catch(next); }
module.exports = { asyncWrap };
`,
  "api/listClubs.js": `${handler("module.exports = ", "find()")};\n`,
  "api/createClub.js": `const Club = require("../models/club");
module.exports = function (req, res) {
  return Club.create(req.body);
};
module.exports.describe = function () { return "club"; };
`,
  "api/renameClub.js": `const { asyncWrap } = require("../lib/guard");\n${handler("module.exports = asyncWrap(", "updateOne({})")});\n`,
  "api/sellClub.js": `${handler("exports = module.exports = ", "updateMany({})")};\n`,
  "api/removeClub.js": `const Club = require("../models/club");
module.exports = async function dropClub(req, res) {
  await Club.deleteOne({});
};
`,
  "api/stadium.js": `const store = require("./stadium-store");
const Club = require("../models/club");
async function list(req, res) { await Club.deleteMany({}); }
async function sell(req, res) { await Club.deleteMany({}); }
async function shut(req, res) { res.json(await Club.find()); }
module.exports = { list: store.fetchAll, sell: shut };
`,
  "api/stadium-store.js": `exports.fetchAll = (req, res) => { res.end(); };\n`,
  "api/whistle.js": `const Club = require("../models/club");
function blow() { return 1; }
module.exports = async (req, res) => { await Club.deleteMany({}); blow(); };
`,
  "stadium-routes.js": `const express = require("express");
const stadium = require("./api/stadium");
const { list, sell } = require("./api/stadium");
const blow = require("./api/whistle");
const router = express.Router();
router.get("/stadium", stadium.list);
router.get("/stadium/named", list);
router.delete("/stadium", stadium.sell);
router.delete("/stadium/named", sell);
router.post("/whistle", blow);
function restart(req, res) { return blow(req, res); }
module.exports = { router, restart };
`,
  "svc/players.js": `const Club = require("../models/club");
exports.pick = async (req, res) => { res.json(await Club.find()); };
`,
  "svc/cars.js": `const Club = require("../models/club");
exports.park = async (req, res) => { res.json(await Club.find()); };
`,
  "mount.js": `const players = require("./svc/players");
const cars = require("./svc/cars");
module.exports = (app) => {
  app.get("/players", players.pick);
  app.get("/cars", (req, res) => cars.park(req, res));
};
`,
  "legacy/names.js": `function listClubs() { return []; }
function createClub() { return 0; }
function renameClub() { return 0; }
function sellClub() { return 0; }
function removeClub() { return 0; }
module.exports = { listClubs, createClub, renameClub, sellClub, removeClub };
`,
  "routes.js": `const express = require("express");
const listClubs = require("./api/listClubs");
const createClub = require("./api/createClub");
const renameClub = require("./api/renameClub");
const sellClub = require("./api/sellClub");
const removeClub = require("./api/removeClub");
const router = express.Router();
router.get("/clubs", listClubs);
router.post("/clubs", createClub);
router.put("/clubs", renameClub);
router.patch("/clubs", sellClub);
router.delete("/clubs", removeClub);
module.exports = router;
`,
  "season.js": `const listClubs = require("./api/listClubs");
const createClub = require("./api/createClub");
function openSeason(req, res) {
  createClub.describe();
  return listClubs(req, res);
}
function handedIn(listClubs) {
  return listClubs();
}
module.exports = { openSeason, handedIn };
`,
};

let root: string;
let result: ProjectAnalysis;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "commonjs-anonymous-"));
  for (const [rel, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
  const out = join(root, ".out");
  await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false });
  result = await loadReportSummary(out);
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const linked = (symbol: string): string[] =>
  result.symbolLinks!
    .filter((l) => l.sourceSymbol === symbol)
    .map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol} ${l.confidence}`)
    .sort();

/** The routes a change of `file` can reach. */
const impacted = (file: string): string[] =>
  (result.blastRadius?.find((b) => b.filePath === file)?.traceImpact?.routes ?? []).map((r) => `${r.method} ${r.path}`).sort();

describe("a CommonJS module that is one function without a name", () => {
  it("is the handler of the route it is handed to, plain, behind a wrapper or through a chained assignment", () => {
    expect(linked("route:GET /clubs")).toEqual(["listClubs -> api/listClubs.js:default EXTRACTED"]);
    expect(linked("route:POST /clubs")).toEqual(["createClub -> api/createClub.js:default EXTRACTED"]);
    expect(linked("route:PUT /clubs")).toEqual(["renameClub -> api/renameClub.js:default EXTRACTED"]);
    expect(linked("route:PATCH /clubs")).toEqual(["sellClub -> api/sellClub.js:default EXTRACTED"]);
  });
  it("is reached under the name the requirer gives it where the function has another", () => {
    expect(linked("route:DELETE /clubs")).toEqual(["removeClub -> api/removeClub.js:dropClub EXTRACTED"]);
  });
  it("carries each route to its table", () => {
    const flows = (result.dataFlows ?? []).filter((f) => f.entryKind === "route" && f.entryLabel.endsWith(" /clubs")).map((f) => `${f.entryLabel} ${f.effect} ${f.resource}`).sort();
    expect(flows).toEqual(["DELETE /clubs db-write Club", "GET /clubs db Club", "PATCH /clubs db-write Club", "POST /clubs db-write Club", "PUT /clubs db-write Club"]);
  });
  it("is what a call of the required name runs, beside a member set on it, and never a parameter of that name", () => {
    expect(linked("openSeason")).toEqual(["createClub.describe -> api/createClub.js:describe EXTRACTED", "listClubs -> api/listClubs.js:default EXTRACTED"]);
    expect(linked("handedIn")).toEqual([]);
  });
  it("is what a route and a call reach beside a private function of the required name", () => {
    expect(linked("route:POST /whistle")).toEqual(["blow -> api/whistle.js:default EXTRACTED"]);
    expect(linked("restart")).toEqual(["blow -> api/whistle.js:default EXTRACTED"]);
    expect(result.symbolLinks!.filter((l) => l.sourceFile === "stadium-routes.js" && l.sourceSymbol === "(reference)" && l.callName === "blow").map((l) => l.targetSymbol)).toEqual(["default"]);
  });
  it("is what a change of its file reaches", () => {
    expect(impacted("api/whistle.js")).toEqual(["POST /whistle"]);
    expect(impacted("api/listClubs.js")).toEqual(["GET /clubs"]);
  });
});

describe("a route handed a member the module exports for another value", () => {
  it("reaches that value, by the member and by the name, and never a private function of the name", () => {
    expect(linked("route:DELETE /stadium")).toEqual(["stadium.sell -> api/stadium.js:shut INFERRED"]);
    expect(linked("route:DELETE /stadium/named")).toEqual(["sell -> api/stadium.js:shut EXTRACTED"]);
    expect([...linked("route:GET /stadium"), ...linked("route:GET /stadium/named")].filter((l) => l.includes("stadium.js:list"))).toEqual([]);
    expect(result.dataFlows!.filter((f) => f.effect === "db-write" && f.entryLabel.includes("/stadium"))).toEqual([]);
  });
});

describe("a mount function without a name", () => {
  it("does not give a file it hands to one route the other routes", () => {
    expect(impacted("svc/players.js")).toEqual(["GET /players"]);
    expect(impacted("svc/cars.js")).toEqual(["GET /cars"]);
  });
});
