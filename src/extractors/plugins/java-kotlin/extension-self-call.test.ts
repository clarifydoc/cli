/**
 * A Kotlin extension whose body calls its own name with more arguments than it takes (`decode(node, kind, Context())`
 * inside `fun Decoder.decode(node, kind)`) runs the receiver's member, never itself: the receiver is no argument of a
 * bare call. A call its own parameters do take (a default, a vararg, a trailing lambda) stays a recursion. Through the
 * real per-file pipeline and the linker.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

async function selfLinks(src: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "ext-self-"));
  const out = await mkdtemp(join(tmpdir(), "ext-self-out-"));
  await writeFile(join(root, "Referee.kt"), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, "Referee.kt"), relativePath: "Referee.kt", language: "kotlin" },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return buildSymbolLinks([result!.analysis]).filter((l) => l.sourceSymbol === l.targetSymbol).map((l) => `${l.sourceLine} ${l.callName}`).sort();
}

describe("Kotlin extension calling its own name", () => {
  it("a call its parameters cannot take is no recursion; one they take is", async () => {
    expect(await selfLinks(`package league

class Pitch
class Kind
class Context

interface Decoder<T> {
  fun decode(pitch: Pitch, kind: Kind, context: Context): T
}

class RefereeTest {
  private fun <T> Decoder<T>.decode(pitch: Pitch, kind: Kind): T =
    decode(pitch, kind, Context())

  fun run(laps: Int, done: () -> Unit) {
    if (laps > 0) run(laps - 1) { done() }
  }

  fun whistle(times: Int, loud: Boolean = false) {
    whistle(times - 1)
  }
}
`)).toEqual(["16 run", "20 whistle"]);
  });
});
