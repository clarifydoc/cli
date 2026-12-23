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

// A free function and a method named like a library's class template, in namespaces the callers below never reach.
const NAMESAKES = `#pragma once
namespace league {
struct Club {
  int value() const { return 1; }
};
inline Club optional(int n) { return Club{}; }
}
namespace pitch {
class Form {
 public:
  Form& optional(int field) { return *this; }
};
}
`;

const GARAGE = `#include "namesakes.h"
using vendor::optional;
namespace garage {
void take(const vendor::optional<int>& o) {}
void take(const league::Club& c) {}
void fill_using() {
  auto o = optional<int>(3);
  take(o);
  o.value();
}
void fill_qualified() {
  auto q = vendor::optional<int>(4);
  take(q);
}
}
`;

describe("C++ template-call locals of a library class template", () => {
  it("keeps the written type where the call reaches no project function from the caller", () => {
    const links = buildSymbolLinks([read("namesakes.h", NAMESAKES), read("garage.cpp", GARAGE)]);
    const taken = (caller: string) => links.find((l) => l.sourceSymbol === caller && l.callName === "take")!;
    for (const caller of ["fill_using", "fill_qualified"]) {
      expect(GARAGE.split(/\r?\n/)[taken(caller).targetLine - 1], caller).toContain("vendor::optional<int>& o");
      expect(taken(caller).overloadsFit, caller).toBeUndefined();
    }
    // The namesake function's result is not what the local holds.
    expect(links.filter((l) => l.callName === "o.value")).toEqual([]);
  });
});

// A second overload of the function template in another header: the name is still a function the caller reaches.
const RESULT_TEXT = `#pragma once
#include "result.h"
namespace league {
template <class O>
Outcome read_match(const char* text) { return Outcome{}; }
}
`;

describe("C++ template-call locals of a function defined in several files", () => {
  it("still reads the local as the call", () => {
    const links = buildSymbolLinks([read("result.h", RESULT), read("result_text.h", RESULT_TEXT), read("load.cpp", LOAD)])
      .filter((l) => l.callName === "ec.failed")
      .map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`);
    expect(links).toContain("load_fixture -> Outcome.failed");
  });
});

describe("C++ locals of a template type with a value argument", () => {
  it("types a local whose template arguments end in a number (`Squad<Player, 2> v;`)", () => {
    expect(extractCFamilyLocalTypes(["  league::Squad<std::pair<std::string, int>, 2> v;", "  v.size();"], [])).toEqual([
      { name: "v", type: "league::Squad<pair<string,int>,2>" },
    ]);
    expect(extractCFamilyLocalTypes(["  Squad<1> v;"], [])).toEqual([{ name: "v", type: "Squad<1>" }]);
  });

  it("links each test body's call through its own local, not another body's of the same macro name (real-repo FP)", () => {
    const squad = `#pragma once
namespace league {
template <typename T, int N> class Squad {
 public:
  void add(T t) {}
  int size() const { return 0; }
};
using PlayerSquad = Squad<int, 8>;
}
`;
    const test = `#include "squad.h"
TEST(Squad, Named) {
  league::PlayerSquad v;
  v.add(1);
}
TEST(Squad, Sized) {
  league::Squad<int, 1> v;
  v.size();
}
`;
    const links = buildSymbolLinks([read("squad.h", squad), read("squad_test.cc", test)])
      .filter((l) => l.callName.startsWith("v."))
      .map((l) => `${l.sourceLine} -> ${l.targetSymbol}`)
      .sort();
    expect(links).toEqual(["4 -> Squad.add", "8 -> Squad.size"]);
  });
});

describe("C++ direct initialization", () => {
  it("passes its declarator's arguments, so the constructor taking them is chosen (real-repo FP)", () => {
    const lock = `#pragma once
namespace league {
enum Mode { HOME, AWAY };
class Turnstile {
 public:
  constexpr Turnstile() {}
  constexpr explicit Turnstile(Mode mode) {}
  Turnstile(Mode mode, int gates) {}
};
}
`;
    const gate = `#include "turnstile.h"
void open_gates() {
  league::Turnstile home(league::HOME);
  league::Turnstile away(league::AWAY, 4);
}
`;
    const links = buildSymbolLinks([read("turnstile.h", lock), read("gate.cc", gate)])
      .filter((l) => l.callName.endsWith("Turnstile"))
      .map((l) => `${l.sourceLine} -> ${l.targetLine}${l.confidence === "AMBIGUOUS" ? " ambiguous" : ""}`)
      .sort();
    expect(links).toEqual(["3 -> 7", "4 -> 8"]);
  });
});

describe("C++ calls of one name on one line that choose apart", () => {
  it("each reach the body they choose, never one neither fits (real-repo FP)", () => {
    const pack = `#pragma once
namespace league {
struct Kit {};
struct Bag {};
inline Bag pack(const Kit& k) { return Bag(); }
inline Bag pack(const Bag& b, int n) { return b; }
template <template <typename, int> class Box, typename T, int N>
inline Bag pack(
    const Box<const T, N>& box,
    int n
#if defined(LEAGUE_WIDE)
    , int wide
#endif
    ) { return Bag(); }
class Store {
 public:
  Bag prepare(int n) { return pack(pack(kit_) + size_, n); }
 private:
  Kit kit_;
  int size_;
};
}  // namespace league
`;
    const links = buildSymbolLinks([read("pack.h", pack)])
      .filter((l) => l.callName === "pack")
      .map((l) => `${l.sourceLine} -> ${l.targetLine} ${l.confidence}`);
    expect(links.sort()).toEqual(["17 -> 5 EXTRACTED", "17 -> 6 EXTRACTED"]);
  });
});

describe("C++ locals of one name in blocks apart", () => {
  const lines = [
    "  {",
    "    league::Roster<int> squad;",
    "    squad.rows();",
    "  }",
    "  {",
    "    league::Table<int, int> squad;",
    "    squad.size();",
    "  }",
  ];
  it("binds each block's declaration on the lines of its block", () => {
    expect(extractCFamilyLocalTypes(lines, [], undefined, undefined, 10)).toEqual([
      { name: "squad", type: "league::Roster<int>", line: 11, endLine: 13 },
      { name: "squad", type: "league::Table<int,int>", line: 15, endLine: 17 },
    ]);
  });

  it("stays untyped where one declaration stands in the body itself", () => {
    expect(extractCFamilyLocalTypes(["  league::Roster<int> squad;", ...lines.slice(4)], [], undefined, undefined, 10)).toEqual([{ name: "squad", type: "" }]);
  });

  it("links each block's calls through its own declaration (real-repo FP)", () => {
    const squad = `#pragma once
namespace league {
template <typename K, typename V> class Table {
 public:
  int rows() const { return 0; }
  int size() const { return 0; }
};
template <typename K> class Roster {
 public:
  int rows() const { return 0; }
  int size() const { return 0; }
};
}
`;
    const test = `#include "squad.h"
TEST(Squad, Blocks) {
${lines.join("\n")}
}
`;
    const links = buildSymbolLinks([read("squad.h", squad), read("squad_test.cc", test)])
      .filter((l) => l.callName.startsWith("squad."))
      .map((l) => `${l.sourceLine} -> ${l.targetSymbol}`)
      .sort();
    expect(links).toEqual(["5 -> Roster.rows", "9 -> Table.size"]);
  });
});
