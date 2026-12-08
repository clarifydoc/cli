/**
 * A construction whose class has one constructor of the count keeps its link on that constructor when an argument the
 * ranking cannot place is a `null` or a value: `new Fixture(null, "derby")` into `Fixture(Long, String)` (a boxed type
 * reads as a value, which `null` would misfit), or a name the function binds twice. Only an argument of a project class
 * meeting a value parameter moves the link to the class. Kotlin namesakes nested in two types (`Home.Kit`, `Away.Kit`) keep the class the constructor is in.
 * Through the real per-file pipeline and the linker.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(rel: string, src: string, language: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "lone-ctor-"));
  const out = await mkdtemp(join(tmpdir(), "lone-ctor-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const fixture = `package league;
class Fixture {
  Fixture() { }
  Fixture(Long id, String name) { }
}
class Calendar {
  void plan() {
    Fixture f = new Fixture(null, "derby");
  }
  void sort(java.util.List<java.util.Map<String, Object>> rows, java.util.Set<String> keys) {
    for (java.util.Map<String, Object> s : rows) { }
    for (String s : keys) {
      Fixture g = new Fixture(1L, s);
    }
  }
}
`;

const kits = `package league

class Club(val name: String)
class Ground(val name: String)

sealed interface Home {
    data class Kit(val club: Club, val number: Int, val shirt: String) : Home
}

sealed interface Away {
    data class Kit(val club: Club, val number: Long?) : Away
}

fun pack(club: Club) {
    val kit = Away.Kit(club, null)
}

fun lend(club: Club, ground: Ground) {
    val kit = Away.Kit(club, ground)
}
`;

describe("a lone constructor of the count", () => {
  it("keeps a construction passing null, or a name bound twice, on the constructor", async () => {
    const a = await analyze("Calendar.java", fixture, "java");
    const links = buildSymbolLinks([a]).filter((l) => l.callName.endsWith("Fixture"));
    expect(links.map((l) => `${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`).sort()).toEqual(["13 -> Fixture.Fixture:4", "8 -> Fixture.Fixture:4"]);
  });

  it("keeps a nested namesake's construction on its own class", async () => {
    const a = await analyze("Kits.kt", kits, "kotlin");
    const links = buildSymbolLinks([a]).filter((l) => /Kit$/.test(l.callName));
    expect(links.map((l) => `${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`).sort()).toEqual(["15 -> Kit.constructor:11", "19 -> Kit:11"]);
  });
});
