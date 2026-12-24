/**
 * A bare name handed on is a value or a method group in C#, never a type: a property named like its type and a type named in
 * `nameof(…)` build nothing. Through the real per-file pipeline and the linker.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis, Language, SymbolLink } from "../../../types/analysis.js";

/** Every link of the files. */
async function allLinks(files: Record<string, string>, language: Language = "csharp"): Promise<SymbolLink[]> {
  const root = await mkdtemp(join(tmpdir(), "passed-name-"));
  const out = await mkdtemp(join(tmpdir(), "passed-name-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return buildSymbolLinks(analyses);
}

/** The links of the files but the references, as `<caller> | <name> -> <target> <relation>`. */
const linksOf = async (files: Record<string, string>, language: Language = "csharp"): Promise<string[]> =>
  (await allLinks(files, language)).filter((l) => l.relation !== "reference").map((l) => `${l.sourceSymbol} | ${l.callName} -> ${l.targetSymbol} ${l.relation}`);

/** The references the files draw, as `<caller> | <name> -> <file>:<line> <target>`. */
const referencesOf = async (files: Record<string, string>): Promise<string[]> =>
  (await allLinks(files)).filter((l) => l.relation === "reference").map((l) => `${l.sourceSymbol} | ${l.callName} -> ${l.targetFile}:${l.targetLine} ${l.targetSymbol}`);

const KIT = `namespace League;
public class Kit { public Kit() { } }
public class Badge { public Badge() { } public Badge(int size) { } }
public class Crest { }
public class ToDto { public ToDto() { } }
public class Report { public Report() { } }
public class Audit { }
public record Lineup(string Name);
public class KickoffOptions { public string Venue { get; set; } }
public static class Board { public static string Show(object o) => ""; }
`;
const FIXTURE = `namespace League;
public class Fixture {
  public Badge Badge { get; set; }
  protected string Report(int n) => "";
}
`;
const PART = `namespace League;
public partial class Match {
  public Crest Crest { get; set; }
  private string Audit(int id) => "";
}
`;
const match = (body: string): Record<string, string> => ({
  "Kit.cs": KIT,
  "Fixture.cs": FIXTURE,
  "Match.Part.cs": PART,
  "Match.cs": `using System.Linq;
namespace League;
public partial class Match : Fixture {
  public Kit Kit { get; set; }
  public Lineup Lineup;
  string ToDto(int id) => "";
  ${body}
}
`,
});

describe("a C# name handed on that is also a class", () => {
  it.each([
    ["a property of the class", "Kit"],
    ["a property of a base class whose type has two constructors", "Badge"],
    ["a property of another partial part whose type states no constructor", "Crest"],
    ["a field typed by a record", "Lineup"],
  ])("builds nothing: %s", async (_, name) => {
    expect(await linksOf(match(`string Label() => Board.Show(${name});`))).toEqual(["Match.Label | Board.Show -> Board.Show calls"]);
  });

  it("builds nothing where `nameof` names the type, its own class included", async () => {
    const links = await linksOf(match("string Section() => Board.Show(nameof(KickoffOptions)); string Name() => nameof(Kit); string Own() => nameof(Match);"));
    expect(links).toEqual(["Match.Section | Board.Show -> Board.Show calls"]);
  });

  it("still links a method group whose name a class bears too: own, inherited, of another part", async () => {
    const links = await linksOf(match("object A(int[] ids) => ids.Select(ToDto); object B(int[] ids) => ids.Select(Report); object C(int[] ids) => ids.Select(Audit); string D() => nameof(ToDto);"));
    expect(links.sort()).toEqual([
      "Match.A | ToDto -> Match.ToDto passes", "Match.B | Report -> Fixture.Report passes", "Match.C | Audit -> Match.Audit passes", "Match.D | ToDto -> Match.ToDto passes",
    ]);
  });

  it("still links the constructions beside a name handed on", async () => {
    const links = await linksOf(match("object Both() { var spare = new Kit(); return Board.Show(Kit); }"));
    expect(links.sort()).toEqual(["Match.Both | Board.Show -> Board.Show calls", "Match.Both | new Kit -> Kit.Kit instantiates"]);
  });

  it("leaves the languages that hand a class on alone", async () => {
    const python = await linksOf({ "kit.py": "class Kit:\n    def __init__(self, size):\n        self.size = size\n\ndef kits(sizes):\n    return list(map(Kit, sizes))\n" }, "python");
    expect(python.some((l) => /^kits \| Kit -> Kit\S* passes$/.test(l))).toBe(true);
    const java = await linksOf({ "Kit.java": "class Kit { Kit(String s) { } }\nclass Bay { Object kits(java.util.List<String> xs) { return xs.stream().map(Kit::new).toList(); } }\n" }, "java");
    expect(java).toContain("Bay.kits | Kit -> Kit.Kit instantiates");
  });
});

describe("the file of a C# name handed on still depends on the type it names", () => {
  it.each([
    ["a property of the class", "Board.Show(Kit)", "Kit", "Kit.cs:2 Kit"],
    ["a property of a base class", "Board.Show(Badge)", "Badge", "Kit.cs:3 Badge"],
    ["a property of another partial part", "Board.Show(Crest)", "Crest", "Kit.cs:4 Crest"],
    ["a field typed by a record", "Board.Show(Lineup)", "Lineup", "Kit.cs:8 Lineup"],
    ["the type `nameof` names", "nameof(KickoffOptions)", "KickoffOptions", "Kit.cs:9 KickoffOptions"],
    ["a property `nameof` names", "nameof(Kit)", "Kit", "Kit.cs:2 Kit"],
  ])("refers to the class, not its constructor: %s", async (_, body, name, target) => {
    expect(await referencesOf(match(`string Label() => ${body};`))).toEqual([`Match.Label | ${name} -> ${target}`]);
  });

  it("states none where the name is typed otherwise, by a class of its own or by a library", async () => {
    const files = {
      ...match(`string A() => Board.Show(Tyre); string B() => nameof(Tyre); string C() => Board.Show(Wing); string D() => nameof(Wing); string E() => nameof(Horn);`),
      "Garage.cs": "namespace League;\npublic class Tyre { }\npublic class Wing { }\npublic class Horn { }\n",
      "Match.Other.cs": "namespace League;\npublic partial class Match {\n  public Crest Tyre { get; set; }\n  public Vendor.Parts.Horn Horn { get; set; }\n}\n",
      "Fixture.cs": FIXTURE.replace("public Badge", "public Vendor.Parts.Wing Wing { get; set; }\n  public Badge"),
    };
    expect(await referencesOf(files)).toEqual([]);
  });

  it("states none where a parameter of another type hides the class from `nameof`", async () => {
    expect(await referencesOf(match("string A(int KickoffOptions) => nameof(KickoffOptions);"))).toEqual([]);
  });

  it("tells two classes of the name in one file apart, by type parameters and by namespace", async () => {
    const twins = {
      "Twins.cs": "namespace North {\npublic class Shift { }\npublic class Outcome { }\npublic class Outcome<T> { }\n}\nnamespace South {\npublic class Shift { }\n}\n",
      "Bay.cs": "using North;\nnamespace League;\npublic class Bay {\n  public Outcome<int> Outcome { get; set; }\n  public Shift Shift { get; set; }\n  string A() => Board.Show(Outcome);\n  string B() => Board.Show(Shift);\n}\n",
    };
    expect(await referencesOf(twins)).toEqual(["Bay.A | Outcome -> Twins.cs:4 Outcome", "Bay.B | Shift -> Twins.cs:2 Shift"]);
  });

  it("states none where only a library base could declare the name", async () => {
    const files = { "Player.cs": "namespace League;\npublic class Player { }\n", "Desk.cs": "using Vendor.Web;\nnamespace League;\npublic class Desk : WebDesk {\n  string A() => Show(Player);\n}\n" };
    expect(await referencesOf(files)).toEqual([]);
  });

  it("states none onto a class of the same file, nor beside a method group", async () => {
    expect(await referencesOf(match("string Own() => nameof(Match); object A(int[] ids) => ids.Select(ToDto); string D() => nameof(ToDto);"))).toEqual([]);
  });
});
