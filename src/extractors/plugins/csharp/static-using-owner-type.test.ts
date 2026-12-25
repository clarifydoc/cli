/**
 * `using static Garage.Mechanic;` brings the static members and the nested types of `Mechanic` into scope, never the name
 * `Mechanic`: that name is the class the namespace lookup finds, or the one an alias names.
 */
import { describe, it, expect } from "vitest";
import { analyzeEach } from "../../../core/scan-testkit.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const mechanic = (namespace: string, more = ""): string => `namespace ${namespace};
public class Mechanic {
    public static void Tune() {}
    public void Wash() {}
${more}}
`;
const SQUAD = {
  "Garage/Mechanic.cs": mechanic("Garage", "    public class Tool { public void Turn() {} }\n"),
  "League/Mechanic.cs": mechanic("League"),
};
const BODY = `    void OnClass() { Mechanic.Tune(); }
    void Built() { new Mechanic().Wash(); }
    void Given(Mechanic m) { m.Wash(); }
`;
const PIT = "Pits/Pit.cs";
const pit = (usings: string, namespace: string, body = BODY): string => `${usings}\nnamespace ${namespace};\nclass Pit {\n${body}}\n`;

/** Every link of the pit, as `caller callName -> folder of the target`. */
async function linksOf(source: string, files: Record<string, string> = SQUAD): Promise<string[]> {
  return buildSymbolLinks(await analyzeEach({ ...files, [PIT]: source }, { language: () => "csharp" }))
    .filter((l) => l.sourceFile === PIT && l.relation !== "reference")
    .map((l) => `${l.sourceSymbol.split(".").pop()} ${l.callName} -> ${l.targetFile.split("/").at(-2)}`)
    .sort();
}
const on = (folder: string): string[] => [`Built new Mechanic -> ${folder}`, `Built new Mechanic().Wash -> ${folder}`, `Given m.Wash -> ${folder}`, `OnClass Mechanic.Tune -> ${folder}`];

describe("`using static` does not name its type", () => {
  it.each([
    ["the file's own namespace", "using static Garage.Mechanic;", "League"],
    ["an enclosing namespace", "using static Garage.Mechanic;", "League.Cup"],
    ["an imported namespace", "using static Garage.Mechanic;\nusing League;", "Cup"],
    ["an alias", "using static Garage.Mechanic;\nusing Mechanic = League.Mechanic;", "Cup"],
  ])("the name is the class of %s", async (_name, usings, namespace) => {
    expect(await linksOf(pit(usings, namespace))).toEqual(on("League"));
  });

  it("written inside the namespace block, the same", async () => {
    expect(await linksOf(`namespace League\n{\n    using static Garage.Mechanic;\n    class Pit {\n${BODY}    }\n}\n`)).toEqual(on("League"));
  });

  it("a `using` of its namespace, or its own namespace, names the type", async () => {
    expect(await linksOf(pit("using static Garage.Mechanic;\nusing Garage;", "Cup"))).toEqual(on("Garage"));
    expect(await linksOf(pit("using static Garage.Mechanic;", "Garage"))).toEqual(on("Garage"));
  });

  it("its static member called bare and its nested type stay its own", async () => {
    const body = "    void Bare() { Tune(); }\n    void Nested(Tool t) { t.Turn(); }\n";
    expect(await linksOf(pit("using static Garage.Mechanic;", "League", body))).toEqual(["Bare Tune -> Garage", "Nested t.Turn -> Garage"]);
  });

  it("a library's `using static` links no project namesake out of sight", async () => {
    expect(await linksOf(pit("using static Thirdparty.Mechanic;", "Cup"))).toEqual([]);
    expect(await linksOf(pit("using static Thirdparty.Mechanic;", "League"))).toEqual(on("League"));
  });

  it("states the wildcard on the import", async () => {
    const [a] = await analyzeEach({ "A.cs": "using static Garage.Mechanic;\nusing Garage;\nusing Fixer = Garage.Mechanic;\nclass A {}\n" }, { language: () => "csharp" });
    expect(a!.imports.map((i) => i.glob)).toEqual([true, undefined, undefined]);
  });
});
