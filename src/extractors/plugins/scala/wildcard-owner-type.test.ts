/**
 * `import com.example.garage.Mechanic._` (Scala 3 `.*`), and a brace import listing members, bring what `Mechanic` holds
 * into scope, never the name `Mechanic`: that name is the class of the file's own package, or the one another import names.
 */
import { describe, it, expect } from "vitest";
import { analyzeEach } from "../../../core/scan-testkit.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const mechanic = (pkg: string, more = ""): string => `package ${pkg}
class Mechanic {
  def wash(): Unit = {}
}
object Mechanic {
  def tune(): Unit = {}
${more}}
`;
const SQUAD = {
  "src/com/example/garage/Mechanic.scala": mechanic("com.example.garage", "  class Tool { def turn(): Unit = {} }\n"),
  "src/com/example/league/Mechanic.scala": mechanic("com.example.league"),
};
const BODY = `  def onClass(): Unit = { Mechanic.tune() }
  def built(): Unit = {
    val x = new Mechanic()
    x.wash()
  }
  def given1(m: Mechanic): Unit = { m.wash() }
`;
const pit = (pkg: string, imports: string, body = BODY): string => `package ${pkg}\n${imports}\nclass Pit {\n${body}}\n`;

async function pitLinks(source: string, files: Record<string, string> = SQUAD) {
  const PIT = `src/${/^package (.+)$/m.exec(source)![1]!.replaceAll(".", "/")}/Pit.scala`;
  const links = buildSymbolLinks(await analyzeEach({ ...files, [PIT]: source }, { language: () => "scala" }));
  return links.filter((l) => l.sourceFile === PIT && l.relation !== "reference");
}
/** Every link of the pit, as `caller callName -> folder of the target`. */
const linksOf = async (source: string, files?: Record<string, string>): Promise<string[]> =>
  (await pitLinks(source, files)).map((l) => `${l.sourceSymbol.split(".").pop()} ${l.callName} -> ${l.targetFile.split("/").at(-2)}`).sort();
const on = (folder: string): string[] => [`built Mechanic -> ${folder}`, `built x.wash -> ${folder}`, `given1 m.wash -> ${folder}`, `onClass Mechanic.tune -> ${folder}`];

describe("a wildcard import of an object's members does not name its type", () => {
  it.each([
    "import com.example.garage.Mechanic._",
    "import com.example.garage.Mechanic._ // the members",
    "import com.example.garage.Mechanic.*",
    "import com.example.garage.Mechanic.{tune, _}",
    "import com.example.garage.Mechanic.{tune}",
  ])("`%s`: the class of the file's own package", async (imports) => {
    expect(await linksOf(pit("com.example.league", imports))).toEqual(on("league"));
  });

  it("the members called bare are still the wildcard's", async () => {
    const body = "  def bare(): Unit = { tune() }\n  def nested(t: Tool): Unit = { t.turn() }\n";
    expect(await linksOf(pit("com.example.league", "import com.example.garage.Mechanic._", body))).toEqual(["bare tune -> garage", "nested t.turn -> garage"]);
  });

  it.each(["import com.example.garage.Mechanic", "import com.example.garage.{Mechanic, Bay}", "import com.example.garage._"])("`%s` beside the wildcard names the class", async (named) => {
    expect(await linksOf(pit("com.example.cup", `${named}\nimport com.example.garage.Mechanic._`))).toEqual(on("garage"));
  });

  it("an import naming the class keeps its certain construction link", async () => {
    const links = await pitLinks(pit("com.example.cup", "import com.example.garage.Mechanic\nimport com.example.garage.Mechanic._"));
    expect(links.find((l) => l.callName === "Mechanic")).toMatchObject({ confidence: "EXTRACTED", strategy: "import-file" });
  });

  it("a member of the object's own name is a member", async () => {
    const files = {
      "src/com/example/garage/horn.scala": "package com.example.garage\nobject horn {\n  def horn(): Unit = {}\n}\n",
      "src/com/example/garage/Kit.scala": "package com.example.garage\nobject Kit {\n  case class Kit(size: Int)\n}\n",
      "src/com/example/league/Kit.scala": "package com.example.league\ncase class Kit(size: Int)\n",
    };
    const body = "  def go(): Unit = {\n    horn()\n    Kit(3)\n  }\n";
    expect(await linksOf(pit("com.example.league", "import com.example.garage.horn._\nimport com.example.garage.Kit._", body), files)).toEqual(["go Kit -> garage", "go horn -> garage"]);
  });

  it("a class with a companion is built bare from its own package, a nested one only where an import reaches it", async () => {
    const files = {
      "src/com/example/league/Match.scala": "package com.example.league\ncase class Match(minutes: Int)\nobject Match\n",
      "src/com/example/league/Fixtures.scala": "package com.example.league\nobject Fixtures {\n  case class Round(n: Int)\n  object Round\n}\n",
    };
    const body = "  def go(): Unit = {\n    Match(3)\n    Round(1)\n  }\n";
    expect(await linksOf(pit("com.example.league", "", body), files)).toEqual(["go Match -> league"]);
    expect(await linksOf(pit("com.example.league", "import com.example.league.Fixtures.{Round}", body), files)).toEqual(["go Match -> league", "go Round -> league"]);
  });

  it("a brace list of other names, or a rename, brings no bare class of the package", async () => {
    const one = { "src/com/example/garage/Mechanic.scala": SQUAD["src/com/example/garage/Mechanic.scala"] };
    const body = "  def go(): Unit = { Mechanic(3) }\n";
    const at = (imports: string, b = body): Promise<string[]> => linksOf(pit("com.example.cup", imports, b), one);
    expect(await at("import com.example.garage.{Bay, Wrench}")).toEqual([]);
    expect(await at("import com.example.garage.{Mechanic => Fixer}")).toEqual([]);
    expect(await at("import com.example.garage.{Mechanic => Fixer}", "  def go(): Unit = { Fixer.tune() }\n")).toEqual(["go Fixer.tune -> garage"]);
    expect(await at("import com.example.garage.{\n  Bay,\n  Mechanic\n}")).toEqual(["go Mechanic -> garage"]);
    expect(await at("import com.example.garage.{Bay, _}")).toEqual(["go Mechanic -> garage"]);
  });

  describe("a value of the class's name nearer to the call is what it runs", () => {
    const league = (extra = ""): Record<string, string> => ({ "src/com/example/league/Match.scala": `package com.example.league\ncase class Match(minutes: Int)\n${extra}` });
    const consts = { "src/com/example/garage/Consts.scala": "package com.example.garage\nobject Consts {\n  val Match = List(1, 2)\n}\n" };
    it.each([
      ["a parameter", "", "  def go(Match: Int => Int): Int = {\n    Match(3)\n  }\n"],
      ["a local", "", "  def go(): Int = {\n    val Match = List(1, 2)\n    Match(1)\n  }\n"],
      ["a field", "", "  val Match = List(1, 2)\n  def go(): Int = {\n    Match(1)\n  }\n"],
      ["a wildcard's value", "import com.example.garage.Consts._", "  def go(): Int = {\n    Match(1)\n  }\n"],
    ])("%s", async (_, imports, body) => {
      expect(await linksOf(pit("com.example.league", imports, body), { ...league(), ...consts })).toEqual([]);
      expect(await linksOf(pit("com.example.league", imports, body), { ...league("object Match\n"), ...consts })).toEqual([]);
    });

    it("a capitalised name in a pattern binds none", async () => {
      const body = "  def go(pair: (Int, Int)): Int = {\n    val (Match, b) = pair\n    Match(3).minutes\n  }\n";
      expect(await linksOf(pit("com.example.league", "", body), league("object Match\n"))).toEqual(["go Match -> league"]);
    });
  });

  it("a trait with a companion is called, not constructed", async () => {
    const files = { "src/com/example/league/Kind.scala": "package com.example.league\ntrait Kind\nobject Kind {\n  def apply(n: Int): Kind = new Kind {}\n}\n" };
    const [link] = await pitLinks(pit("com.example.league", "", "  def go(): Kind = {\n    Kind(3)\n  }\n"), files);
    expect(link).toMatchObject({ callName: "Kind", targetSymbol: "Kind", strategy: "class-name", relation: "calls" });
  });

  it("a `_` beside a rename is no name of its own (real-repo FP)", async () => {
    const files = { "src/com/example/yard/queries/Rows.scala": "package com.example.yard.queries\nclass Row\nobject Rows {\n  def exists: Boolean = true\n}\n" };
    const body = "  def go(parts: List[Bay]): Boolean = parts.find(_.name.exists(_ == \"a\"))\n";
    const links = await pitLinks(pit("com.example.league", "import com.example.yard.queries.{Row => FirstRow, _}", body), files);
    expect(links.filter((l) => l.confidence !== "AMBIGUOUS")).toEqual([]);
  });

  it("states the wildcard on the import, its path without the star", async () => {
    const imports = ["import a.garage.Mechanic._", "import a.garage.Mechanic.*", "import a.garage.Mechanic.{tune, _}", "import a.garage.Mechanic", "import a.garage.Mechanic.{tune}"];
    const [a] = await analyzeEach({ "A.scala": `${imports.join("\n")}\nclass A\n` }, { language: () => "scala" });
    expect(a!.imports.map((i) => i.glob)).toEqual([true, true, true, undefined, undefined]);
    expect(new Set(a!.imports.map((i) => i.source))).toEqual(new Set(["a.garage.Mechanic"]));
  });
});
