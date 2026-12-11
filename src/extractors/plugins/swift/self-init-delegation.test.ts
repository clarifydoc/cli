/**
 * `self.init(len:data:)` in an extension's initializer of a type the project only extends is the type's own memberwise
 * initializer, which no project file declares. Read by the patterns (the parse refused the file), the call names no
 * labels, and it reached the very initializer that writes it: a constructor delegating to itself never returns, so
 * that link is never made. (real-repo FP)
 */
import { beforeAll, describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["swift"]);
});

const TYRE = `import Foundation

fileprivate extension TyreBytes {
    init(bufferPointer: UnsafeBufferPointer<UInt8>) {
        self.init(len: Int32(bufferPointer.count), data: bufferPointer.baseAddress)
    }

    init(rawBufferPointer: UnsafeRawBufferPointer) {
        self.init(
            len: Int32(rawBufferPointer.count),
            data: rawBufferPointer.baseAddress?.assumingMemoryBound(to: UInt8.self)
        )
    }
}
`;

describe("Swift self.init in an initializer", () => {
  it("never links the initializer that writes it", () => {
    const file = { ...extractWithRegex(TYRE, "Sources/Garage/Tyre.swift", "swift"), projectId: "root" };
    // The initializers span lines 4-6 and 8-13: no call inside one reaches it.
    const spans: Record<number, [number, number]> = { 4: [4, 6], 8: [8, 13] };
    const own = buildSymbolLinks([file]).filter((l) => {
      const span = spans[l.targetLine];
      return l.callName === "self.init" && !!span && l.sourceLine >= span[0] && l.sourceLine <= span[1];
    });
    expect(own.map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}@${l.targetLine}`)).toEqual([]);
  });
});
