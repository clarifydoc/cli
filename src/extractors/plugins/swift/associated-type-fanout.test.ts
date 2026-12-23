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

  it("a conforming type's typealias binds the placeholder: an overload of the same count over another type is no witness", async () => {
    const src = `import Foundation

struct Wire { var length: Int }

protocol CarConverter {
    associatedtype SwiftType
    static func lower(_ value: SwiftType) -> Wire
}

enum EngineConverter: CarConverter {
    typealias SwiftType = Data
    struct Gearbox { typealias SwiftType = String }

    static func lower(_ value: Data) -> Wire { return Wire(length: value.count) }
    static func lower(_ value: String) -> Wire { return Wire(length: value.count) }
}

enum TyreConverter: CarConverter {
    static func lower(_ value: Data) -> Wire { return Wire(length: 0) }
    static func lower(_ value: String) -> Wire { return Wire(length: 1) }
}
`;
    const [a] = await analyzeAll({ "Converters.swift": src });
    expect(a!.classes.find((c) => c.name === "EngineConverter")!.memberTypeAliases).toEqual({ SwiftType: "Data" });
    const links = buildSymbolLinks([a!])
      .filter((l) => l.strategy === "interface-fanout")
      .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`)
      .sort();
    // No alias on TyreConverter: nothing binds the placeholder, so both overloads of the count stay candidates.
    expect(links).toEqual([
      "CarConverter.lower:7 -> EngineConverter.lower:14",
      "CarConverter.lower:7 -> TyreConverter.lower:19",
      "CarConverter.lower:7 -> TyreConverter.lower:20",
    ]);
  });

  it("a witness written through the alias name is the witness: no labelled namesake and no other type wins", async () => {
    const src = `import Foundation

protocol BrakeKit {
    associatedtype Pad
    func fit(_ pad: Pad) -> Int
}

struct DiscBrake: BrakeKit {
    typealias Pad = Data
    func fit(_ pad: Pad) -> Int { return pad.count }
    func fit(_ label: String) -> Int { return label.count }
}

struct DrumBrake: BrakeKit {
    typealias Pad = Data
    func fit(_ pad: Pad) -> Int { return pad.count }
    func fit(spare: Data) -> Int { return 0 }
}
`;
    const [a] = await analyzeAll({ "Brakes.swift": src });
    const links = buildSymbolLinks([a!])
      .filter((l) => l.strategy === "interface-fanout")
      .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`)
      .sort();
    expect(links).toEqual(["BrakeKit.fit:5 -> DiscBrake.fit:10", "BrakeKit.fit:5 -> DrumBrake.fit:16"]);
  });

  it("a protocol written on one line states its associated types too", async () => {
    const src = `import Foundation

protocol KitConverter { associatedtype Shirt; associatedtype Boot: Sendable; static func fit(_ value: Shirt) -> Int }

enum HomeKit: KitConverter { typealias Shirt = Data; typealias Boot = Int
    static func fit(_ value: Data) -> Int { return value.count }
    static func fit(_ value: Data, _ body: (Int) -> Void) { body(value.count) }
}
`;
    const [a] = await analyzeAll({ "Kit.swift": src });
    expect(a!.classes.find((c) => c.name === "KitConverter")!.typeParameterNames).toEqual(["Shirt", "Boot"]);
    expect(a!.classes.find((c) => c.name === "HomeKit")!.memberTypeAliases).toEqual({ Shirt: "Data", Boot: "Int" });
    const links = buildSymbolLinks([a!]).filter((l) => l.strategy === "interface-fanout").map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}:${l.targetLine}`);
    expect(links).toEqual(["KitConverter.fit -> HomeKit.fit:6"]);
  });

  const brakeKit = `import Foundation

protocol BrakeKit {
    associatedtype Pad
    func fit(_ pad: Pad) -> Int
}
extension BrakeKit { func bleed() {} }
`;
  const fits = `    func fit(_ pad: Data) -> Int { return pad.count }
    func fit(_ label: String) -> Int { return label.count }
`;
  const fanout = async (files: Record<string, string>): Promise<string[]> =>
    buildSymbolLinks(await analyzeAll(files))
      .filter((l) => l.strategy === "interface-fanout")
      .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetFile} ${l.targetSymbol}:${l.targetLine}`)
      .sort();

  it("an alias on any part of the type binds the placeholder: the body, an extension beside it, another file's", async () => {
    expect(await fanout({
      "BrakeKit.swift": brakeKit,
      "Ceramic.swift": `struct CeramicBrake {\n    typealias Pad = Data\n${fits}}\nextension CeramicBrake: BrakeKit {}\n`,
      "Drum.swift": `struct DrumBrake: BrakeKit {\n${fits}}\nextension DrumBrake {\n    typealias Pad = Data\n}\nextension DrumBrake {\n    func polish() {}\n}\n`,
      "Steel.swift": `struct SteelBrake {\n${fits}}\n`,
      "Steel+Kit.swift": `extension SteelBrake: BrakeKit {\n    typealias Pad = String\n}\n`,
    })).toEqual([
      "BrakeKit.fit:5 -> Ceramic.swift CeramicBrake.fit:3",
      "BrakeKit.fit:5 -> Drum.swift DrumBrake.fit:2",
      "BrakeKit.fit:5 -> Steel.swift SteelBrake.fit:3",
    ]);
  });

  it("an alias nobody can tell binds nothing: written twice under `#if`, or on a part of one of two namesakes", async () => {
    expect(await fanout({
      "BrakeKit.swift": brakeKit,
      "Disc.swift": `struct DiscBrake: BrakeKit {\n#if os(iOS)\n    typealias Pad = Data\n#else\n    typealias Pad = String\n#endif\n${fits}}\n`,
      "Hand.swift": `private struct HandBrake: BrakeKit {\n${fits}}\n`,
      "Spare.swift": `private struct HandBrake {}\nextension HandBrake {\n    typealias Pad = String\n}\n`,
    })).toEqual([
      "BrakeKit.fit:5 -> Disc.swift DiscBrake.fit:7",
      "BrakeKit.fit:5 -> Disc.swift DiscBrake.fit:8",
      "BrakeKit.fit:5 -> Hand.swift HandBrake.fit:2",
      "BrakeKit.fit:5 -> Hand.swift HandBrake.fit:3",
    ]);
  });

  it("an alias of another file's private namesake binds nothing on an extension of a type declared elsewhere", async () => {
    expect(await fanout({
      "BrakeKit.swift": brakeKit,
      "Hand.swift": `import CarKit\nextension HandBrake: BrakeKit {\n${fits}}\n`,
      "Spare.swift": `private struct HandBrake {\n    typealias Pad = String\n}\n`,
    })).toEqual(["BrakeKit.fit:5 -> Hand.swift HandBrake.fit:3", "BrakeKit.fit:5 -> Hand.swift HandBrake.fit:4"]);
  });
});
