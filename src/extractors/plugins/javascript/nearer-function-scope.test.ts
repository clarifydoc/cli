import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

/**
 * A call is bound locally by its own function's binding, or one of a scope between it and that binding's declaration,
 * never by a `var` of a scope outside the function that declares the name (`CallInfo.boundLocally`).
 */
describe("a call whose name a nearer scope declares as a function", () => {
  let dir: string;
  const analyses = new Map<string, FileAnalysis>();
  const sources: Record<string, string> = {
    // (real-repo FP) a wrapper's `var kick`, and an inner IIFE declaring `function kick` for its own callers.
    "season.js": `!function () {
  var kick = window.kick;
  function Referee() { return kick(2); }
  (function () {
    function kick(a) { return a; }
    function Coach() { return kick(1); }
    function Captain() { var kick = 5; return kick(1); }
    function Winger() { setTimeout(function () { kick(3); }, 0); }
    Winger();
  })();
  Referee();
}();
`,
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-js-near-"));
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

  it("links the call in a function of the declaring scope", () => {
    expect(links("season.js")).toContain("Coach: kick -> kick:5");
  });

  it("links the call in a callback written in such a function", () => {
    expect(links("season.js")).toContain("Winger: kick -> kick:5");
  });

  it("keeps a call bound by a var of the scope that does not declare the function", () => {
    expect(links("season.js").filter((l) => l.startsWith("Referee"))).toEqual([]);
  });

  it("keeps a call bound by a local var of its own function", () => {
    expect(links("season.js").filter((l) => l.startsWith("Captain"))).toEqual([]);
  });
});
