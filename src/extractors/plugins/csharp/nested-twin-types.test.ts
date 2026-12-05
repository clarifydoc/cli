import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

/**
 * C# looks a bare type name up in the classes around it before the namespace: inside `Pitch.Keeper`, `Mower` is
 * `Pitch.Mower` when `Pitch` nests one, whichever `Mower` the file declares last. A class outside `Pitch` keeps the
 * namespace's `Mower` (the decoy). Fields, properties, parameters, `new` and typed locals all name the type bare.
 */
const NESTED = "        public class Mower { public bool Cut() => true; public bool Edge() => true; public bool Roll() => true; }\n";
const TOP = "    public class Mower { public bool Cut() => false; public bool Edge() => false; public bool Roll() => false; }\n";
const KEEPER =
  "        public class Keeper {\n" +
  "            private Mower _mower;\n" +
  "            public Mower Kit { get; set; }\n" +
  "            public bool ByField() => _mower.Cut();\n" +
  "            public bool ByParam(Mower m) => m.Cut();\n" +
  "            public bool ByProp() => Kit.Edge();\n" +
  "            public bool ByVar() { var m = new Mower(); return m.Roll(); }\n" +
  "        }\n";
const GROUNDSMAN = "    public class Groundsman {\n        private Mower _mower;\n        public bool Trim() => _mower.Cut();\n    }\n";

const PROJECTS: Record<string, Record<string, string>> = {
  after: { "Pitch.cs": `namespace League {\n    public static class Pitch {\n${NESTED}${KEEPER}    }\n${TOP}${GROUNDSMAN}}\n` },
  before: { "Pitch.cs": `namespace League {\n${TOP}    public static class Pitch {\n${NESTED}${KEEPER}    }\n${GROUNDSMAN}}\n` },
  partial: {
    "Pitch.Base.cs":
      "namespace League {\n    public static partial class Pitch {\n" +
      "        public class Base { protected Mower _mower; }\n" + NESTED +
      `    }\n${TOP}}\n`,
    "Pitch.Keeper.cs":
      "namespace League {\n    public static partial class Pitch {\n" +
      "        public class Reserve : Base { public bool Inherited() => _mower.Cut(); }\n" +
      "    }\n}\n",
  },
};

describe("a C# bare type name inside its owner takes the nested twin", () => {
  let dir: string;
  const links: Record<string, string[]> = {};

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cs-twin-"));
    for (const [project, files] of Object.entries(PROJECTS)) {
      for (const [rel, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, project, rel)), { recursive: true });
        await writeFile(join(dir, project, rel), text);
      }
      await analyze({ projectRoot: join(dir, project), outputDir: join(dir, `out-${project}`), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, `out-${project}`));
      links[project] = summary.symbolLinks
        .filter((l) => /^(?:Cut|Edge|Roll|Mower)$/.test(l.callName.replace(/^new /, "").split(".").pop() ?? "") && l.relation !== "reference")
        .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol} ${l.confidence === "AMBIGUOUS" ? "AMBIGUOUS" : "ok"}`)
        .sort();
    }
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const keeper = [
    "Pitch.Keeper.ByField _mower.Cut -> Pitch.Mower.Cut ok",
    "Pitch.Keeper.ByParam m.Cut -> Pitch.Mower.Cut ok",
    "Pitch.Keeper.ByProp Kit.Edge -> Pitch.Mower.Edge ok",
    "Pitch.Keeper.ByVar m.Roll -> Pitch.Mower.Roll ok",
    "Pitch.Keeper.ByVar new Mower -> Pitch.Mower ok",
  ];
  const decoy = "Groundsman.Trim _mower.Cut -> Mower.Cut ok";

  it("takes the nested twin when the top-level one is declared after the owner", () => {
    expect(links.after).toEqual([decoy, ...keeper].sort());
  });

  it("takes the nested twin when the top-level one is declared before the owner", () => {
    expect(links.before).toEqual([decoy, ...keeper].sort());
  });

  it("takes the nested twin for a field inherited from a base in another partial file", () => {
    expect(links.partial).toEqual(["Pitch.Reserve.Inherited _mower.Cut -> Pitch.Mower.Cut ok"]);
  });
});
