import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

/**
 * What a name means is asked at its line wherever a function imports it for itself (`ImportInfo.scope`): a route's
 * handler, a constructed class, a receiver's type, an export of the file's own. `senior.js` and `youth.js` state the
 * same names, so every wrong answer is a link to the other one.
 */
const FILES: Record<string, string> = {
  "package.json": `{ "name": "league-tools", "version": "1.0.0", "main": "src/app.js", "dependencies": { "express": "4", "pg": "8" } }\n`,
  "src/senior.js": `function kickOff(club) { return club; }
function finalWhistle() { return 1; }
class Player { transfer(to) { return to; } }
module.exports = { kickOff, finalWhistle, Player };
`,
  "src/youth.js": `function kickOff() { return "youth"; }
function warmUp() { return 2; }
class Player { transfer(to) { return [to]; } }
module.exports = { kickOff, warmUp, Player };
`,
  // Route handlers and mounted routers.
  "src/clubs-page.js": `exports.list = (req, res) => res.json([1]);\n`,
  "src/cars-page.js": `exports.list = (req, res) => res.json([2]);\n`,
  "src/clubs-router.js": `const router = require("express").Router();
router.get("/matches", (req, res) => res.json([]));
module.exports = router;
`,
  "src/cars-router.js": `const router = require("express").Router();
router.get("/garages", (req, res) => res.json([]));
module.exports = router;
`,
  "src/app.js": `const app = require("express")();
function clubs() {
  const { list } = require("./clubs-page");
  app.get("/api/clubs", list);
}
function cars() {
  const { list } = require("./cars-page");
  app.get("/api/cars", list);
}
function mountCars() {
  const router = require("./cars-router");
  app.use("/cars", router);
}
function mountClubs() {
  const router = require("./clubs-router");
  app.use("/league", router);
}
clubs(); cars(); mountCars(); mountClubs();
require("./season-page").show();
const whole = require("./whole");
app.get("/api/whole", whole.beginWhole);
`,
  // A module with a default and members, loaded whole.
  "src/season.js": `module.exports = season;
function season() { return 1; }
module.exports.finish = closeSeason;
function closeSeason() { return 2; }
`,
  "src/cup.ts": `export default function cup() { return 1; }
export function drawRound() { return 2; }
export function unseeded() { return 3; }
`,
  "src/season-page.js": `const season = require("./season");
function show() { return season() + season.finish() + rounds().length; }
function rounds() {
  const cup = require("./cup");
  return Object.values(cup).map((round) => round());
}
module.exports = { show };
`,
  // Constructions and receivers, the two modules asked in either order.
  "src/senior-first.js": `function senior() {
  const { Player } = require("./senior");
  const player = new Player();
  return player.transfer("a");
}
function youth() {
  const { Player } = require("./youth");
  const player = new Player();
  return player.transfer("b");
}
module.exports = { senior, youth };
`,
  "src/youth-first.js": `function youth() {
  const { Player } = require("./youth");
  return new Player().transfer("b");
}
function senior() {
  const { Player } = require("./senior");
  return new Player().transfer("a");
}
module.exports = { senior, youth };
`,
  "src/sibling.js": `function load() {
  const { Player } = require("./senior");
  return new Player();
}
function unbound() {
  const player = new Player();
  return player.transfer("c");
}
function handed(Player) {
  return new Player().transfer("d");
}
module.exports = { load, unbound, handed };
`,
  "src/shadow.js": `const { Player } = require("./senior");
function own() {
  const { Player } = require("./youth");
  return new Player().transfer("a");
}
function outer() { return new Player().transfer("b"); }
module.exports = { own, outer };
`,
  // A nearer value of the name, and two values of one \`var\`.
  "src/nearer.js": `function branch(flag, make) {
  const { kickOff } = require("./senior");
  if (flag) {
    const kickOff = make();
    return kickOff();
  }
  return kickOff();
}
function dotted(flag, make) {
  const youth = require("./youth");
  if (flag) {
    const youth = make();
    return youth.kickOff();
  }
  return null;
}
function eitherBranch(flag) {
  if (flag) { var squad = require("./senior"); } else { var squad = require("./youth"); }
  return squad.kickOff();
}
module.exports = { branch, dotted, eitherBranch };
`,
  "src/spaced.js": `function warm() {
  const { warmUp } = require ("./youth");
  return warmUp();
}
module.exports = { warm };
`,
  "src/fallback.js": `function warm() {
  const { warmUp = require("./youth").warmUp } = require("./senior");
  return warmUp();
}
module.exports = { warm };
`,
  // The file's own export object.
  "src/own.js": `const youth = require("./youth");
function openSeason() { return 1; }
function other() { return 2; }
function secret() { return 3; }
function kickOff() { return 4; }
class Cup { save() { return 5; } load() { return 6; } }
exports.kickOff = other;
module.exports.begin = openSeason;
exports.warmUp = youth.warmUp;
exports.run = function () {
  exports.kickOff();
  module.exports.begin();
  exports.secret();
  exports.save();
  exports.warmUp();
};
`,
  // Statements handed to a wrapper.
  "src/db.js": `const { Pool } = require("pg");
const pool = new Pool();
exports.query = (sql, args) => pool.query(sql, args);
exports.execute = function (sql) { return pool.query(sql); };
exports.listClubs = () => exports.query("SELECT * FROM clubs");
exports.saveClub = () => module.exports.execute("INSERT INTO players (id) VALUES (1)");
`,
  "src/cars-store.js": `function listCars() {
  const db = require("./db");
  return db.query("SELECT * FROM cars");
}
function listGarages() {
  const { query } = require("./db");
  return query("SELECT * FROM garages");
}
module.exports = { listCars, listGarages };
`,
  // A handler the module only passes on under another name.
  "src/whole.js": `function openWhole() { return 1; }
module.exports = { beginWhole: openWhole };
`,
  // The same scoping in a language whose imports bind in a function too.
  "py/senior.py": `class Player:\n    def transfer(self, to):\n        return to\n\n    @staticmethod\n    def scout(club):\n        return club\n`,
  "py/youth.py": `class Player:\n    def transfer(self, to):\n        return [to]\n\n    @staticmethod\n    def scout(club):\n        return [club]\n`,
  "py/squad.py": `def senior():
    from senior import Player
    player = Player()
    return player.transfer("a")


def youth():
    from youth import Player
    player = Player()
    return player.transfer("b")
`,
  "py/renamed.py": `from senior import Player


def both():
    from youth import Player as YouthPlayer
    YouthPlayer.scout("a")
    return Player.scout("b")
`,
};

