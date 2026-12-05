import { beforeAll, describe, expect, it } from "vitest";
import { readCpp } from "./antlr.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (source: string, file: string) => {
  const parsed = readCpp(source);
  expect(parsed.syntaxErrors).toBe(0);
  return extractWithRegex(source, file, "cpp", undefined, parsed);
};

// (real-repo FP) a wrapper template written twice: runtime callable first, non-type template argument second.
const HEADER = `#pragma once
namespace league {
struct Match { int goals; };
template <class F, class... Args>
constexpr auto kick(F&& func, Args&&... args) {
  return func;
}
template <auto Kickoff, class... Args>
constexpr auto kick(Args&&... args) {
  return Kickoff;
}
int score(int a, int b);
}
`;

const USER = `#include "kick.h"
void plain() {
  auto f = league::kick(league::score);
}
void withArgs() {
  auto f = league::kick(league::score, 3, 4);
}
void stated() {
  auto g = league::kick<&league::score>(3);
}
void statedNone() {
  auto g = league::kick<&league::score>();
}
`;

describe("C++ parameter packs and template overloads", () => {
  it("reads a parameter pack as a variadic parameter", () => {
    const kick = read(HEADER, "league/kick.h").functions.filter((f) => f.name === "kick");
    expect(kick.map((f) => f.params.map((p) => !!p.variadic))).toEqual([[false, true], [true]]);
  });

  it("links the family's tie, never one body as INFERRED, where the call does not tell the overloads apart", () => {
    const links = buildSymbolLinks([read(HEADER, "league/kick.h"), read(USER, "league/use.cc")]).filter((l) => l.sourceFile === "league/use.cc" && /kick/.test(l.callName));
    const at = (line: number) => links.filter((l) => l.sourceLine === line);
    // `kick(score)`, `kick(score, 3, 4)` and `kick<&score>(3)` fit both: the template head tells nothing the arguments state.
    for (const line of [3, 6, 9]) {
      expect(at(line).map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 2]]);
    }
    // `kick<&score>()` takes no function argument: only the pack overload accepts no argument.
    expect(at(12).map((l) => l.targetLine)).toEqual([9]);
  });
});

// (real-repo FP) `cast<T>(ptr)` beside the `unique_ptr` overloads: a raw pointer argument misfits those.
const CAST_HEADER = `#pragma once
#include <memory>
namespace league {
template <typename Derived, typename Base>
const Derived* cast(const Base* base) { return static_cast<const Derived*>(base); }
template <typename Derived, typename Base>
Derived* cast(Base* base) { return static_cast<Derived*>(base); }
template <typename Derived, typename Base>
std::unique_ptr<Derived> cast(std::unique_ptr<Base>&& base) { return nullptr; }
}
`;

const CAST_USER = `#include "cast.h"
namespace league {
struct Player {};
struct Striker : Player {};
struct Referee {};
void sign(Player* raw) {
  auto* s = cast<Striker>(raw);
}
void release(std::unique_ptr<Player> owned) {
  auto s = cast<Striker>(std::move(owned));
}
void unknownArg() {
  auto* s = cast<Striker>(find());
}
}
`;

describe("C++ overloads over a template-dependent smart pointer", () => {
  it("leaves out the overload whose parameter a raw pointer argument misfits", () => {
    const links = buildSymbolLinks([read(CAST_HEADER, "league/cast.h"), read(CAST_USER, "league/use.cc")]).filter((l) => l.sourceFile === "league/use.cc" && l.callName.endsWith("cast"));
    const at = (line: number) => links.filter((l) => l.sourceLine === line);
    // The two pointer overloads are the family; the `unique_ptr` one is never where the link rests.
    expect(at(7).map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 2]]);
    expect([5, 7]).toContain(at(7)[0]!.targetLine);
    // Nothing known of the argument: all three stay the family.
    expect(at(13).map((l) => l.overloadsFit)).toEqual([3]);
  });
});

// (real-repo FP) a plain overload beside the same name with a parameter pack: the call fits both.
const PACK_BESIDE_FIXED = `#pragma once
namespace league {
struct Whistle {};
void blow(Whistle w) {}
template <typename... Rest>
void blow(Whistle w, Rest... rest) {}
void match() {
  blow(Whistle());
  blow(Whistle(), 3, 4);
}
}
`;

describe("C++ fixed-arity overload beside a parameter pack", () => {
  it("takes the plain one where the call fits both, the pack one where only it accepts the call", () => {
    const links = buildSymbolLinks([read(PACK_BESIDE_FIXED, "league/blow.h")]).filter((l) => l.callName.endsWith("blow") && l.sourceSymbol === "match");
    expect(links.map((l) => [l.sourceLine, l.targetLine])).toEqual([[8, 4], [9, 6]]);
  });
});
