import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A Java/Kotlin type written through its owner (`Right.Builder`) is the class nested in `Right`'s body: not the
 * `Builder` of another owner, not a top-level `Builder`, and nothing where `Right` holds none.
 */
describe("types written through their owner path, end to end", () => {
  let dir: string;
  let links: Array<{ sourceFile: string; callName: string; targetFile: string; targetSymbol: string }>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-owner-path-"));
    const src = join(dir, "app", "src");
    await mkdir(src, { recursive: true });
    const w = (name: string, text: string) => writeFile(join(src, name), text);
    await w("Left.java", "public class Left {\n  public static class Builder { public void twin() {} }\n}\n");
    await w("Right.java", "public class Right {\n  public static class Builder { public void twin() {} }\n  public static Right.Builder builder() { return new Builder(); }\n}\n");
    await w("Plain.java", "public class Plain { public void other() {} }\n");
    await w("Builder.java", "public class Builder { public void twin() {} }\n");
    await w("Club.java", "import org.immutables.value.Value;\n@Value.Immutable\npublic interface Club { String name(); }\n");
    await w("Garage.java", [
      "public class Garage {",
      "  void field() { Right.Builder b = new Right.Builder(); b.twin(); }",
      "  void param(Left.Builder p) { p.twin(); }",
      "  void ret() { Right.builder().twin(); }",
      "  void typed() { var x = new Left.Builder(); x.twin(); }",
      "  void none() { Plain.Builder b = new Plain.Builder(); b.twin(); }",
      "  void gen(ImmutableClub.Builder p) { p.name(\"a\"); }",
      "}",
    ].join("\n"));
    await w("Garage.kt", [
      "class GarageK {",
      "  fun field() { val b: Right.Builder = Right.Builder(); b.twin() }",
      "  fun none(p: Plain.Builder) { p.twin() }",
      "}",
    ].join("\n"));
    await w("Rules.java", "public class Rules {\n  public static class CupRules { public Span wait; }\n}\n");
    await w("Span.java", "public class Span { public int longer(int by) { return by; } }\n");
    await w("Pit.java", "public class Pit {\n  int chain(Rules.CupRules cfg) { return cfg.wait.longer(2); }\n}\n");
    await w("Pit.kt", "import Left as Away\nclass PitK {\n  fun renamed(a: Away.Builder) { a.twin() }\n}\n");
    await w("Pitch.kt", [
      "class Pitch {",
      "  interface Spot",
      "  class Goal(val a: Int) : Spot",
      "}",
      "class Court {",
      "  class Goal(val a: Int)",
      "}",
      "fun Pitch.Goal.widen(by: Int): Int = by",
      "fun Pitch.Spot.mark(): Int = 1",
      "fun Pitch.Spot.paint(): Int = 1",
      "fun Pitch.Goal.paint(): Int = 2",
      "class Marker {",
      "  fun own(g: Pitch.Goal?): Int = g?.widen(1) ?: 0",
      "  fun base(g: Pitch.Goal): Int = g.mark()",
      "  fun nearest(g: Pitch.Goal): Int = g.paint()",
      "  fun other(c: Court.Goal): Int = c.widen(1)",
      "}",
    ].join("\n"));
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    const summary = await loadReportSummary(join(dir, "out"));
    links = (summary.symbolLinks ?? []) as typeof links;
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const from = (file: string) => links.filter((l) => l.sourceFile.endsWith(file)).map((l) => `${l.callName} -> ${l.targetFile.split("/").pop()}:${l.targetSymbol}`).sort();

  it("reaches the owner's nested class from a declared local, a parameter, a return type and a construction", () => {
    const java = from("Garage.java");
    expect(java).toContain("b.twin -> Right.java:Right.Builder.twin");
    expect(java).toContain("p.twin -> Left.java:Left.Builder.twin");
    expect(java).toContain("Right.builder().twin -> Right.java:Right.Builder.twin");
    expect(java).toContain("x.twin -> Left.java:Left.Builder.twin");
    expect(java).toContain("new Right.Builder -> Right.java:Right.Builder");
  });

  it("never reaches a namesake when the owner holds no such class", () => {
    const all = [...from("Garage.java"), ...from("Garage.kt")];
    expect(all.filter((l) => /Builder\.twin|Builder$/.test(l) && l.includes("Plain"))).toEqual([]);
    expect(from("Garage.java").filter((l) => l.startsWith("new Plain.Builder"))).toEqual([]);
    // No `Plain.Builder` local or parameter reaches the top-level or another owner's `Builder`.
    expect(from("Garage.kt").filter((l) => l.startsWith("p.twin"))).toEqual([]);
    expect(from("Garage.java").filter((l) => l.startsWith("b.twin") && !l.includes("Right.java"))).toEqual([]);
  });

  it("reaches the generated Immutables builder through the written owner path", () => {
    expect(from("Garage.java")).toContain("p.name -> Club.java:ImmutableClub_Builder.name");
  });

  it("follows a member read on a value typed through its owner", () => {
    expect(from("Pit.java")).toContain("cfg.wait.longer -> Span.java:Span.longer");
  });

  it("reads an owner under the name an import gives it", () => {
    expect(from("Pit.kt").filter((l) => l.startsWith("a.twin"))).toEqual(["a.twin -> Left.java:Left.Builder.twin"]);
  });

  it("finds an extension function whose receiver is written through its owner, also on a type below it", () => {
    const links = from("Pitch.kt").filter((l) => /widen|mark|paint/.test(l));
    expect(links).toEqual(["g.mark -> Pitch.kt:mark", "g.paint -> Pitch.kt:paint(Pitch.Goal)", "g?.widen -> Pitch.kt:widen"]);
  });

  it("reads a Kotlin type through its owner path too", () => {
    expect(from("Garage.kt")).toContain("b.twin -> Right.java:Right.Builder.twin");
  });
});

