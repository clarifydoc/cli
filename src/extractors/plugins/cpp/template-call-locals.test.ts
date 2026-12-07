/**
 * A local initialized by a template-id call (`auto r = read<Opts>(buf)`) is a construction only where the name is a class;
 * where it is a function template the local holds what the function returns. And a call whose arguments the reading
 * cannot count (a pack expansion, the arguments of a macro) may mean any overload of the name: its link is a tie.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readCpp } from "./antlr.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { extractCFamilyLocalTypes } from "../shared/c-family-locals.js";
import type { FileAnalysis } from "../../../types/analysis.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (path: string, source: string): FileAnalysis => {
  const parsed = readCpp(source);
  expect(parsed.syntaxErrors).toBe(0);
  return { ...extractWithRegex(source, path, "cpp", undefined, parsed), projectId: "root" };
};

const RESULT = `#pragma once
namespace league {
struct Outcome {
  bool failed() const { return false; }
};
struct Opts {};
template <class O, class T>
Outcome read_match(T& value, const char* text) { return Outcome{}; }
template <class T>
class Ledger {
 public:
  explicit Ledger(int size) {}
  bool failed() const { return true; }
};
}
`;

// A namesake member of another class: a guess by name alone must not reach it.
const GAUGE = `#pragma once
namespace garage {
struct Gauge {
  bool failed() const { return true; }
  void drain() {}
};
}
`;

const LOAD = `#include "result.h"
namespace league {
int load_fixture(int& score, const char* text) {
  auto ec = read_match<Opts>(score, text);
  if (ec.failed()) return 1;
  return 0;
}
int load_qualified(int& score, const char* text) {
  auto ec = league::read_match<Opts>(score, text);
  if (ec.failed()) return 1;
  return 0;
}
int load_ledger() {
  auto book = Ledger<Opts>(3);
  if (book.failed()) return 1;
  return 0;
}
void judge(const Outcome& outcome) {}
void judge(long minute) {}
void referee(int& score, const char* text) {
  auto ec = league::read_match<Opts>(score, text);
  judge(ec);
}
int load_library() {
  auto pool = Pool<int>(3);
  pool.drain();
  return 0;
}
}
`;

describe("C++ template-call locals", () => {
  it("reads `Name<args>(…)` as a construction that may be a call", () => {
    const locals = extractCFamilyLocalTypes([
      "  auto r = codec::read<Opts>(buf, 3);",
      "  auto b = Box<int>{};",
      "  auto s = std::get<0>(pair);",
      "  auto p = make_unique<Club>(3);",
      "  auto c = static_cast<Club*>(raw);",
    ], []);
    expect(locals).toEqual([
      { name: "r", type: "read<Opts>", calledAs: "codec::read(buf, 3)" },
      { name: "b", type: "Box<int>" },
      { name: "s", type: "get<0>" },
      { name: "p", type: "Club" },
      { name: "c", type: "Club" },
    ]);
  });

  it("types the local by the function template's result, never by a class of the function's name", () => {
    const links = buildSymbolLinks([read("result.h", RESULT), read("gauge.h", GAUGE), read("load.cpp", LOAD)])
      .filter((l) => /\.(?:failed|drain)$/.test(l.callName))
      .map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`);
    expect(links).toContain("load_fixture -> Outcome.failed");
    expect(links).toContain("load_qualified -> Outcome.failed");
    // A class template of the project is still constructed.
    expect(links).toContain("load_ledger -> Ledger.failed");
    // An argument naming the local is the function's result, never a class named like the function.
    const judged = buildSymbolLinks([read("result.h", RESULT), read("gauge.h", GAUGE), read("load.cpp", LOAD)]).find((l) => l.sourceSymbol === "referee" && l.callName === "judge")!;
    expect(LOAD.split(/\r?\n/)[judged.targetLine - 1]).toContain("const Outcome& outcome");
    expect(judged.overloadsFit).toBeUndefined();
    // A class template of no project file stays a type of its own: no namesake member is guessed.
    expect(links.filter((l) => l.startsWith("load_library"))).toEqual([]);
  });
});

const COMMENTARY = `#include <string_view>
namespace league {
class Commentary {
 public:
  void Append(std::string_view text) {}
  void Append(const Commentary& other) {}
  void Append(int minute, std::string_view text) {}
};
template <class... Parts>
void narrate(Commentary* feed, Parts&&... parts) {
  feed->Append(parts...);
}
void recap(Commentary* feed, int minute) {
  feed->Append(minute, "full time");
}
}
`;

describe("C++ uncounted calls on an overloaded name", () => {
  it("ties a call whose arguments the reading cannot count, and keeps the choice of a counted one", () => {
    const a = read("commentary.cpp", COMMENTARY);
    const counts = a.functions.flatMap((f) => f.calls.filter((c) => c.name === "feed.Append").map((c) => [f.name, c.argCount]));
    expect(counts).toEqual([["narrate", undefined], ["recap", 2]]);
    const links = buildSymbolLinks([a]).filter((l) => l.callName === "feed.Append");
    const from = (caller: string) => links.find((l) => l.sourceSymbol === caller)!;
    expect(from("narrate")).toMatchObject({ overloadsFit: 3, confidence: "AMBIGUOUS" });
    expect(from("recap").overloadsFit).toBeUndefined();
    expect(from("recap").confidence).not.toBe("AMBIGUOUS");
    expect(from("recap").targetLine).toBe(7);
  });
});
