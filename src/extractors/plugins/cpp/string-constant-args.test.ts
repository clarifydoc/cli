/**
 * A name the calling function does not declare that its file states as a string constant (`constexpr char kVerse[] =
 * "…";` at namespace scope, `FileAnalysis.stringConstants`) is a string argument, as its literal would be: a construction
 * passing it reaches the constructor taking a string view, never a tag-type constructor it cannot convert to.
 */
import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" });

const chant = `#include <string>

namespace league {
namespace chants_internal {
template <typename T>
struct StringConstant {
  static constexpr int size = 0;
};
}  // namespace chants_internal

class Chant {
 public:
  constexpr Chant() noexcept;
  Chant(const Chant&);
  explicit Chant(std::string_view src);
  template <typename T>
  constexpr Chant(chants_internal::StringConstant<T>);

 private:
  int size_;
};

constexpr Chant::Chant() noexcept : size_(0) {}

inline Chant::Chant(std::string_view src) : size_(1) {}

template <typename T>
constexpr Chant::Chant(chants_internal::StringConstant<T>)
    : size_(0) {}

}  // namespace league
`;

const test = `#include "league/chant.h"

namespace {

constexpr char kVerse[] = "aaaaa";

void SingVerse() {
  league::Chant one = league::Chant(kVerse);
}

}  // namespace
`;

describe("C++ string constants as arguments", () => {
  it("a file-level string constant passed to a construction reaches the string view constructor", () => {
    const links = buildSymbolLinks([read(chant, "league/chant.h"), read(test, "league/chant_test.cc")])
      .filter((l) => l.sourceFile === "league/chant_test.cc" && l.sourceLine === 8)
      .map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}`);
    expect(links).toEqual(["Chant.Chant:25 INFERRED"]);
  });
});
