import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/** A contract row a code route already serves is not joined to a function that only shares the name its path spells. */
const FILES: Record<string, string> = {
  "docs/openapi.yaml": `openapi: 3.0.0
info: {title: League, version: "1.0"}
paths:
  /api/v1/clubs/{id}:
    delete:
      operationId: clubDelete
      responses: {"200": {description: ok}}
  /api/v1/players:
    get:
      operationId: playerList
      responses: {"200": {description: ok}}
  /api/v1/seasons/{id}:
    delete:
      operationId: seasonDelete
      responses: {"200": {description: ok}}
  /api/v1/stadiums:
    get:
      operationId: listStadiums
      responses: {"200": {description: ok}}
  /transfers/{id}/approve:
    post:
      operationId: approveTransfer
      responses: {"200": {description: ok}}
  /api/v1/imports/csv/run:
    post:
      operationId: runCsvImport
      responses: {"200": {description: ok}}
  /api/v1/referees:
    get:
      operationId: loadReferee
      responses: {"200": {description: ok}}
  /api/v1/matches/{id}:
    get:
      operationId: loadMatch
      responses: {"200": {description: ok}}
  /rest/transfers/{id}/sign:
    post:
      operationId: createTransfer
      responses: {"200": {description: ok}}
  /api/v1/kits/{id}:
    get:
      operationId: loadKit
      responses: {"200": {description: ok}}
  /api/v3/leagues:
    get:
      operationId: listLeagues
      responses: {"200": {description: ok}}
  /api/v1/squads/{id}:
    get:
      operationId: loadSquad
      responses: {"200": {description: ok}}
`,
  "server/app.js": `const express = require("express");
const app = express();
function destroyClub(req, res) { res.send("ok"); }
app.delete("/api/v1/clubs/:id", destroyClub);
function loadMatch(req, res) { res.send("ok"); }
app.get("/api/v1/matches/:id", loadMatch);
function dropSeason(req, res) { res.send("ok"); }
function dropSeasonV2(req, res) { res.send("ok"); }
app.delete("/api/v1/seasons/:id", dropSeason);
app.delete("/api/v2/seasons/:id", dropSeasonV2);
function stadiumIndex(req, res) { res.send("ok"); }
app.get("/api/v1/stadiums", stadiumIndex);
function approveIt(req, res) { res.send("ok"); }
app.post("/api/v1/transfers/:id/approve", approveIt);
function runImport(req, res) { res.send("ok"); }
app.post("/api/v1/imports/:kind/run", runImport);
function signTransfer(req, res) { res.send("ok"); }
app.post("/transfers/:id/sign", signTransfer);
function kitById(req, res) { res.send("ok"); }
app.get("/api/v1/kits/([0-9]+)$", kitById);
function leagueIndex(req, res) { res.send("ok"); }
app.get("/api/v2/leagues", leagueIndex);
module.exports = app;
`,
  // Its paths hold a constant no file states: no URL names them.
  "scouting/SquadsController.cs": `using Microsoft.AspNetCore.Mvc;

[ApiController]
[Route("api/" + Paths.Region + "/squads")]
public class SquadsController : ControllerBase
{
    [HttpGet("{id?}")]
    public IActionResult Squads(int? id) => Ok();
}
`,
  // A test-support service under production sources (real-repo FP): its handler shares the operation's name, at another path.
  "server/seed.js": `const express = require("express");
const seed = express();
function createTransfer(req, res) { res.send("ok"); }
seed.post("/test/transfers/:id/seed", createTransfer);
module.exports = seed;
`,
  // A handler of a route elsewhere in the service, the row's path-derived name.
  "server/players.js": `const express = require("express");
const legacy = express();
function getPlayers(req, res) { res.send("ok"); }
legacy.get("/legacy/players", getPlayers);
module.exports = legacy;
`,
  "web/clubs.js": `export function deleteClubs(ids) { return ids.length; }
export function deleteSeasons(ids) { return ids.length; }
export function listStadiums() { return []; }
export function postApprove() { return 1; }
export function postRun() { return 1; }
export function loadReferee() { return 1; }
export function loadKit() { return 1; }
export function listLeagues() { return []; }
export function loadSquad() { return 1; }
`,
};

describe("spec join beside a code route of the same method and path", () => {
  let dir: string;
  let links: Array<{ sourceSymbol: string; targetFile: string; targetSymbol: string; strategy?: string }>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-spec-twin-"));
    for (const [p, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "src", p)), { recursive: true });
      await writeFile(join(dir, "src", p), text);
    }
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    links = (await loadReportSummary(join(dir, "out"))).symbolLinks ?? [];
  });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("does not join the served contract row to a namesake client function", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:DELETE /api/v1/clubs/{id}")).toEqual([]);
  });

  it("counts twins as the row pairing does: the one serving the path's own API version (v1 beside v2)", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:DELETE /api/v1/seasons/{id}")).toEqual([]);
  });

  it("does not join an operation id to a client function when a code route serves the row", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:GET /api/v1/stadiums")).toEqual([]);
  });

  it("finds the twin of a row written without the base the code serves under", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:POST /transfers/{id}/approve")).toEqual([]);
  });

  it("finds the twin behind a parameter segment of the code row", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:POST /api/v1/imports/csv/run")).toEqual([]);
  });

  it("finds the twin whose path the code writes as a regular expression, closed by an anchor", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:GET /api/v1/kits/{id}")).toEqual([]);
  });

  it("takes no row of another API version, nor one whose path holds a constant nothing states, for the twin", () => {
    expect(links.filter((l) => l.strategy === "spec-join" && /leagues|squads/.test(l.sourceSymbol)).map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`).sort()).toEqual([
      "route:GET /api/v1/squads/{id} -> loadSquad",
      "route:GET /api/v3/leagues -> listLeagues",
    ]);
  });

  it("keeps the operation-id join of a row no code serves", () => {
    expect(links.some((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:GET /api/v1/referees" && l.targetSymbol === "loadReferee")).toBe(true);
  });

  it("does not join an operation id to a namesake handler at another path when a code route serves the row's path", () => {
    expect(links.filter((l) => l.strategy?.startsWith("spec-join") && l.sourceSymbol === "route:POST /rest/transfers/{id}/sign")).toEqual([]);
  });

  it("still joins the operation's own id beside the code route", () => {
    expect(links.some((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:GET /api/v1/matches/{id}" && l.targetFile === "server/app.js" && l.targetSymbol === "loadMatch")).toBe(true);
  });

  it("still joins a contract row no code serves", () => {
    expect(links.some((l) => l.strategy === "spec-join" && l.sourceSymbol === "route:GET /api/v1/players" && l.targetSymbol === "getPlayers")).toBe(true);
  });
});
