/**
 * A class whose base is written as a type no class stands for — a template alias the header declares (`using LapType =
 * LapImpl<…>`) or a member type of a template instantiation (`Pick<T>::type`) — may hold members no base the linker
 * reads declares: a call on a local declared with it keeps the project's unique method of the name, never refused by
 * the local's declared type. A class whose bases are all read still refuses another class's namesake.
 */
import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";
import { cppBases } from "./classes.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" });

const header = `namespace league {
namespace detail {

template <class Elements, class Seq>
class LapImpl;

template <class... Elements, class Seq>
class LapImpl<std::tuple<Elements...>, Seq> {
 public:
  template <class Char>
  auto Splits(Char* p) const { return p; }
};

template <class Seq, class... Ts>
using LapType = LapImpl<std::tuple<Ts...>, Seq>;

template <class Seq, class... Ts>
class LapWithSizes
    : public LapType<Seq, Ts...> {
 public:
  constexpr explicit LapWithSizes(int a) {}
};

}  // namespace detail

template <class... Ts>
class Lap : public detail::LapWithSizes<std::make_index_sequence<0>, Ts...> {
 public:
  constexpr explicit Lap(int a, int b) {}
};

template <class Policy>
class Garage {
 public:
  void prefetch(const int& key) const {}
};

template <class P>
struct Pick {
  using type = Garage<P>;
};

template <class T>
struct CarTable : Pick<T>::type {
  using Base = typename CarTable::Garage;
  using Base::Base;
};

using IntTable = CarTable<int>;

class Pitch {
 public:
  void mow() {}
};

class Stand {
 public:
  void sweep() {}
};

}  // namespace league
`;

const caller = `#include "lap.h"

namespace league {
namespace {

void Check() {
  constexpr Lap<unsigned char, unsigned char> x(1, 2);
  unsigned char p[10];
  x.Splits(p + 1);
  IntTable t;
  t.prefetch(1);
  Pitch pitch;
  pitch.sweep();
}

}  // namespace
}  // namespace league
`;

describe("C++ bases no class stands for", () => {
  it("states a template alias or a member type base as opaque", () => {
    const a = read(header, "lap.h");
    const opaque = a.classes.filter((c) => c.opaqueBase).map((c) => c.name).sort();
    expect(opaque).toEqual(["CarTable", "LapWithSizes"]);
    expect(cppBases(["struct CarTable : Pick<T>::type {"], 0).memberType).toBe(true);
    expect(cppBases(["class Lap : public detail::LapWithSizes<int> {"], 0).memberType).toBeUndefined();
  });

  it("a local declared with such a class keeps the unique method; a fully read class still refuses a namesake", () => {
    const links = buildSymbolLinks([read(header, "lap.h"), read(caller, "lap_test.cc")])
      .filter((l) => l.sourceSymbol === "Check")
      .map((l) => `${l.callName} -> ${l.targetSymbol}`);
    expect(links).toContain("x.Splits -> LapImpl.Splits");
    expect(links).toContain("t.prefetch -> Garage.prefetch");
    expect(links.filter((l) => l.startsWith("pitch.sweep"))).toEqual([]);
  });
});

describe("the path a C++ base is written through", () => {
  it("is stated by the base's name; a bare base and one name of two paths state none", () => {
    const paths = (head: string) => cppBases([`${head} {`], 0).paths;
    expect(paths("struct Lorry : public vendor::Rig, Crane, yard::Shed<vendor::Bay>")).toEqual({ Rig: "vendor::Rig", Shed: "yard::Shed" });
    expect(paths("struct Lorry : home::Rig, away::Rig")).toBeUndefined();
    expect(paths("struct Lorry : Rig, away::Rig")).toBeUndefined();
    expect(paths("struct Lorry : Rig")).toBeUndefined();
    expect(read("struct Lorry : ::vendor::Rig { };\n", "lorry.h").classes[0]!.basePaths).toEqual({ Rig: "vendor::Rig" });
  });
});
