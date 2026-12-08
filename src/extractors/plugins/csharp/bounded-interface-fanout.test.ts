/**
 * A generic interface's member written over a constrained type parameter (`void Handle(TEvent message)` under
 * `where TEvent : IEvent`) is read with the bound as its type, and the letter kept (`ParamInfo.typeParameter`): a class
 * implementing the interface for several events, one `Handle` overload each, is reached at every overload, never at none.
 * Through the real per-file pipeline and the linker.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "bounded-fanout-"));
  const out = await mkdtemp(join(tmpdir(), "bounded-fanout-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "csharp" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const handler = `namespace League.Messaging
{
    public interface IEvent {}
    public interface IOfficiate<TEvent> where TEvent : IEvent
    {
        void Handle(TEvent message);
    }
}
`;

describe("C# bounded type parameters", () => {
  it("a parameter written as a constrained letter keeps the letter beside its bound", async () => {
    const [a] = await analyzeAll({ "IOfficiate.cs": handler });
    const params = a!.classes.find((c) => c.name === "IOfficiate")!.methods[0]!.params;
    expect(params).toEqual([expect.objectContaining({ name: "message", type: "IEvent", typeParameter: "TEvent" })]);
  });

  it("the interface member fans out to every overload a class implements it with", async () => {
    const links = buildSymbolLinks(await analyzeAll({
      "IOfficiate.cs": handler,
      "Referee.cs": `using League.Messaging;
namespace League.Officials
{
    public class GoalEvent : IEvent {}
    public class CardEvent : IEvent {}
    public class Referee : IOfficiate<GoalEvent>, IOfficiate<CardEvent>
    {
        public void Handle(GoalEvent message) { }
        public void Handle(CardEvent message) { }
    }
}
`,
    })).filter((l) => l.strategy === "interface-fanout").map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`).sort();
    expect(links).toEqual(["IOfficiate.Handle:6 -> Referee.Handle:8", "IOfficiate.Handle:6 -> Referee.Handle:9"]);
  });
});
