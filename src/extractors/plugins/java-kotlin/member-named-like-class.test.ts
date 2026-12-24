/**
 * A Kotlin member function named like its class or a supertype is an ordinary member: a bare call in the class runs it,
 * before the constructor of the class it is named after. Kotlin writes a constructor `constructor(…)`, never by the
 * class's name, so the rule that keeps a C++ `Lorry(3)` a construction does not hold. Through the real per-file pipeline.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

async function linksOf(src: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "named-like-class-"));
  const out = await mkdtemp(join(tmpdir(), "named-like-class-out-"));
  await writeFile(join(root, "Garage.kt"), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, "Garage.kt"), relativePath: "Garage.kt", language: "kotlin" },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return buildSymbolLinks([result!.analysis])
    .filter((l) => !l.navigational && l.relation !== "reference" && !l.callName.startsWith("new "))
    .map((l) => `${l.sourceLine} -> ${l.targetSymbol}@${l.targetLine}`)
    .sort();
}

describe("a bare Kotlin call of a member named like a class", () => {
  it("is the member, for the class's own name and for a supertype's", async () => {
    expect(await linksOf(`package league

open class Rig
class Car : Rig() {
  fun Rig(gear: Int): Int = gear
  fun Car(gear: Int): Int = gear
  fun start(): Int = Rig(3)
  fun stop(): Int = Car(3)
}
interface Bay
class Depot : Bay {
  private fun Bay(row: Int): Int = row
  fun open(): Int = Bay(3)
}
`)).toEqual(["13 -> Depot.Bay@12", "7 -> Car.Rig@5", "8 -> Car.Car@6"]);
  });
});
