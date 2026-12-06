/**
 * Two classes of one name nested in different functions of one file (`class Fan(FakeClub)` in `test_a` and in `test_b`),
 * each calling `super()`, keep a link each: the linker's dedupe tells their methods apart by the id they get last, the
 * way it does two nested functions of one name. `super().__init__()` reaches the first ancestor declaring it.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { dedupSymbolLinks } from "../../../core/symbol-dedup.js";
import { qualifyNestedSymbols } from "../../../core/owner-paths.js";
import type { FileAnalysis, ProjectAnalysis } from "../../../types/analysis.js";

async function analyze(rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "nested-twin-"));
  const out = await mkdtemp(join(tmpdir(), "nested-twin-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: "python" as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const source = `class FakeClub:
    def find(self, name):
        return name

    def get(self, name):
        return name


def test_a():
    class Fan(FakeClub):
        def find(self, name):
            return super().find(name)

        def get(self, name):
            return super().get(name)

    return Fan()


def test_b():
    class Fan(FakeClub):
        def find(self, name):
            return super().find(name)

        def get(self, name):
            return super().get(name)

    return Fan()
`;

describe("python classes of one name nested in two functions", () => {
  it("both classes' super() calls reach the base's methods", async () => {
    const a = await analyze("test_fans.py", source);
    const symbolLinks = dedupSymbolLinks(buildSymbolLinks([a])).filter((l) => l.targetSymbol.startsWith("FakeClub."));
    qualifyNestedSymbols({ symbolLinks } as unknown as ProjectAnalysis, [a]);
    expect(symbolLinks.map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}`).sort()).toEqual([
      "test_a.Fan.find@12 -> FakeClub.find",
      "test_a.Fan.get@15 -> FakeClub.get",
      "test_b.Fan.find@23 -> FakeClub.find",
      "test_b.Fan.get@26 -> FakeClub.get",
    ]);
  });

  it("super().__init__() walks past a base that declares no __init__ to the first ancestor that does", async () => {
    const base = await analyze("model_base.py", "class Model:\n    def __init__(self, data):\n        self.data = data\n");
    const models = await analyze("models.py", `from model_base import Model


class GenericRef(Model):
    pass


class CreditRef(GenericRef):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
`);
    const links = buildSymbolLinks([base, models]).filter((l) => l.callName === "super().__init__").map((l) => `${l.sourceSymbol} -> ${l.targetFile}:${l.targetSymbol}`);
    expect(links).toEqual(["CreditRef.__init__ -> model_base.py:Model.__init__"]);
  });
});