let root: string;
let result: ProjectAnalysis;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "scoped-require-bindings-"));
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

/** Every call and construction of `symbol`, as `<target file>:<target symbol>` per source line. */
const reached = (file: string, symbol: string): string[] =>
  result.symbolLinks!
    .filter((l) => l.sourceFile === file && l.sourceSymbol === symbol && (l.relation === "calls" || l.relation === "instantiates"))
    .map((l) => `${l.sourceLine} ${l.targetFile}:${l.targetSymbol}`)
    .sort();
const files = (file: string, symbol: string): string[] => [...new Set(reached(file, symbol).map((r) => r.replace(/^\d+ |:.*$/g, "")))];

describe("a route bound through a function's own require", () => {
  const led = (line: number): string[] => [...new Set(result.symbolLinks!.filter((l) => l.sourceFile === "src/app.js" && l.sourceLine === line && l.targetFile !== "src/app.js").map((l) => l.targetFile))];
  it("runs the handler of the module that function loads", () => {
    expect([led(4), led(8)]).toEqual([["src/clubs-page.js"], ["src/cars-page.js"]]);
  });
  it("mounts the router of the module that function loads", () => {
    expect([led(12), led(16)]).toEqual([["src/cars-router.js"], ["src/clubs-router.js"]]);
  });
});

