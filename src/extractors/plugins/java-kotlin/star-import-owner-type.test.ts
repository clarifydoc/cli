/**
 * A wildcard of a type's members (`import static com.example.garage.Mechanic.*;`) brings `tune()` into scope, never the
 * name `Mechanic`: that name is the class of the file's own package, or the one another import names.
 */
import { describe, it, expect } from "vitest";
import { analyzeEach } from "../../../core/scan-testkit.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const mechanic = (pkg: string): string => `package ${pkg};
public class Mechanic {
  public static void tune() {}
  public void wash() {}
}
`;
/** A class `Shop` nesting a `Mechanic`. */
const nesting = (pkg: string): string => `package ${pkg};
public class Shop {
  public static class Mechanic {
    public static void tune() {}
    public void wash() {}
  }
}
`;
const SQUAD = {
  "src/com/example/garage/Mechanic.java": mechanic("com.example.garage"),
  "src/com/example/league/Mechanic.java": mechanic("com.example.league"),
};
const BODY = `  void onClass() { Mechanic.tune(); }
  void built() { new Mechanic().wash(); }
  void given(Mechanic m) { m.wash(); }
`;

const language = (rel: string) => (rel.endsWith(".kt") ? "kotlin" : rel.endsWith(".groovy") ? "groovy" : "java");

/** Every link of `file`, as `caller callName -> folder of the target`. */
async function linksOf(files: Record<string, string>, file: string): Promise<string[]> {
  return buildSymbolLinks(await analyzeEach(files, { language }))
    .filter((l) => l.sourceFile === file && l.relation !== "reference")
    .map((l) => `${l.sourceSymbol.split(".").pop()} ${l.callName} -> ${l.targetFile.split("/").at(-2)}`)
    .sort();
}
const java = (pkg: string, imports: string, body = BODY): string => `package ${pkg};\n${imports}\npublic class Pit {\n${body}}\n`;
const on = (folder: string): string[] => [`built new Mechanic -> ${folder}`, `built new Mechanic().wash -> ${folder}`, `given m.wash -> ${folder}`, `onClass Mechanic.tune -> ${folder}`];

describe("a wildcard import of a type's members does not name the type", () => {
  const PIT = "src/com/example/league/Pit.java";
  const inLeague = (imports: string, body?: string) => linksOf({ ...SQUAD, [PIT]: java("com.example.league", imports, body) }, PIT);

  it.each([
    "import static com.example.garage.Mechanic.*;",
    "import com.example.garage.Mechanic.*;",
    // The package's own class comes before one a package wildcard brings.
    "import com.example.garage.*;\nimport static com.example.garage.Mechanic.*;",
  ])("Java `%s`: the class of the file's own package", async (imports) => {
    expect(await inLeague(imports)).toEqual(on("league"));
  });

  it("the member called bare is still the wildcard's", async () => {
    expect(await inLeague("import static com.example.garage.Mechanic.*;", "  void bare() { tune(); }\n")).toEqual(["bare tune -> garage"]);
  });

  it("an explicit import beside the wildcard names the class", async () => {
    expect(await inLeague("import static com.example.garage.Mechanic.*;\nimport com.example.garage.Mechanic;")).toEqual(on("garage"));
  });

  it("the wildcard of the own package's class, and one beside a wildcard of its package, keep it", async () => {
    const garagePit = "src/com/example/garage/Pit.java";
    const own = java("com.example.garage", "import static com.example.garage.Mechanic.*;");
    expect(await linksOf({ ...SQUAD, [garagePit]: own }, garagePit)).toEqual(on("garage"));
    const cupPit = "src/com/example/cup/Pit.java";
    const beside = java("com.example.cup", "import com.example.garage.*;\nimport static com.example.garage.Mechanic.*;");
    expect(await linksOf({ ...SQUAD, [cupPit]: beside }, cupPit)).toEqual(on("garage"));
  });

  it("a package wildcard names no class of the package's last name", async () => {
    const files = {
      "src/com/example/league/util.java": "package com.example.league;\npublic class util { public static void blow() {} }\n",
      [PIT]: java("com.example.league", "import java.util.*;", "  void kick() { util.blow(); }\n"),
    };
    expect(await linksOf(files, PIT)).toEqual(["kick util.blow -> league"]);
  });

  it("a wildcard of a library type's members links no project namesake of a package out of sight", async () => {
    const files = { "src/com/example/garage/Mechanic.java": mechanic("com.example.garage"), [PIT]: java("com.example.league", "import static org.thirdparty.Mechanic.*;") };
    expect(await linksOf(files, PIT)).toEqual([]);
  });

  it("nor in a file without a package clause, whose own unnamed package still counts", async () => {
    const pit = "src/Pit.java";
    const body = java("x", "import static org.thirdparty.Mechanic.*;").replace("package x;\n", "");
    const garage = { "src/com/example/garage/Mechanic.java": mechanic("com.example.garage") };
    expect(await linksOf({ ...garage, [pit]: body }, pit)).toEqual([]);
    const script = "src/Pit.groovy";
    const groovy = "import static org.thirdparty.Mechanic.*\nclass Pit {\n  void given(Mechanic m) { m.wash() }\n}\n";
    expect(await linksOf({ ...garage, [script]: groovy }, script)).toEqual([]);
    const beside = { "src/Mechanic.java": mechanic("x").replace("package x;\n", ""), [pit]: body };
    expect(await linksOf(beside, pit)).toEqual(on("src"));
  });

  it("nor a class the file's package nests in another one", async () => {
    const files = {
      "src/com/example/league/Shop.java": nesting("com.example.league"),
      [PIT]: java("com.example.league", "import static org.thirdparty.Mechanic.*;"),
    };
    expect(await linksOf(files, PIT)).toEqual([]);
  });

  it("a wildcard of a nested type's members keeps the type where the file sees no other one", async () => {
    // `import a.garage.Shop.*;` brings the nested `Mechanic`; the league's `Yard.Mechanic` is out of sight.
    const cupPit = "src/com/example/cup/Pit.java";
    const files = {
      "src/com/example/garage/Shop.java": nesting("com.example.garage"),
      "src/com/example/league/Yard.java": nesting("com.example.league").replace("Shop", "Yard"),
      [cupPit]: java("com.example.cup", "import com.example.garage.Shop.*;\nimport static com.example.garage.Shop.Mechanic.*;"),
    };
    expect(await linksOf(files, cupPit)).toEqual(on("garage"));
  });

  it.each([
    ["a superclass", "Pit extends Shop", {}],
    ["a superclass further up", "Pit extends MidShop", { "src/com/example/garage/MidShop.java": "package com.example.garage;\npublic class MidShop extends Shop {}\n" }],
  ])("a type inherited from %s hides the package's own", async (_name, header, more) => {
    const files = {
      "src/com/example/garage/Shop.java": nesting("com.example.garage"),
      "src/com/example/league/Mechanic.java": mechanic("com.example.league"),
      ...more,
      [PIT]: java("com.example.league", "import com.example.garage.*;\nimport static com.example.garage.Shop.Mechanic.*;").replace("class Pit", `class ${header}`),
    };
    expect(await linksOf(files, PIT)).toEqual(on("garage"));
  });

  it("a value named like the wildcard's package keeps its guess", async () => {
    // Nothing declares a class `whistle`: the wildcard's path is all that says where `whistle.blow` leads.
    const files = {
      "src/com/example/whistle/Whistle.java": "package com.example.whistle;\npublic class Whistle { public void blow() {} }\n",
      [PIT]: java("com.example.league", "import com.example.whistle.*;", "  void kick(Object o) { whistle.blow(); }\n"),
    };
    expect(await linksOf(files, PIT)).toEqual(["kick whistle.blow -> whistle"]);
  });

  it("Kotlin and Groovy wildcards read the same", async () => {
    const kt = "src/com/example/league/Pit.kt";
    const kotlin = "package com.example.league\nimport com.example.garage.Mechanic.*\nclass Pit {\n  fun onClass() { Mechanic.tune() }\n  fun given(m: Mechanic) { m.wash() }\n}\n";
    expect(await linksOf({ ...SQUAD, [kt]: kotlin }, kt)).toEqual(["given m.wash -> league", "onClass Mechanic.tune -> league"]);
    const groovy = "src/com/example/league/Pit.groovy";
    const script = "package com.example.league\nimport static com.example.garage.Mechanic.*\nclass Pit {\n  void onClass() { Mechanic.tune() }\n  void given(Mechanic m) { m.wash() }\n}\n";
    expect(await linksOf({ ...SQUAD, [groovy]: script }, groovy)).toEqual(["given m.wash -> league", "onClass Mechanic.tune -> league"]);
  });

  it("states the wildcard on the import", async () => {
    const [a, b, c] = await analyzeEach({
      "A.java": "import static a.garage.Mechanic.*;\nimport a.garage.Pit;\nclass A {}\n",
      "B.kt": "import a.garage.*\nimport a.garage.Pit\nclass B\n",
      "C.groovy": "import static a.garage.Mechanic.*\nimport a.garage.Pit\nclass C {}\n",
    }, { language });
    for (const file of [a!, b!, c!]) expect(file.imports.map((i) => i.glob)).toEqual([true, undefined]);
  });
});
