/**
 * On a class over a library supertype, an overload no argument's type confirms is dropped where the library declares the
 * name for the count. An argument that is a library call's result still names its type by convention: a getter named for
 * it (`cs.getKickoff(12)` for a `Kickoff`, `rs.getBadge(1)` for a `Badge`) or a class's static factory
 * (`Kickoff.valueOf("…")`): the project's overload of that type keeps the call. Through the real per-file pipeline.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { javaResultTypeHint } from "./arg-kinds.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "result-hint-"));
  const out = await mkdtemp(join(tmpdir(), "result-hint-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "java" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const files = {
  "BaseLeagueCase.java": `package league;
import org.thirdparty.Kickoff;
import org.thirdparty.Badge;
import junit.framework.TestCase;
public abstract class BaseLeagueCase extends TestCase {
  public static void assertEquals(Badge a, Badge b) { }
  public static void assertEquals(String msg, Kickoff a, Kickoff b) { }
}
`,
  "FixtureTest.java": `package league;
import org.thirdparty.Kickoff;
import org.thirdparty.Sheet;
public class FixtureTest extends BaseLeagueCase {
  public void testKickoffs(Sheet cs) throws Exception {
    assertEquals("Kickoff moved to", Kickoff.valueOf("11:06:03"), cs.getKickoff(12));
    assertEquals("count", 1, 2);
    assertEquals(3, 4);
  }
}
`,
  "Sheets.java": `package league;
import org.thirdparty.Sheet;
public class Sheets {
  public static void assertSameBadges(Sheet rs1, Sheet rs2) throws Exception {
    BaseLeagueCase.assertEquals(rs1.getBadge(1), rs2.getBadge(1));
  }
}
`,
};

describe("Java result type hints", () => {
  it("reads a getter's or a factory's type from its name", () => {
    expect(javaResultTypeHint(".cs.getKickoff(12)")).toBe("Kickoff");
    expect(javaResultTypeHint(".Kickoff.valueOf(\"\")")).toBe("Kickoff");
    expect(javaResultTypeHint(".club.name()")).toBeNull();
    expect(javaResultTypeHint(".getKickoff(12)")).toBeNull();
  });

  it("a getter or factory result of the parameter's type keeps the project overload; values still reach the library", async () => {
    const links = buildSymbolLinks(await analyzeAll(files))
      .filter((l) => l.callName.endsWith("assertEquals"))
      .map((l) => `${l.sourceFile}:${l.sourceLine} -> ${l.targetLine}`)
      .sort();
    expect(links).toEqual(["FixtureTest.java:6 -> 7", "Sheets.java:5 -> 6"]);
  });
});
