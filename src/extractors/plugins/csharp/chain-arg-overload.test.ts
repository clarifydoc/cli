/**
 * A C# call whose argument is a member chain (`left.Grade`, `club.Captain()`) chooses the overload by the property's or
 * the method's declared type, through the real per-file pipeline and the linker. The overloads are declared in both
 * orders, so a link that keeps the first or the last declared cannot pass both; an overload never ties onto itself
 * because the chain is unread.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

async function links(src: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "chain-arg-"));
  const out = await mkdtemp(join(tmpdir(), "chain-arg-out-"));
  await writeFile(join(root, "Grades.cs"), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, "Grades.cs"), relativePath: "Grades.cs", language: "csharp" },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return buildSymbolLinks([result!.analysis]).filter((l) => l.callName === "Compare")
    .map((l) => `${l.sourceLine} -> ${l.targetLine}${l.confidence === "AMBIGUOUS" ? " ambiguous" : ""}`).sort();
}

const comparer = (gradeFirst: boolean) => {
  const grade = ["  public int Compare(Grade left, Grade right, bool strict) { return left.Rank - right.Rank; }"];
  const model = ["  public int Compare(GradeModel left, GradeModel right, bool strict) { return Compare(left.Grade, right.Grade, strict); }"];
  return `namespace League {
public class Grade { public int Rank { get; set; } }
public class GradeModel { public Grade Grade { get; set; } public Grade Best() { return Grade; } }
public class GradeComparer {
${(gradeFirst ? [...grade, ...model] : [...model, ...grade]).join("\n")}
  public int Top(GradeModel a, GradeModel b) { return Compare(a.Best(), b.Best(), true); }
}}
`;
};

describe("C# member chain arguments", () => {
  it("a property or method chain on a parameter picks the overload of its declared type", async () => {
    expect(await links(comparer(true))).toEqual(["6 -> 5", "7 -> 5"]);
    expect(await links(comparer(false))).toEqual(["5 -> 6", "7 -> 6"]);
  });
});
