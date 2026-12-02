import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { extractClasses } from "../../functions-classes/index.js";

describe("C# test methods marked as test cases", () => {
  it("marks xUnit, NUnit and MSTest attributes and hooks; a method named like one stays a helper", async () => {
    const SRC = `namespace League {
public class ClubTests {
  [Fact] public void Ranks() { Helper(); }
  [Theory, InlineData(1)] public void Many(int n) { }
  [SetUp] public void Init() { }
  [TestMethod]
  public void Scores() { }
  [TestCase(1)] public void Plays(int a) { }
  [Xunit.Fact(Skip = "x")] public void Skipped() { }
  public void Fact() { }
  void Helper() { }
}}`;
    const tree = await parseSource(SRC, "csharp" as any, "C.cs");
    const [cls] = extractClasses(tree, SRC, "csharp");
    const marks = Object.fromEntries(cls!.methods.map((m) => [m.name, m.testCase?.kind ?? null]));
    expect(marks).toEqual({ Ranks: "case", Many: "case", Init: "hook", Scores: "case", Plays: "case", Skipped: "case", Fact: null, Helper: null });
    expect(cls!.methods[0]!.testCase).toEqual({ title: "Ranks", path: ["ClubTests"], kind: "case" });
  });
});
