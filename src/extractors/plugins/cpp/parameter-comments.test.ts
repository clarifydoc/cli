/**
 * A comment inside a parameter list (`Squad(  // NOLINT(...)\n const Squad<int>& other)`, a block comment between
 * the type and the name) is no part of the parameter's type: the type stays the class, so `other.size()` in the
 * constructor's initializer links to `Squad::size` instead of being vetoed by a type of comment text.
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

const source = `template <typename T>
class Squad {
 public:
  Squad() {}
  Squad(  // NOLINT(google-explicit-constructor)
      const Squad<int>& other)
      : size_(other.size()) {}
  Squad(const /* the other squad */ Squad<T>& other, int x /* shirt */) : size_(other.size()) {}
  int size() const { return size_; }
 private:
  int size_ = 0;
};
`;

const reads: Array<[string, () => FileAnalysis]> = [
  ["antlr reader", () => ({ ...extractWithRegex(source, "league/squad.h", "cpp", undefined, readCpp(source)), projectId: "root" })],
  ["regex reading", () => ({ ...extractWithRegex(source, "league/squad.h", "cpp"), projectId: "root" })],
];

describe("C++ parameter list comments", () => {
  it.each(reads)("keeps comment text out of a parameter's type (%s)", (_name, read) => {
    const a = read();
    const squads = a.classes.find((c) => c.name === "Squad")!.methods.filter((m) => m.name === "Squad" && m.params.length > 0);
    expect(squads.map((m) => m.params.map((p) => `${p.name}: ${p.type}`))).toEqual([["other: const Squad<int>"], ["other: const Squad<T>", "x: int"]]);
    const links = buildSymbolLinks([a]).filter((l) => l.callName === "other.size").map((l) => [l.sourceLine, l.targetSymbol]);
    expect(links).toContainEqual([7, "Squad.size"]);
  });
});
