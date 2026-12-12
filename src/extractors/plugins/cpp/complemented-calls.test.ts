/**
 * `~High(val)` with no object before it is the complement of the call `High(val)`, not a destructor call: the parser
 * reads `~High` as a destructor's name, so the call was lost wherever the file parsed whole. Only `obj.~Gear()`,
 * `p->~Gear()` and `Gear::~Gear()` call a destructor.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readCpp } from "./antlr.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const source = `struct Gear { int teeth; };
constexpr int High(Gear g) { return g.teeth; }
constexpr int Low(Gear g) { return g.teeth; }
constexpr Gear Make(int a, int b) { return Gear{a + b}; }
constexpr Gear Flip(Gear val) {
#if defined(GARAGE_FAST)
  return val;
#else
  return Make(~High(val), ~Low(val));
#endif
}
constexpr Gear Negate(Gear val) {
  return Make(~High(val) + 1, ~Low(val));
}
`;

const reads: Array<[string, () => FileAnalysis]> = [
  ["antlr reader", () => ({ ...extractWithRegex(source, "garage/gear.h", "cpp", undefined, readCpp(source)), projectId: "root" })],
  ["regex reading", () => ({ ...extractWithRegex(source, "garage/gear.h", "cpp"), projectId: "root" })],
];

describe("C++ complemented calls", () => {
  it.each(reads)("links the call under a complement (%s)", (_name, read) => {
    const links = buildSymbolLinks([read()])
      .filter((l) => l.sourceSymbol === "Flip" || l.sourceSymbol === "Negate")
      .map((l) => `${l.sourceSymbol}:${l.sourceLine} ${l.callName}->${l.targetLine}`)
      .sort();
    expect(links).toEqual([
      "Flip:9 High->2", "Flip:9 Low->3", "Flip:9 Make->4",
      "Negate:13 High->2", "Negate:13 Low->3", "Negate:13 Make->4",
    ]);
  });
});
