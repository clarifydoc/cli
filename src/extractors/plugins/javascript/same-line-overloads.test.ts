import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

/**
 * A call's link names its target by line; where three functions of one name share the line (a minified file) the overload
 * pass keys a candidate by line and column, so a call only a nested one accepts keeps its link (real-repo FP).
 */
describe("overload pass over functions of one name on one line", () => {
  let dir: string;
  const analyses = new Map<string, FileAnalysis>();
  const sources: Record<string, string> = {
    // Two file-level rank()s, and one nested in each caller: the nested ones take three arguments and none.
    "league.min.js": "function sortTable(a,b){if(a)return rank(null,a,b);function rank(c,d,e){return d}}function endRound(x){if(x)return void rank();function rank(){return 1}}function rank(f){return f}function rank(f,g){return g}\n",
    // The same shape over several lines: no function carries a column, the file-level overloads decide as before.
    "league.js": "function sortTable(a, b) {\n  return rank(null, a, b);\n}\nfunction rank(f) {\n  return f;\n}\nfunction rank(f, g) {\n  return g;\n}\n",
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-js-same-line-overloads-"));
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
    buildSymbolLinks([analyses.get(rel)!]).filter((l) => l.relation !== "reference" && l.callName === "rank").map((l) => `${l.sourceSymbol}:${l.targetLine}`);

  it("keeps the link of a call the nested namesake on the line accepts and no file-level overload does", () => {
    expect(links("league.min.js").sort()).toEqual(["endRound:1", "sortTable:1"]);
  });

  it("still drops a call no overload of the file accepts, where no function states columns", () => {
    expect(links("league.js")).toEqual([]);
  });
});
