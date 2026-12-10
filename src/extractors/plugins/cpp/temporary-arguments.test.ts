/**
 * A class that builds itself from a string by a converting constructor but deletes the one taking a temporary string
 * (`Tolerant(std::string&& s) = delete;`) leaves a temporary string to the constrained template beside it: `Split(std::string(x), ',')`
 * reaches `Split(StringType&&, Delimiter)`, while a named string, a literal or a view still ties the two overloads, which
 * the arguments cannot tell apart (the constraint is what decides, and nothing evaluates it). (real-repo FP)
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

const view = `#pragma once
#include <string_view>

namespace league {
using std::string_view;
}  // namespace league
`;

const split = (deleted: boolean): string => `#pragma once
#include <string>
#include <type_traits>
#include "league/view.h"

namespace league {
namespace detail {

class Tolerant {
 public:
  Tolerant(const char* s) : v_(s) {}
  Tolerant(league::string_view s) : v_(s) {}
  Tolerant(const std::string& s) : v_(s) {}
${deleted ? "  Tolerant(std::string&& s) = delete;  // a temporary goes to the template\n  Tolerant(const std::string&& s) = delete;" : "\n"}

 private:
  league::string_view v_;
};

template <typename S>
using EnableIfString = typename std::enable_if<std::is_same<S, std::string>::value, int>::type;

}  // namespace detail

template <typename Delimiter>
int Split(detail::Tolerant text, Delimiter d) {
  return 1;
}

template <typename Delimiter, typename StringType, detail::EnableIfString<StringType> = 0>
int Split(StringType&& text, Delimiter d) {
  return 2;
}

}  // namespace league
`;

const run = `#include "league/split.h"

namespace {

void Built(const char* input) {
  league::Split(std::string(input), ',');
}

void Literal() {
  league::Split(std::string("a,b"), ',');
}

void Named() {
  std::string kept = "a,b";
  league::Split(kept, ',');
}

void Bare() {
  league::Split("a,b", ',');
}

void Viewed() {
  league::Split(league::string_view(""), '-');
}

}  // namespace
`;

describe("C++ temporaries beside a class deleting its constructor from a temporary", () => {
  const linkAt = (line: number, deleted = true): Array<[number, string | undefined, number | undefined]> =>
    buildSymbolLinks([read(view, "league/view.h"), read(split(deleted), "league/split.h"), read(run, "league/split_test.cc")])
      .filter((l) => l.sourceFile === "league/split_test.cc" && l.sourceLine === line && l.callName.endsWith("Split"))
      .map((l) => [l.targetLine, l.confidence, l.overloadsFit]);

  it("the plugin states the types a deleted constructor takes by rvalue reference", () => {
    const fa = read(split(true), "league/split.h");
    expect(fa.classes.find((c) => c.name.endsWith("Tolerant"))?.refusesTemporaryOf).toEqual(["std::string", "const std::string"]);
    expect(read(split(false), "league/split.h").classes.find((c) => c.name.endsWith("Tolerant"))?.refusesTemporaryOf).toBeUndefined();
  });

  it("a temporary string reaches the constrained template", () => {
    expect(linkAt(6)).toEqual([[32, "INFERRED", undefined]]);
    expect(linkAt(10)).toEqual([[32, "INFERRED", undefined]]);
  });

  it("a named string, a literal and a view still tie the class overload and the template", () => {
    for (const line of [15, 19, 23]) expect(linkAt(line).map(([, confidence, fit]) => [confidence, fit])).toEqual([["AMBIGUOUS", 2]]);
  });

  it("without the deleted constructor a temporary string ties them too", () => {
    expect(linkAt(6, false).map(([, confidence, fit]) => [confidence, fit])).toEqual([["AMBIGUOUS", 2]]);
  });
});
