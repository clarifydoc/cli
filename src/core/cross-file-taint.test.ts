import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

const files: Record<string, string> = {
  "py/requirements.txt": "flask==3.0.3\n",
  "py/app/views.py": `from flask import Flask, request
from app.db import run_query

app = Flask(__name__)

@app.route("/search")
def search():
    term = request.args.get("q")
    return run_query(term)

@app.route("/count")
def count():
    return run_query(str(int(request.args.get("n"))))
`,
  "py/app/db.py": `import sqlite3
conn = sqlite3.connect("app.db")

def run_query(text):
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM items WHERE name = '" + text + "'")
    return cursor.fetchall()
`,
  "js/package.json": JSON.stringify({ name: "js", dependencies: { express: "^4.19.0" } }),
  "js/src/shell.js": `const { exec } = require("child_process");
function convert(file) {
  exec("convert " + file + " out.png");
}
function shrink(size, file) { exec("shrink " + file); }
module.exports = { convert, shrink };
`,
  "js/src/routes.js": `const express = require("express");
const { convert, shrink } = require("./shell");
const app = express();
app.post("/convert", (req, res) => {
  convert(req.body.file);
  shrink(9, req.body.name);
  res.end();
});
`,
};

/** Helpers of one module and a handler that calls each with request input. */
const helperFiles: Record<string, string> = {
  "package.json": JSON.stringify({ name: "garage", dependencies: { express: "^4.19.0" } }),
  "wash.js": `import { exec } from "child_process";
export const wash = (kit) => exec("wash " + kit);
export const rinse = kit => { exec("rinse " + kit); };
export const dry = function (kit) { exec("dry " + kit); };
export const pack = ({ color }, bag) => exec("pack " + bag);
export const fold = (kit) => kit.length;
[1].forEach((kit) => exec("each " + kit));
`,
  "wash-typed.ts": `import { exec } from "child_process";
export const soak = (kit: string, times = 1) => exec("soak " + kit);
export function stow(this: Car, { color }: Kit, bag: string) { exec("stow " + bag); }
`,
  "routes.js": `import express from "express";
import { exec } from "child_process";
import { wash, rinse, dry, pack, fold } from "./wash.js";
import { soak, stow } from "./wash-typed";
const app = express();
const here = (kit) => exec("here " + kit);
app.post("/wash", (req, res) => { wash(req.body.kit); });
app.post("/rinse", (req, res) => { rinse(req.body.kit); });
app.post("/dry", (req, res) => { dry(req.body.kit); });
app.post("/pack", (req, res) => { pack(req.body, "bag"); });
app.post("/pack/bag", (req, res) => { pack({ color: 1 }, req.body.bag); });
app.post("/fold", (req, res) => { fold(req.body.kit); });
app.post("/soak", (req, res) => { soak(req.body.kit, 2); });
app.post("/stow", (req, res) => { stow(req.body, "bag"); });
app.post("/stow/bag", (req, res) => { stow({ color: 1 }, req.body.bag); });
app.post("/here", (req, res) => { here(req.body.kit); });
app.post("/press", (req, res) => { res.locals.press(req.body.kit); });
function first() { const press = (kit) => exec("press " + kit); return press("a"); }
`,
  // A call of a member is none of the variable, and neither is a name that the handler declares itself.
  "members.js": `import express from "express";
const app = express();
const wash = (kit) => garage.wash(kit);
class Garage { wash(kit) { return db.query("select " + kit); } }
const garage = new Garage();
app.post("/member", (req, res) => { garage.wash(req.body.kit); });
const dust = (kit) => db.query("dust " + kit);
class Rack { dust(kit) { return kit.length; } }
app.post("/bare", (req, res) => { dust(req.body.kit); });
`,
  "decoys.js": `import express from "express";
import { exec } from "child_process";
import { Safe } from "./safe.js";
const app = express();
const safe = new Safe();
const wash = (kit) => exec("wash " + kit);
const get = (kit) => exec("get " + kit);
app.post("/other", (req, res) => { service.wash(req.body.kit); });
app.post("/cache", (req, res) => { cache.get(req.body.kit); });
app.post("/own", (req, res) => { const wash = (kit) => kit.length; wash(req.body.kit); });
app.post("/taken", (req, res) => { const { wash } = req.app.locals; wash(req.body.kit); });
app.post("/named", (req, res) => { const { clean: wash } = req.app.locals; wash(req.body.kit); });
app.post("/function", (req, res) => { function wash(kit) { return kit.length; } wash(req.body.kit); });
function mount(app, wash) { app.post("/given", (req, res) => { wash(req.body.kit); }); }
app.post("/each", (req, res) => { for (const get of req.app.locals.all) get(req.body.kit); });
app.post("/near", (req, res) => { safe.dry(req.body.kit); });
`,
  "safe.js": `import { exec } from "child_process";
export const dry = (kit) => exec("dry " + kit);
export class Safe { dry(kit) { return kit.length; } }
`,
};

