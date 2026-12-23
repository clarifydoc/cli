/**
 * E-365: a call whose argument is a local of a built-in type (`csharp`) chooses the overload that type selects, through the
 * real per-file pipeline and the linker. The overload of the matching type is declared first and last in turn, so a
 * link that merely keeps the last-declared definition cannot pass both; a local initialized from a call is typed by the
 * call's declared result.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "typed-local-"));
  const out = await mkdtemp(join(tmpdir(), "typed-local-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: "csharp" },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

/** `Caller -> line of the overload it reaches`, for the calls of the overloaded method. */
async function chosen(rel: string, src: string, callee: RegExp): Promise<string[]> {
  const a = await analyze(rel, src);
  return buildSymbolLinks([a]).filter((l) => callee.test(l.callName)).map((l) => `${l.sourceSymbol} -> ${l.targetLine}`);
}

const squad = (first: "string" | "int") => `namespace League {
class Squad {
  public int Pick(${first} a) { return 1; }
  public int Pick(${first === "string" ? "int" : "string"} b) { return 2; }
}
class Coach {
  object Load() { return null; }
  void Typed(Squad squad) { string who = "Ada"; squad.Pick(who); }
  void Number(Squad squad) { int shirt = 7; squad.Pick(shirt); }
  void Inferred(Squad squad) { var keeper = "Bo"; squad.Pick(keeper); }
  void Counted(Squad squad) { var n = 5; squad.Pick(n); }
  void Param(Squad squad, string keeper) { squad.Pick(keeper); }
  void Shadow(Squad squad, int who) {
    { string inner = "z"; squad.Pick(inner); }
    squad.Pick(who);
  }
}}
`;

describe("C# typed local argument (E-365)", () => {
  it.each([["string", { str: 3, num: 4 }], ["int", { str: 4, num: 3 }]] as const)("chooses by the local's type, %s overload declared first", async (first, at) => {
    const links = await chosen("Squad.cs", squad(first), /Pick/);
    expect(links.sort()).toEqual([
      `Coach.Counted -> ${at.num}`, `Coach.Inferred -> ${at.str}`, `Coach.Number -> ${at.num}`, `Coach.Param -> ${at.str}`,
      `Coach.Shadow -> ${at.num}`, `Coach.Shadow -> ${at.str}`, `Coach.Typed -> ${at.str}`,
    ].sort());
  });

  it("an extension method's receiver is typed like any parameter (real-repo FP)", async () => {
    const links = await chosen("Mapper.cs", `namespace League {
public class Scorer {
  public int Score(Fixture fixture, Club club) { return 1; }
  public int Score(MatchHistory history, Club club) { return 2; }
  public int Score(Blackboard board, Club club) { return 3; }
}
public class Fixture {}
public class MatchHistory {}
public class Blackboard {}
public class Club {}
public static class Mapper {
  public static int Map(this MatchHistory model, Scorer scorer, Club club) { return scorer.Score(model, club); }
}}
`, /Score/);
    expect(links).toEqual(["Mapper.Map -> 4"]);
  });

  it("a local initialized from a call or a member read is typed by what that is declared to give (real-repo FP)", async () => {
    const links = await chosen("Board.cs", `namespace League {
public class Scorer {
  public int Score(Fixture fixture) { return 1; }
  public int Score(MatchHistory history) { return 2; }
  public int Score(Blackboard board) { return 3; }
}
public class Fixture { public MatchHistory Past; }
public class MatchHistory {}
public class Blackboard {}
public class Archive {
  public MatchHistory Latest(int id) { return null; }
  public Task<Fixture> NextAsync() { return null; }
}
public class Desk {
  private readonly Archive _archive;
  private readonly Scorer _scorer;
  private Blackboard past;
  public void Called() { var past = _archive.Latest(1); _scorer.Score(past); }
  public void Read(Fixture fixture) { var past = fixture.Past; _scorer.Score(past); }
  public async Task Awaited() { var next = await _archive.NextAsync(); _scorer.Score(next); }
  public void Field() { _scorer.Score(past); }
}}
`, /Score/);
    expect(links.sort()).toEqual(["Desk.Awaited -> 3", "Desk.Called -> 4", "Desk.Field -> 5", "Desk.Read -> 4"]);
  });

  it("a name a function declares twice, or initialized from a call nothing types, is unknown, never a field of the name", async () => {
    const a = await analyze("Coach.cs", `class Coach {
  Squad who;
  void Twice(Squad squad, bool home) { if (home) { var x = Load(); squad.Pick(x); } else { int x = 4; squad.Pick(x); } }
  void Untyped(Squad squad) { var who = Library.Load(); squad.Pick(who); }
}
class Squad { public int Pick(Squad other) { return 1; } public int Pick(string name) { return 2; } }`);
    const twice = a.classes[0]!.methods.find((m) => m.name === "Twice")!.calls.filter((c) => c.name === "squad.Pick");
    expect(twice.map((c) => c.argKinds ?? ["?"])).toEqual([["?"]]);
    const untyped = buildSymbolLinks([a]).filter((l) => l.sourceSymbol === "Coach.Untyped" && l.callName === "squad.Pick");
    expect(untyped.map((l) => l.confidence)).toEqual(["AMBIGUOUS"]);
  });
});
