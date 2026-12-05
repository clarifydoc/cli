import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";

/**
 * A function declared in the body of an immediately invoked function expression is a local name of that body
 * (`FunctionInfo.iifeLocal`): a `this.lap()` in an unrelated class never reaches it. One the body stores as a member
 * (`Parser.prototype = { write: write }`) stays a member.
 */
describe("a function local to an IIFE is no member", () => {
  let dir: string;
  const analyses = new Map<string, FileAnalysis>();
  const sources: Record<string, string> = {
    // (real-repo FP) a bundled helper inside a wrapper IIFE, and an unrelated class's this.lap().
    "league.js": `(function () {
  function lap() { return 1; }
  window.go = function () { return lap(); };
})();
class Club {
  kickoff() { this.lap(); }
}
`,
    // The body stores the local on a prototype: this.write() in a sibling member is that function.
    "parser.js": `(function (league) {
  function write(chunk) { return chunk; }
  function Parser() {}
  Parser.prototype = {
    write: write,
    close: function () { return this.write(null); }
  };
  league.Parser = Parser;
})(window);
`,
    // The other IIFE spellings, and a callback handed to a call, which is no IIFE.
    "shapes.js": `+function ($) { function unary() {} unary(); }(jQuery);
(function () { function called() {} called(); }).call(this);
(() => { const arrowed = () => 1; arrowed(); })();
define(function () { function handed() {} handed(); });
(function () { /* warm up, then lap */ function lap() {} lap(); var note = "lap"; // lap again
})();
`,
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-js-iife-"));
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
  const marked = (rel: string) => analyses.get(rel)!.functions.filter((f) => f.iifeLocal).map((f) => f.name);

  it("does not link this.lap() of a class to the IIFE's local function", () => {
    expect(links("league.js").filter((l) => l.startsWith("Club.kickoff"))).toEqual([]);
    expect(links("league.js")).toContain("go: lap -> lap:2");
  });

  it("keeps this.write() linked to a local the body stores as a member", () => {
    expect(marked("parser.js")).toEqual([]);
    expect(links("parser.js")).toContain("Parser.close: this.write -> write:2");
  });

  it("reads every IIFE spelling, and no callback handed to a call", () => {
    expect([...new Set(marked("shapes.js"))].sort()).toEqual(["arrowed", "called", "lap", "unary"]);
  });
});
