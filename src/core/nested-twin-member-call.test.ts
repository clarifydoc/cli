import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * Two nested `Builder`s of one file: a bare `build()` in each twin's `both` reaches that twin's own `build`,
 * not the other twin's (S8.3 / real-repo FP shape).
 */
describe("bare call in a nested namesake reaches its own twin", () => {
  let dir = "";
  let summary: Record<string, any>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-twin-member-"));
    const root = join(dir, "repo");
    await mkdir(root);
    await writeFile(
      join(root, "Match.java"),
      [
        "public class Match {",
        "  public static class Left {",
        "    public static class Builder {",
        "      public int build(int n) { return n; }",
        "      public int both(int k) { return build(k); }",
        "    }",
        "  }",
        "  public static class Right {",
        "    public static class Builder {",
        "      public int build(int n) { return n; }",
        "      public int both(int k) { return build(k); }",
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    const out = join(dir, "out");
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    summary = (await loadReportSummary(out)) as Record<string, any>;
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("Left.Builder.both and Right.Builder.both each link to their own build", () => {
    const links = (summary.symbolLinks as any[])
      .filter((l) => l.sourceFile === "Match.java" && l.callName === "build")
      .map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`)
      .sort();
    expect(links).toEqual([
      "Match.Left.Builder.both -> Match.Left.Builder.build",
      "Match.Right.Builder.both -> Match.Right.Builder.build",
    ]);
  });
});
