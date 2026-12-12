/**
 * A line comment after a parameter's comma (`std::ostream& os,  // NOLINT(...)`) belongs to no parameter: in a free
 * template function the next parameter keeps the class type, so `x.goals()` links to `Scorer::goals`. A file that
 * parses whole (a `(min)` declarator in the class included) reads the same as one the patterns read.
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

const source = `#include <ostream>
namespace league {
class Scorer {
 public:
  int goals() const { return goals_; }
  static constexpr int(min)() { return 0; }
  void set(int g) { goals_ = g; }
 private:
  int goals_ = 0;
};

template <typename CharT, typename Traits>
std::basic_ostream<CharT, Traits>& operator<<(
    std::basic_ostream<CharT, Traits>& os,  // NOLINT(runtime/references)
    const Scorer& x) {
  os << x.goals();
  return os;
}

template <typename CharT, typename Traits>
std::basic_istream<CharT, Traits>& operator>>(
    std::basic_istream<CharT, Traits>& is,  // NOLINT(runtime/references)
    Scorer& x) {                            // NOLINT(runtime/references)
  int g = 0;
  is >> g;
  x.set(g);
  return is;
}
}  // namespace league
`;

const reads: Array<[string, () => FileAnalysis]> = [
  ["antlr reader", () => ({ ...extractWithRegex(source, "league/scorer.h", "cpp", undefined, readCpp(source)), projectId: "root" })],
  ["regex reading", () => ({ ...extractWithRegex(source, "league/scorer.h", "cpp"), projectId: "root" })],
];

describe("C++ free function parameter comments", () => {
  it.each(reads)("keeps a comment after a comma out of the next parameter's type (%s)", (_name, read) => {
    const a = read();
    const ops = a.functions.filter((f) => f.name === "operator<<" || f.name === "operator>>");
    expect(ops.map((f) => f.params.map((p) => `${p.name}: ${p.type}`))).toEqual([
      ["os: basic_ostream<CharT, Traits>", "x: const Scorer"],
      ["is: basic_istream<CharT, Traits>", "x: Scorer"],
    ]);
    const links = buildSymbolLinks([a]).filter((l) => l.callName.startsWith("x.")).map((l) => `${l.callName}:${l.sourceLine}->${l.targetSymbol}`);
    expect(links).toEqual(["x.goals:16->Scorer.goals", "x.set:26->Scorer.set"]);
  });
});
