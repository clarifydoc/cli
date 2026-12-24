import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

const functionsOf = async (source: string): Promise<string[]> => {
  const [match] = await analyzeEach({ "match.js": source }, { language: "javascript" });
  return match!.functions.map((f) => `${f.name}:${f.line}`);
};

const linksOf = async (files: Record<string, string>): Promise<string[]> => {
  const scan = await scanFiles(files);
  try {
    return (scan.summary.symbolLinks ?? []).map((l) => `${l.sourceSymbol}:${l.sourceLine} ${l.callName} -> ${l.targetSymbol}:${l.targetLine}`);
  } finally {
    await scan.done();
  }
};

/** A block at a script's own level runs as the script loads: a function assigned to a member there is the script's. */
describe("a function assigned in a block of the script's own level", () => {
  it("is listed and its calls link, whichever block holds it", async () => {
    const blocks: Record<string, string> = {
      if: "if (self) { self.onmessage = (event) => { runLaps(event.data); }; }",
      else: "if (!self) { stop(); } else { self.onmessage = function (event) { runLaps(event.data); }; }",
      elseIf: "if (!self) { stop(); } else if (ready) { self.onmessage = (event) => { runLaps(event.data); }; }",
      unbraced: "if (self) self.onmessage = (event) => { runLaps(event.data); };",
      try: "try { self.onmessage = (event) => { runLaps(event.data); }; } catch (error) { stop(); }",
      catch: "try { stop(); } catch (error) { self.onmessage = function (event) { runLaps(event.data); }; }",
      finally: "try { stop(); } finally { self.onmessage = (event) => { runLaps(event.data); }; }",
      nested: "try { if (ready) { self.onmessage = (event) => { runLaps(event.data); }; } } catch (error) { stop(); }",
      loop: "for (const lap of laps) { self.onmessage = (event) => { runLaps(event.data); }; }",
      switch: "switch (mode) { case 1: self.onmessage = (event) => { runLaps(event.data); }; }",
      iife: "(function () { if (self) { self.onmessage = (event) => { runLaps(event.data); }; } })();",
    };
    // One scan: a worker file per block, each with a function of its own to call.
    const files: Record<string, string> = {};
    for (const [block, source] of Object.entries(blocks)) {
      files[`${block}.js`] = `import { run_${block} } from "./laps.js";\n${source.replace("runLaps", `run_${block}`)}\n`;
      files["laps.js"] = `${files["laps.js"] ?? ""}export function run_${block}(laps) { return laps; }\n`;
    }
    const links = await linksOf(files);
    expect(links.filter((l) => l.startsWith("<self.onmessage")).map((l) => l.replace(/:\d+$/, "")).sort()).toEqual(Object.keys(blocks).map((block) => `<self.onmessage@2>:2 run_${block} -> run_${block}`).sort());
  });

  it("stays the function's where the block is a function's", async () => {
    expect(await functionsOf(`function kickoff(pitch) {
  if (pitch) { pitch.onwhistle = () => { start(); }; }
}
if (ready) { stands.forEach((stand) => { stand.onwave = () => { start(); }; }); }
`)).toEqual(["kickoff:1", "<pitch.onwhistle@2>:2", "<stand.onwave@4>:4"]);
  });

  it("is named for where it stands, whatever object the member is of", async () => {
    expect(await functionsOf(`if (ready) {
  window.whistle = () => {};
  globalThis.League.draw = () => {};
  Match.prototype.score = function () {};
  Array.from = function () {};
}
Club.kickoff = () => {};
`)).toEqual(["<setup>:1", "kickoff:7", "<window.whistle@2>:2", "<globalThis.League.draw@3>:3", "<Match.prototype.score@4>:4", "<Array.from@5>:5"]);
  });

  it("draws no bare call, imported name or call through another object by the last name of its member", async () => {
    const links = await linksOf({
      "polyfills.js": `import { kickoff as start } from "./league.js";
if (!Array.from) { Array.from = function (list) { return list; }; }
if (!Element.prototype.closest) { Element.prototype.closest = function (rule) { return rule; }; }
if (!window.fetch) { window.fetch = function (url) { return url; }; }
if (ready) {
  Stadium.kickoff = function () { return 1; };
  window.restart = () => restart();
}
function restart() { return 2; }
export function play(garage) {
  from(1); closest(2); fetch("/laps"); garage.from(3);
  start(); restart();
}
`,
      "league.js": "export function kickoff() { return 1; }\n",
    });
    expect(links.filter((l) => /^(?:play|<window)/.test(l)).sort()).toEqual([
      "<window.restart@7>:7 restart -> restart:9",
      "play:12 restart -> restart:9",
      "play:12 start -> kickoff:1",
    ]);
  });

  it("takes no page handler, `this` call or module of another language from the function they name", async () => {
    const links = await linksOf({
      "page.html": `<script src="field.js"></script><script src="patch.js"></script>\n<button onclick="tackle(1)">Tackle</button><button onclick="cheer(1)">Cheer</button>\n`,
      "field.js": "function tackle(id) { return id; }\n",
      "patch.js": "if (window.ready) {\n  League.tackle = function (id) { return id; };\n  window.tackle = function (id) { return id; };\n  League.cheer = function (id) { return id; };\n}\n",
      "kit.js": "class Kit extends Base { run() { this.score(1); } }\nif (globalThis.ready) { globalThis.score = function (goal) { return goal; }; }\n",
      "garage.ex": "defmodule Garage.Mechanic do\n  def repair(id), do: id\nend\n",
      "play.ex": "defmodule Garage.Play do\n  def go(id), do: Garage.Mechanic.repair(id)\nend\n",
      "mechanics.js": "if (window.mechanics) { window.Mechanic = function (car) { return car; }; }\n",
    });
    expect(links.filter((l) => / (?:tackle|cheer|this\.score) |Mechanic\.repair/.test(l)).map((l) => l.replace(/^\S+ /, "")).sort()).toEqual([
      "Mechanic.repair -> Garage.Mechanic.repair:2",
      "tackle -> tackle:1",
    ]);
  });

  it("leaves a call through the object to the member the object declares, and the head of its path no name of the file", async () => {
    const scan = await scanFiles({
      "match.js": `const League = { kickoff() { return 1; } };
class Match { static open() { return 1; } }
const db = openLeague();
if (debug) {
  League.kickoff = function () { return 2; };
  Match.open = function () { return 2; };
  db.trace = (query) => query;
}
export function play() { League.kickoff(); Match.open(); db.query("SELECT * FROM matches"); }
`,
    });
    try {
      const calls = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "play");
      expect(calls.map((l) => `${l.callName} -> ${l.targetSymbol}:${l.targetLine} ${l.confidence}`).sort()).toEqual(["League.kickoff -> League.kickoff:1 EXTRACTED", "Match.open -> Match.open:2 EXTRACTED"]);
    } finally {
      await scan.done();
    }
    const [match] = await analyzeEach({ "match.js": "const db = openLeague();\nif (debug) { db.trace = (query) => query; }\nfunction play() { return db.query('SELECT * FROM matches'); }\n" }, { language: "javascript" });
    expect(match!.functions.find((f) => f.name === "play")!.calls.map((c) => `${c.name} ${c.kind}`)).toEqual(["db.query database"]);
  });
});