/** Two packages declare a `Shop` that nests an `Entry`: the package written or imported says which one is meant. */
describe("types written through an owner two packages declare", () => {
  let scan: Scan;
  const shop = (pkg: string, wait: string) => `package ${pkg};\npublic class Shop {\n  public static class Entry { public ${wait} wait; public int rank() { return 1; } }\n}\n`;
  const wait = (pkg: string, name: string) => `package ${pkg};\npublic class ${name} { public int longer(int by) { return by; } }\n`;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/league/Shop.java": shop("league", "Span"),
      "src/league/Span.java": wait("league", "Span"),
      "src/cup/Shop.java": shop("cup", "Pause"),
      "src/cup/Pause.java": wait("cup", "Pause"),
      "src/cup/Written.java": `package cup;
public class Written {
  league.Shop.Entry field;
  int param(league.Shop.Entry e) { return e.rank(); }
  int built() { return new league.Shop.Entry().rank(); }
  int read(league.Shop.Entry e) { return e.wait.longer(1); }
  int own(Shop.Entry e) { return e.wait.longer(1); }
  int held() { return field.wait.longer(1); }
}
`,
      "src/cup/Library.java": `package cup;
import vendor.kit.Shop;
public class Library {
  int param(Shop.Entry e) { return e.rank(); }
  int read(Shop.Entry e) { return e.wait.longer(1); }
  int local() { var e = new league.Shop.Entry(); return e.rank(); }
  int typed() { league.Shop.Entry e = new league.Shop.Entry(); return e.rank(); }
  int foreign() { var e = new Shop.Entry(); return e.rank(); }
}
`,
      "src/cup/LibraryK.kt": `package cup
import vendor.kit.Shop
class LibraryK {
  fun local(): Int { val e = league.Shop.Entry(); return e.rank() }
  fun typed(): Int { val e: league.Shop.Entry = league.Shop.Entry(); return e.rank() }
  fun foreign(): Int { val e = Shop.Entry(); return e.rank() }
}
`,
      "src/cup/WrittenK.kt": `package cup
class WrittenK(val field: league.Shop.Entry) {
  fun param(e: league.Shop.Entry): Int = e.rank()
  fun read(e: league.Shop.Entry): Int = e.wait.longer(1)
  fun held(): Int = field.wait.longer(1)
  fun own(e: Shop.Entry): Int = e.wait.longer(1)
}
`,
      "src/cup/RenamedK.kt": `package cup
import league.Shop as LeagueShop
class RenamedK(val field: LeagueShop.Entry) {
  fun param(e: LeagueShop.Entry): Int = e.rank()
  fun read(e: LeagueShop.Entry): Int = e.wait.longer(1)
  fun held(): Int = field.wait.longer(1)
  fun own(e: Shop.Entry): Int = e.wait.longer(1)
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  const reached = (caller: string, member: string) =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.targetSymbol.endsWith(`.${member}`)).map((l) => l.targetFile.replace("src/", "")).sort();

  it("takes the owner of the package written in front of it", () => {
    for (const cls of ["Written", "WrittenK"]) {
      expect(reached(`${cls}.param`, "rank")).toEqual(["league/Shop.java"]);
      expect(reached(`${cls}.read`, "longer")).toEqual(["league/Span.java"]);
      expect(reached(`${cls}.held`, "longer")).toEqual(["league/Span.java"]);
      expect(reached(`${cls}.own`, "longer")).toEqual(["cup/Pause.java"]);
    }
    expect(reached("Written.built", "rank")).toEqual(["league/Shop.java"]);
  });

  it("takes an owner renamed on import from the package it is imported from", () => {
    expect(reached("RenamedK.param", "rank")).toEqual(["league/Shop.java"]);
    expect(reached("RenamedK.read", "longer")).toEqual(["league/Span.java"]);
    expect(reached("RenamedK.held", "longer")).toEqual(["league/Span.java"]);
    expect(reached("RenamedK.own", "longer")).toEqual(["cup/Pause.java"]);
  });

  it("takes an owner a library exports for no class of the project", () => {
    expect(reached("Library.param", "rank")).toEqual([]);
    expect(reached("Library.read", "longer")).toEqual([]);
  });

  it("keeps the package a local's construction is written with, beside a library's owner of the name (real-repo FP)", () => {
    for (const cls of ["Library", "LibraryK"]) {
      expect(reached(`${cls}.local`, "rank")).toEqual(["league/Shop.java"]);
      expect(reached(`${cls}.typed`, "rank")).toEqual(["league/Shop.java"]);
      expect(reached(`${cls}.foreign`, "rank")).toEqual([]);
    }
  });
});

/** An extension function's receiver written through its owner is that class, never a top-level class of its last name. */
describe("Kotlin extension functions beside a namesake of the nested receiver", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/league/State.kt": `package league
class State(val a: Int)
fun State.show(): Int = 1
`,
      "src/league/Screen.kt": `package league
class Screen {
  class State(val a: Int)
}
fun Screen.State.show(): Int = 2
class Printer {
  fun top(s: State) = s.show()
  fun nested(s: Screen.State) = s.show()
}
`,
      "src/league/Pitch.kt": `package league
class Pitch {
  interface Spot
  class Goal(val a: Int) : Spot
}
class Goal(val a: Int)
class Post(val a: Int) : Pitch.Spot
fun Goal.narrow(): Int = 1
fun Pitch.Goal.narrow(): Int = 2
fun Post.widen(): Int = 1
fun Pitch.Spot.widen(): Int = 2
fun Pitch.Goal.shrink(): Int = 1
class Marker {
  fun top(g: Goal) = g.narrow()
  fun nested(g: Pitch.Goal) = g.narrow()
  fun near(p: Post) = p.widen()
  fun without(g: Goal) = g.shrink()
}
`,
    });
  }, 60_000);
  afterAll(() => scan?.done());

  const reached = (caller: string) =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller).map((l) => `${l.targetFile.split("/").pop()}:${l.targetLine}`);

  it("keeps the top-level class's extension from the nested class's", () => {
    expect(reached("Printer.top")).toEqual(["State.kt:3"]);
    expect(reached("Printer.nested")).toEqual(["Screen.kt:5"]);
    expect(reached("Marker.top")).toEqual(["Pitch.kt:8"]);
    expect(reached("Marker.nested")).toEqual(["Pitch.kt:9"]);
    expect(reached("Marker.without")).toEqual([]);
  });

  it("takes the extension written for the value's own class before its base's", () => {
    expect(reached("Marker.near")).toEqual(["Pitch.kt:10"]);
  });
});

/** A C# path that is a namespace and a class of it (`Demo.League.CupRules`) is no class a type `League` elsewhere nests. */
describe("C# types written through a namespace a class is named like", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/Demo.csproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
      "src/League.cs": "namespace Demo.Rules\n{\n  public class League\n  {\n    public class CupRules\n    {\n      public Span Hold { get; set; }\n      public int Go() { return 3; }\n    }\n  }\n}\n",
      "src/CupRules.cs": "namespace Demo.League\n{\n  public class CupRules\n  {\n    public Demo.Rules.Pause Hold { get; set; }\n    public int Go() { return 1; }\n  }\n}\n",
      "src/Span.cs": "namespace Demo.Rules\n{\n  public class Span\n  {\n    public int Longer(int by) { return by; }\n  }\n}\n",
      "src/Pause.cs": "namespace Demo.Rules\n{\n  public class Pause\n  {\n    public int Longer(int by) { return by; }\n  }\n}\n",
      "src/Use.cs": "using Demo.Rules;\n\nnamespace Demo.App\n{\n  public class Use\n  {\n    public int Space(Demo.League.CupRules cfg) { return cfg.Hold.Longer(2); }\n    public int Go(Demo.League.CupRules cfg) { return cfg.Go(); }\n    public int Nested(Demo.Rules.League.CupRules cfg) { return cfg.Hold.Longer(2); }\n  }\n}\n",
    });
  }, 60_000);
  afterAll(() => scan?.done());

  const reached = (caller: string) =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.relation === "calls").map((l) => l.targetFile.split("/").pop());

  it("tells the namespace's class from the nested one", () => {
    expect(reached("Use.Space")).toEqual(["Pause.cs"]);
    expect(reached("Use.Go")).toEqual(["CupRules.cs"]);
    expect(reached("Use.Nested")).toEqual(["Span.cs"]);
  });
});