describe("request input followed into a JavaScript helper", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-xtaint-arrow-"));
    await mkdir(join(dir, "src"));
    for (const [rel, text] of Object.entries(helperFiles)) await writeFile(join(dir, "src", rel), text);
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("reads an arrow or a function held by a variable of the module where its bare name is called, and counts a pattern as one argument", async () => {
    const s = await loadReportSummary(join(dir, "out"));
    const found = (s.securityIssues ?? []).filter((i) => i.flow?.some((f) => f.note.startsWith("passed to")));
    expect(found.map((i) => `${i.filePath}:${i.line} from ${i.flow![0]!.line}`).sort()).toEqual([
      "members.js:4 from 6",
      "members.js:7 from 9",
      "routes.js:6 from 16",
      "wash-typed.ts:2 from 13",
      "wash-typed.ts:3 from 15",
      "wash.js:2 from 7",
      "wash.js:3 from 8",
      "wash.js:4 from 9",
      "wash.js:5 from 11",
    ]);
  });
});

/** Helpers held by an object or a variable. The word after `exec("` names each. */
const heldFiles: Record<string, string> = {
  "package.json": JSON.stringify({ name: "garage", dependencies: { express: "^4.19.0" } }),
  "service.ts": `import { exec } from "child_process";
const service = {
  wash(kit: string) { return exec("wash " + kit); },
  dry: (kit: string) => exec("dry " + kit),
  fold: function (kit: string) { return exec("fold " + kit); },
  "iron-all": (kit: string) => exec("iron " + kit),
  count: (kit: string) => kit.length,
} as const;
export default service;
export const steam = function steamIt(kit: string) { return exec("steam " + kit); };
`,
  "routes.js": `import express from "express";
import service, { steam } from "./service";
const app = express();
app.post("/wash", (req, res) => { service.wash(req.body.kit); });
app.post("/dry", (req, res) => { service.dry(req.body.kit); });
app.post("/fold", (req, res) => { service.fold(req.body.kit); });
app.post("/count", (req, res) => { service.count(req.body.kit); });
app.post("/steam", (req, res) => { steam(req.body.kit); });
`,
  "inside.js": `import express from "express";
import { exec } from "child_process";
const app = express();
const rack = {
  lift: (kit) => exec("lift " + kit),
  lower(kit) { exec("lower " + kit); },
  serve(req, res) { this.park(req.body.kit); },
  park: (kit) => exec("park " + kit),
};
const polish = function polishIt(kit) { exec("polish " + kit); };
module.exports = {
  tow: async function (req, res) { this.pull(req.body.kit); garage.cars.push(req.body.kit); },
  pull: (kit) => exec("pull " + kit),
};
const garage = { cars: { push(kit) { exec("push " + kit); } } };
app.post("/lift", (req, res) => { rack.lift(req.body.kit); });
app.post("/lower", (req, res) => { rack.lower(req.body.kit); });
app.post("/polish", (req, res) => { polish(req.body.kit); });
app.post("/buff", (req, res) => {
  const buff = (kit) => exec("buff " + kit);
  buff(req.body.kit);
});
export function mount(app) {
  const wax = (kit) => exec("wax " + kit);
  app.post("/wax", (req, res) => { wax(req.body.kit); });
}
export function mountOther(app) {
  const wax = (kit) => exec("other " + kit);
  app.post("/other", (req, res) => { wax("red"); });
}
`,
  "decoys.js": `import express from "express";
import { exec } from "child_process";
const app = express();
const rack = {
  lift: (kit) => exec("liftOfRack " + kit),
  lower(kit) { exec("lowerOfRack " + kit); },
  serve: (req, res) => { this.lift(req.body.kit); },
};
const polish = function polishIt(kit) { exec("polishIt " + kit); };
app.post("/other", (req, res) => { crane.lift(req.body.kit); });
app.post("/lower", (req, res) => { crane.lower(req.body.kit); });
app.post("/bare", (req, res) => { lift(req.body.kit); });
app.post("/this", (req, res) => { this.lift(req.body.kit); });
app.post("/own", (req, res) => { const rack = req.app.locals; rack.lift(req.body.kit); });
app.post("/given", (req, res) => { all.forEach((rack) => rack.lift(req.body.kit)); });
app.post("/name", (req, res) => { polishIt(req.body.kit); });
function first() { const buff = (kit) => exec("buffOfFirst " + kit); return buff("a"); }
app.post("/buff", (req, res) => { buff(req.body.kit); });
app.post("/twice", (req, res) => {
  const wax = (kit) => exec("waxOfTwice " + kit);
  all.forEach((wax) => wax(req.body.kit));
});
`,
};