describe("a class bound by a function's own require", () => {
  it("is that function's, construction and receiver alike, in either order", () => {
    for (const file of ["src/senior-first.js", "src/youth-first.js"]) {
      expect(files(file, "senior")).toEqual(["src/senior.js"]);
      expect(files(file, "youth")).toEqual(["src/youth.js"]);
      expect(reached(file, "senior").some((r) => r.endsWith("Player.transfer"))).toBe(true);
      expect(reached(file, "youth").some((r) => r.endsWith("Player.transfer"))).toBe(true);
    }
  });
  it("is no sibling's, constructed or called on", () => {
    expect(files("src/sibling.js", "load")).toEqual(["src/senior.js"]);
    expect(reached("src/sibling.js", "unbound")).toEqual([]);
    expect(reached("src/sibling.js", "handed")).toEqual([]);
  });
  it("hides the file's own import of the name in that function only", () => {
    expect(files("src/shadow.js", "own")).toEqual(["src/youth.js"]);
    expect(files("src/shadow.js", "outer")).toEqual(["src/senior.js"]);
  });
  it("is asked per function in Python too", () => {
    expect(files("py/squad.py", "senior")).toEqual(["py/senior.py"]);
    expect(files("py/squad.py", "youth")).toEqual(["py/youth.py"]);
  });
  it("leaves the file's own import alone where a function imports its namesake under another name (real-repo FP)", () => {
    expect(reached("py/renamed.py", "both")).toEqual(["6 py/youth.py:Player.scout", "7 py/senior.py:Player.scout"]);
  });
});

describe("a nearer value of a required name", () => {
  it("is not the module's, bare or before a dot", () => {
    expect(reached("src/nearer.js", "branch")).toEqual(["7 src/senior.js:kickOff"]);
    expect(reached("src/nearer.js", "dotted").filter((r) => r.startsWith("13 "))).toEqual([]);
  });
  it("is neither of two modules one var may hold", () => {
    expect(reached("src/nearer.js", "eitherBranch")).toEqual([]);
  });
});

describe("other spellings of a local require", () => {
  it("is read with a space before its parenthesis", () => {
    expect(reached("src/spaced.js", "warm")).toEqual(["3 src/youth.js:warmUp"]);
  });
  it("still states the module a pattern's default loads", async () => {
    const fallback = JSON.parse(await readFile(join(root, ".out", "src/fallback.js.json"), "utf8")) as FileAnalysis;
    expect(fallback.imports.map((i) => i.source).sort()).toEqual(["./senior", "./youth"]);
  });
});

describe("a call on an export the file states", () => {
  it("is what the statement names, and nothing where the file exports no such function", () => {
    expect(reached("src/own.js", "run")).toEqual(["11 src/own.js:other", "12 src/own.js:openSeason"]);
  });
  it("leads a route's handler through a module that only passes the name on", () => {
    const handler = result.symbolLinks!.filter((l) => l.sourceFile === "src/app.js" && l.callName === "whole.beginWhole");
    expect([...new Set(handler.map((l) => `${l.targetFile}:${l.targetSymbol}`))]).toEqual(["src/whole.js:openWhole"]);
  });
});

describe("a statement handed to a wrapper of the project", () => {
  it("keeps its table at the call that states it", () => {
    const tables = (file: string, symbol: string): string[] =>
      (result.symbolDataAccess ?? []).filter((a) => a.file === file && a.symbol === symbol).map((a) => a.entity).sort();
    expect([tables("src/db.js", "listClubs"), tables("src/db.js", "saveClub")]).toEqual([["clubs"], ["players"]]);
    expect([tables("src/cars-store.js", "listCars"), tables("src/cars-store.js", "listGarages")]).toEqual([["cars"], ["garages"]]);
  });
});

describe("a module loaded whole", () => {
  it("may have every export read off it, its default and its members alike", () => {
    const judged = result.deadCode!;
    expect(judged.exports.filter((e) => ["src/season.js", "src/cup.ts"].includes(e.filePath))).toEqual([]);
    expect(judged.files.filter((f) => f.filePath === "src/cup.ts")).toEqual([]);
  });
});
