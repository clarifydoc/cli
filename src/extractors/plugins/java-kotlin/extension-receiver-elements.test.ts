/**
 * Inside a Kotlin extension, a bare name the body binds nowhere is a member of the receiver (`items` in
 * `fun Tab.buildModel() = … items.map { item -> item.toNode() }`): the lambda's parameter is an element of that member,
 * as it is of `formation.items` in another extension. Through the real per-file pipeline and the linker.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "ext-elements-"));
  const out = await mkdtemp(join(tmpdir(), "ext-elements-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "kotlin" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

describe("Kotlin extension receiver members", () => {
  it("a lambda over a receiver member types its parameter by the member's elements", async () => {
    const links = buildSymbolLinks(await analyzeAll({
      "Layouts.kt": `package league

class Formation(val columns: Int, val items: List<Slot>)
class Slot(val id: String, val formation: Formation?)
class Tab(val columns: Int, val items: List<Slot>)
`,
      "TabAdapter.kt": `package league

class Node(val id: String, val children: List<Node>)
class Model(val root: Node)

fun Slot.toNode(): Node =
    Node(id, formation?.let { formation -> formation.items.map { item -> item.toNode() } } ?: emptyList())

fun Tab.buildModel(): Model {
    val columns = 2
    return Model(
        Node(
            "_ROOT_",
            items.map { item ->
                item.toNode()
            }
        )
    )
}
`,
    })).filter((l) => l.callName === "item.toNode").map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`).sort();
    expect(links).toEqual(["buildModel:15 -> toNode:6", "toNode:7 -> toNode:6"]);
  });
});
