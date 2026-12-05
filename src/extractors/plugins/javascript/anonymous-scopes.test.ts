import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

/**
 * A function declared in an anonymous callback is a name of that callback alone (`FunctionInfo.localTo`): a bare
 * call outside the callback never reaches it, whether the callback is an AMD factory, a ready handler or an IIFE.
 * One the callback reads as a value (stores, returns, hands on) stays reachable through what holds it.
 */
describe("a function local to an anonymous callback", () => {
  let dir: string;
  const analyses = new Map<string, FileAnalysis>();
  const sources: Record<string, string> = {
    "league.js": `define(function () {
  function lap() { return 1; }
  function scoreGoal() { return lap(); }
  return { scoreGoal: scoreGoal };
});
$(document).ready(function () {
  function warmUp() { return 2; }
  warmUp();
});
function kickoff() {
  lap();
  warmUp();
}
`,
    // The callback stores whistle in an object it hands on: it stays reachable by name.
    "referee.js": `(function () {
  function whistle() { return 3; }
  function flag() { return 4; }
  window.referee = { whistle: whistle };
})();
function endMatch() {
  whistle();
  flag();
}
`,
    // (real-repo FP) a minified wrapper: a parameter named like the local does not hand it on, and a var of the
    // outer function that shares the name is no function.
    "minified.js": `!function(){var n=window;function Garage(){return n(1)}(function(){function n(a,b){return a+b}function Pit(n){return n}Pit(n(1,2))})()}();`,
    // A file-level function of the same name stays what the outside call reaches.
    "twin.js": `function brake() { return 0; }
$(function () {
  function brake() { return 1; }
  brake();
});
function stop() { return brake(); }
`,
    // A function the callback's own nested function reads is still its name: calls inside reach it.
    "inside.js": `$(function () {
  function drive() { return 1; }
  var go = function () { return drive(); };
  go();
});
`,
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-js-anon-"));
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

  it("reaches no function of an AMD factory or a ready handler by a bare call outside", () => {
    expect(links("league.js").filter((l) => l.startsWith("kickoff"))).toEqual([]);
    expect(links("league.js")).toContain("scoreGoal: lap -> lap:2");
  });

  it("keeps a function the callback hands on reachable, and not its siblings", () => {
    expect(links("referee.js")).toContain("endMatch: whistle -> whistle:2");
    expect(links("referee.js").filter((l) => l.startsWith("endMatch: flag"))).toEqual([]);
  });

  it("reads a parameter named like the function as another value", () => {
    expect(analyses.get("minified.js")!.functions.find((f) => f.name === "n")?.localTo).toBeDefined();
    expect(links("minified.js").filter((l) => l.startsWith("Garage"))).toEqual([]);
  });

  it("links the outside call to the file-level function of the name", () => {
    expect(links("twin.js")).toContain("stop: brake -> brake:1");
    expect(links("twin.js").filter((l) => l.startsWith("stop")).every((l) => l.endsWith(":1"))).toBe(true);
  });

  it("links a call from inside the callback", () => {
    expect(links("inside.js")).toContain("go: drive -> drive:2");
  });
});
