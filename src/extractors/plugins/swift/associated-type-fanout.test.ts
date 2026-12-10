/**
 * A protocol's `associatedtype` is a placeholder its requirements write (`static func lower(_ value: SwiftType)`), so the
 * protocol states it in `ClassInfo.typeParameterNames`: a conforming type that also declares another overload of the
 * requirement's name (one taking a closure) is reached at its witness, `lower(_ value: Data)`, never at none and never at
 * the closure-taking one. Through the real per-file pipeline and the linker (real-repo FP).
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "assoc-fanout-"));
  const out = await mkdtemp(join(tmpdir(), "assoc-fanout-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "swift" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const converters = `import Foundation

struct Wire {
    var length: Int
}

fileprivate protocol CarConverter {
    associatedtype SwiftType
    associatedtype WireType: Sendable

    static func lower(_ value: SwiftType) -> WireType
    static func lift(_ value: WireType) throws -> SwiftType
}

fileprivate enum EngineConverter: CarConverter {
    typealias SwiftType = Data
    typealias WireType = Wire

    static func lower<R>(_ value: Data, _ body: (Wire) throws -> R) rethrows -> R {
        return try body(Wire(length: value.count))
    }

    static func lower(_ value: Data) -> Wire {
        fatalError("plain lower is not available")
    }

    static func lift(_ value: Wire) throws -> Data {
        fatalError("cannot lift")
    }
}

fileprivate enum PaintMixer {
    static func lower(_ value: Data) -> Wire {
        return Wire(length: 0)
    }
}
`;

describe("Swift associated types", () => {
  it("a protocol states its associated types as the placeholders its requirements write", async () => {
    const [a] = await analyzeAll({ "Converters.swift": converters });
    expect(a!.classes.find((c) => c.name === "CarConverter")!.typeParameterNames).toEqual(["SwiftType", "WireType"]);
    expect(a!.classes.find((c) => c.name === "EngineConverter")!.typeParameterNames).toBeUndefined();
  });

  it("a requirement over an associated type fans out to the witness, not to the extra overload", async () => {
    const links = buildSymbolLinks(await analyzeAll({ "Converters.swift": converters }))
      .filter((l) => l.strategy === "interface-fanout")
      .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`)
      .sort();
    expect(links).toEqual(["CarConverter.lift:12 -> EngineConverter.lift:27", "CarConverter.lower:11 -> EngineConverter.lower:23"]);
  });
});