describe("request input followed into a function that an object or a variable holds", () => {
  let dir: string;
  let into: (rel: string) => string[];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-xtaint-held-"));
    await mkdir(join(dir, "src"));
    for (const [rel, text] of Object.entries(heldFiles)) await writeFile(join(dir, "src", rel), text);
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    const s = await loadReportSummary(join(dir, "out"));
    const found = (s.securityIssues ?? []).filter((i) => i.message.startsWith("Request input"));
    into = (rel) => found.filter((i) => i.filePath === rel).map((i) => /exec\("(\w+)/.exec(heldFiles[rel]!.split("\n")[i.line - 1]!)![1]!).sort();
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("in another file, by the name of the property or of the variable", () => {
    expect(into("service.ts")).toEqual(["dry", "fold", "steam", "wash"]);
  });

  it("in the file itself, by a call through that object or of that variable", () => {
    expect(into("inside.js")).toEqual(["buff", "lift", "lower", "park", "polish", "pull", "push", "wax"]);
  });

  it("not by a call of another object, of a name declared again or of one that stands elsewhere", () => {
    expect(into("decoys.js")).toEqual([]);
  });
});

describe("request input followed into another file", () => {
  let dir: string;
  let out: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-xtaint-"));
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(join(dir, "src", rel, ".."), { recursive: true });
      await writeFile(join(dir, "src", rel), text);
    }
    out = join(dir, "out");
    await analyze({ projectRoot: join(dir, "src"), outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("reports at the sink in the callee's file, with the path through both, and not for a sanitized argument", async () => {
    const s = await loadReportSummary(out);
    const found = (s.securityIssues ?? []).filter((i) => i.category === "sql-injection" || i.category === "command-injection");
    expect(found.map((i) => `${i.category} ${i.filePath}:${i.line}`).sort()).toEqual(["command-injection js/src/shell.js:3", "command-injection js/src/shell.js:5", "sql-injection py/app/db.py:6"]);
    const sql = found.find((i) => i.category === "sql-injection")!;
    expect(sql.flow!.map((f) => `${f.file ?? sql.filePath}:${f.line} ${f.note}`)).toEqual([
      "py/app/views.py:8 request input read here; term carries it",
      "py/app/views.py:9 passed to run_query() as argument 1",
      "py/app/db.py:6 reaches the SQL text of cursor.execute()",
    ]);
    // A function that is one line.
    expect(found.find((i) => i.line === 5)!.flow!.map((f) => `${f.line} ${f.note}`)).toEqual(["6 request input read here", "6 passed to shrink() as argument 2", "5 reaches the command of exec()"]);
  });
});
