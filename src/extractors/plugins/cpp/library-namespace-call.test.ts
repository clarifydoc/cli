/**
 * E-591: a call written through a library namespace (`fmt::format`, `std::to_string`) links no project member by its
 * bare name, whether the project reopens that namespace for a specialization or only qualifies one with it. The
 * project's own namespace function (`league::format`) still links.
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

const read = (path: string, source: string): FileAnalysis => {
  const parsed = readCpp(source);
  expect(parsed.syntaxErrors).toBe(0);
  return { ...extractWithRegex(source, path, "cpp", undefined, parsed), projectId: "root" };
};

const header = `#pragma once
struct Club { int id; };
struct format_context {};
struct Match { int to_string(int shirt) const { return shirt; } };
namespace fmt {
template <> struct formatter<Club> {
  auto format(const Club& club, format_context& context) const { return club.id; }
};
}
template <> struct other::formatter<Club> {
  auto format(const Club& club, format_context& context) const { return club.id; }
};
namespace league { inline int format(int round) { return round; } }
`;

const caller = `#include "league/club.h"
struct Kickoff {
  int format(int round) { return round; }
  void run(const Club& club, format_context& context) {
    auto a = fmt::format("{}", club);
    auto b = fmt::format("{}", 1, context);
    auto c = other::format("{}", club);
    auto d = std::to_string(2);
    auto e = league::format(3);
  }
};
`;

describe("C++ library namespace call (E-591)", () => {
  it("links no member by the bare name of a library call, and keeps the project's namespace function", () => {
    const links = buildSymbolLinks([read("league/club.h", header), read("league/kickoff.cpp", caller)]).filter((l) => l.sourceSymbol === "Kickoff.run");
    expect(links.map((l) => l.callName).sort()).toEqual(["league.format"]);
  });
});
