import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ownerIndex } from "../../../core/owner-paths.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

/**
 * Functions that share a line (a minified file) are placed by their columns: one that ends before the next starts
 * is its sibling, one written inside another is that one's local. The plugin states the columns only where a line is
 * shared, and a `this.m()` call reaches a sibling but never another function's local.
 */
describe("functions on one line: siblings and nesting by column", () => {
  let dir: string;
  const analyses = new Map<string, FileAnalysis>();
  const sources: Record<string, string> = {
    // A one-line holder and its local, then an object whose method calls this.lap(): no member lap exists.
    "match.js": "function setupMatch(){ function lap(){ return 1; } return lap(); }\nvar Club = { kickoff: function () { this.lap(); } };\n",
    // Minified siblings: init is a file-level function next to buildGarage, not inside it (real-repo FP).
    "garage.js": "function buildGarage(a){return a+1}function init(b){return b*2}var Car={start:function(){return this.init(1)}};\n",
    // Two run()s on one line: the inner one calls its sibling done(), the outer one the file-level done() (real-repo FP).
    "queue.js": "function queue(){function run(){done()}function done(){return 1}}function run(){done()}\nfunction done(b){return b}\n",
    // Formatted code: no line is shared, so no function carries columns.
    "league.js": "function table() {\n  return 1;\n}\nfunction fixtures() {\n  return table();\n}\n",
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-js-same-line-"));
    const out = join(dir, "out");
    for (const [rel, src] of Object.entries(sources)) {
      await writeFile(join(dir, rel), src);
      const result = await analyzeFile({
        file: { absolutePath: join(dir, rel), relativePath: rel, language: "javascript" },
        frameworkIds: [],
        projectId: "root",
        outputOpts: { outputDir: out, pretty: false },
        verbose: false,
        projectRoot: dir,
        tsconfigAliases: new Map(),
      } as never);
      analyses.set(rel, result!.analysis);
    }
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  const links = (rel: string) =>
    buildSymbolLinks([analyses.get(rel)!]).filter((l) => l.relation !== "reference").map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetSymbol}:${l.targetLine}`);

  it("does not link this.lap() to the function a one-line holder declares", () => {
    expect(links("match.js").filter((l) => l.startsWith("Club.kickoff"))).toEqual([]);
    expect(links("match.js")).toContain("setupMatch: lap -> lap:1");
  });

  it("links this.init() to a minified sibling function", () => {
    expect(links("garage.js")).toContain("Car.start: this.init -> init:1");
  });

  it("states columns only on functions that share a line", () => {
    const garage = analyses.get("garage.js")!.functions.find((f) => f.name === "init")!;
    expect([garage.column, garage.endColumn]).toEqual([35, 63]);
    expect(analyses.get("league.js")!.functions.map((f) => [f.column, f.endColumn])).toEqual([[undefined, undefined], [undefined, undefined]]);
  });

  it("names a minified sibling by itself and a one-line local by its holder", () => {
    expect(ownerIndex(analyses.get("garage.js")!).functionSymbol("init", 1)).toBe("init");
    expect(ownerIndex(analyses.get("match.js")!).functionSymbol("lap", 1)).toBe("setupMatch.lap");
  });

  it("reads a bare call by the callable whose columns hold it", () => {
    const found = links("queue.js").filter((l) => l.startsWith("run: done"));
    expect(found.sort()).toEqual(["run: done -> done:1", "run: done -> done:2"]);
  });
});
