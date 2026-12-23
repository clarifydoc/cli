/**
 * `std::move(name)` states the kind of the variable it moves, so an overload set is told apart by it.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const source = `#include <utility>
struct Club { int id; };
struct Player { int shirt; };
int sign(const Club& club) { return 1; }
int sign(const Player& player) { return 2; }
int hire() { Player player; return sign(std::move(player)); }
int found() { Club club; return sign(std::move(club)); }
int both() { Club club; Player player; return sign(std::move(club), 1); }
`;

describe("C++ std::move(name) as an overload argument", () => {
  it("picks the overload of the moved variable's type", async () => {
    const scan = await scanFiles({ "league.cc": source });
    try {
      const links = scan.summary.symbolLinks ?? [];
      const picked = (from: string): string[] => links.filter((l) => l.sourceSymbol === from && l.callName === "sign").map((l) => `${l.targetSymbol}:${l.confidence}`);
      expect(picked("hire")).toEqual(["sign(const Player&):EXTRACTED"]);
      expect(picked("found")).toEqual(["sign(const Club&):EXTRACTED"]);
    } finally { await scan.done(); }
  });
});

/** A named value given away binds as a temporary does: no class whose constructor taking one is deleted, and `T&&` takes it as it is. */
describe("C++ std::move(name) as a temporary", () => {
  const split = `#pragma once
#include <string>
#include <string_view>
#include <type_traits>
namespace league {
class Tolerant {
 public:
  Tolerant(const char* s) : v_(s) {}
  Tolerant(std::string_view s) : v_(s) {}
  Tolerant(const std::string& s) : v_(s) {}
  Tolerant(std::string&& s) = delete;
  std::string_view v_;
};
template <typename S>
using EnableIfString = typename std::enable_if<std::is_same<S, std::string>::value, int>::type;
template <typename D>
int Split(Tolerant text, D d) { return 1; }
template <typename D, typename S, EnableIfString<S> = 0>
int Split(S&& text, D d) { return 2; }
inline int Hand(std::string_view text) { return 1; }
template <typename S>
int Hand(S&& text) { return 2; }
class Player { public: int shirt; };
class Striker : public Player { public: int goals; };
inline int Sign(const Player& p) { return 1; }
template <typename S>
int Sign(S&& p) { return 2; }
}
`;
  const run = `#include "split.h"
namespace league {
int moved(std::string s) { return Split(std::move(s), ','); }
int movedLocal() { std::string s = "a"; return Split(std::move(s), ','); }
int named(std::string s) { return Split(s, ','); }
int movedConst(const std::string s) { return Split(std::move(s), ','); }
int movedRead(const std::string& s) { return Split(std::move(s), ','); }
int movedView(std::string_view s) { return Split(std::move(s), ','); }
int handed(std::string s) { return Hand(std::move(s)); }
int handedConst(const std::string s) { return Hand(std::move(s)); }
int lentCopy(std::string s) { auto f = [s]() { return Split(std::move(s), ','); }; return f(); }
int lentAll(std::string s) { auto f = [=]() { return Split(std::move(s), ','); }; return f(); }
int lentRef(std::string s) { auto f = [&s]() { return Split(std::move(s), ','); }; return f(); }
int lentMutable(std::string s) { auto f = [s]() mutable { return Split(std::move(s), ','); }; return f(); }
int signedOn(Striker s) { return Sign(std::move(s)); }
class Sheet {
 public:
  int give() { return Split(std::move(open_), ','); }
  int keep() { return Split(std::move(kept_), ','); }
  std::string open_;
  const std::string kept_;
};
}
`;

  it("reaches the constrained template past the class refusing a temporary, and ties one taking it converted with one forwarding it", async () => {
    const scan = await scanFiles({ "split.h": split, "run.cc": run });
    try {
      const to = (from: string): string[] => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "run.cc" && l.sourceSymbol === from && l.targetFile === "split.h")
        .map((l) => `${l.targetSymbol} ${l.confidence} ${l.overloadsFit ?? 1}`);
      for (const from of ["moved", "movedLocal", "Sheet.give"]) expect(to(from), from).toEqual(["Split(S&&,D) INFERRED 1"]);
      // The copy a lambda holds is only read, unless the lambda is `mutable`.
      for (const from of ["lentRef", "lentMutable"]) expect(to(from)[0], from).toBe("Split(S&&,D) INFERRED 1");
      for (const from of ["lentCopy", "lentAll"]) expect(to(from)[0], from).toBe("Split(S&&,D) AMBIGUOUS 2");
      // A value only read, a named one and one of another type still build the class.
      for (const from of ["named", "movedConst", "movedRead", "movedView", "Sheet.keep"]) expect(to(from), from).toEqual(["Split(S&&,D) AMBIGUOUS 2"]);
      expect(to("handed")[0]).toMatch(/AMBIGUOUS 2$/);
      expect(to("signedOn")[0]).toMatch(/AMBIGUOUS 2$/);
      expect(to("handedConst")).toEqual(["Hand(std::string_view) INFERRED 1"]);
    } finally { await scan.done(); }
  });

  it("is refused by the class the parameter's namespace means, not by a namesake", async () => {
    const scan = await scanFiles({ "split.h": split, "run.cc": `#include "split.h"
namespace cup {
class Tolerant {
 public:
  Tolerant(const std::string& s) { keep(s); }
};
inline int Cut(Tolerant text) { return 1; }
inline int Cut(int count) { return 2; }
int cut(std::string s) { return Cut(std::move(s)); }
int cutNew() { return Cut(std::string("a")); }
template <typename S>
int Trim(S&& text) { return 1; }
inline int Trim(const league::Tolerant& text) { return 2; }
int trimmed(std::string s) { return Trim(std::move(s)); }
}
namespace league {
int split(std::string s) { return Split(std::move(s), ','); }
int splitNew() { return Split(std::string("a"), ','); }
}
` });
    try {
      const to = (from: string): string[] => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === from && /^(?:Cut|Split|Trim)$/.test(l.callName)).map((l) => l.targetSymbol);
      expect(to("cut")).toEqual(["Cut(Tolerant)"]);
      expect(to("cutNew")).toEqual(["Cut(Tolerant)"]);
      for (const from of ["split", "splitNew"]) expect(to(from), from).toEqual(["Split(S&&,D)"]);
      expect(to("trimmed")).toEqual(["Trim(S&&)"]);
      expect((scan.summary.symbolLinks ?? []).filter((l) => /^(?:split|splitNew|trimmed)$/.test(l.sourceSymbol) && l.confidence === "AMBIGUOUS")).toEqual([]);
    } finally { await scan.done(); }
  });

  it("gives away no copy a lambda only reads", async () => {
    const scan = await scanFiles({ "kit.cc": `#include <utility>
class Kit {
 public:
  void put() const& { fold(); }
  void put() && { drop(); }
};
void add(const Kit& kit) { read(kit); }
void add(Kit&& kit) { take(kit); }
void byCopy(Kit kit) { auto f = [kit]() { add(std::move(kit)); }; }
void byInit(Kit old) { auto f = [kit = Kit(old)]() { add(std::move(kit)); }; }
void byReference(Kit kit) { auto f = [&kit]() { add(std::move(kit)); }; }
void byInitMutable(Kit old) { auto f = [kit = Kit(old)]() mutable { add(std::move(kit)); }; }
void byInitReference(Kit old) { auto f = [&kit = old]() { add(std::move(kit)); }; }
` });
    try {
      const to = (from: string): string[] => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === from && l.callName === "add").map((l) => `${l.targetSymbol} ${l.confidence}`);
      for (const from of ["byCopy", "byInit"]) expect(to(from)[0], from).toMatch(/AMBIGUOUS$/);
      for (const from of ["byReference", "byInitMutable", "byInitReference"]) expect(to(from), from).toEqual(["add(Kit&&) EXTRACTED"]);
    } finally { await scan.done(); }
  });
});
