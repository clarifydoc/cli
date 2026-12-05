/**
 * Where the arguments cannot tell a fixed-arity overload from a variable-arity one, the language decides what the family
 * is: Java and C# may pass an array whole to the variable-arity one, so both stay the tie; C++ ranks the pack as the less
 * specialized (`overload-template-picks.test.ts`).
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";

const SOURCE = [
  "package league;",
  "import java.util.List;",
  "public class Lineup {",
  "  public static String pick(List<String> players) { return \"list\"; }",
  "  public static String pick(String... players) { return \"array\"; }",
  "  public static String run(String[] squad) { return pick(squad.clone()); }",
  "}",
  "",
].join("\n");

describe("a fixed-arity and a variable-arity Java overload the call fits alike", () => {
  it("stay a tie, never one body", async () => {
    const root = await mkdtemp(join(tmpdir(), "variadic-tie-"));
    const out = await mkdtemp(join(tmpdir(), "variadic-tie-out-"));
    await writeFile(join(root, "Lineup.java"), SOURCE);
    const result = await analyzeFile({
      file: { absolutePath: join(root, "Lineup.java"), relativePath: "Lineup.java", language: "java" },
      frameworkIds: [],
      projectId: "root",
      outputOpts: { outputDir: out, pretty: false },
      verbose: false,
      projectRoot: root,
      tsconfigAliases: new Map(),
    } as never);
    const links = buildSymbolLinks([result!.analysis]).filter((l) => l.callName === "pick");
    expect(links.map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 2]]);
  });
});
