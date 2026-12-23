/**
 * A local initialized from an overloaded free function has the type the overload the call reaches returns: overloads that
 * return different types are told apart by the count the call passes, and one count they share leaves the local untyped.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanFiles } from "../../../core/scan-testkit.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readCpp } from "./antlr.js";

const KITS = `#pragma once
struct Club { void play() {} void coach() {} };
struct Garage { void play() {} void coach() {} };
template <class T> Club pick(T a) { return Club(); }
template <class T> static inline Garage pick(T a, int b) { return Garage(); }
Club tie(int a);
Garage tie(const char* a);
`;

const LEAGUE = (type: string, params: string) => `#pragma once
#include "kits.h"
namespace league {
template <class T>
${type} draw(${params}) { return ${type}(); }
}
`;

const CUP = `#pragma once
#include "kits.h"
namespace cup {
template <class T> Club seed(T a) { return Club(); }
template <class T> Garage seed(T a, int b) { return Garage(); }
}
`;

const USE = `#include "kits.h"
#include "cup.h"
#include "one.h"
#include "two.h"
Club own(int a) { return Club(); }
Garage own(int a, int b) { return Garage(); }
Club same(int a) { return Club(); }
Garage same(const char* a) { return Garage(); }
void templated() {
  auto r = pick<int>(1);
  r.play();
}
void deduced() {
  auto r = pick(1, 2);
  r.play();
}
void both() {
  auto r = pick<int>(1);
  r.play();
  auto s = pick("a, b", 2);
  s.coach();
}
void sameFile() {
  auto r = own(1);
  r.play();
  auto s = own(1, 2);
  s.coach();
}
void qualified() {
  auto r = league::draw<int>(1);
  r.play();
  auto s = league::draw<int>(1, 2);
  s.coach();
}
void oneFile() {
  auto r = cup::seed<int>(1);
  r.play();
  auto s = cup::seed<int>(1, 2);
  s.coach();
}
void tied() {
  auto r = same(1);
  r.play();
}
`;

describe("a local of an overloaded function's result (C++)", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles({
      "CMakeLists.txt": "project(league)\n",
      "kits.h": KITS,
      "cup.h": CUP,
      "one.h": LEAGUE("Club", "T a"),
      "two.h": LEAGUE("Garage", "T a, int b"),
      "use.cpp": USE,
    });
  });
  afterAll(() => scan.done());

  const members = (caller: string) =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller && /\.(play|coach)$/.test(l.targetSymbol)).map((l) => l.targetSymbol).sort();

  it("reads the overload of the count the call passes", () => {
    expect(members("templated")).toEqual(["Club.play"]);
    expect(members("deduced")).toEqual(["Garage.play"]);
    expect(members("sameFile")).toEqual(["Club.play", "Garage.coach"]);
  });

  it("tells two calls of one caller apart by the text each writes", () => {
    expect(members("both")).toEqual(["Club.play", "Garage.coach"]);
  });

  it("reads the one definition of a namespace's function that takes the count, of several files'", () => {
    expect(members("qualified")).toEqual(["Club.play", "Garage.coach"]);
  });

  it("reads the overload of a namespace's function one file defines", () => {
    expect(members("oneFile")).toEqual(["Club.play", "Garage.coach"]);
  });

  it("leaves a local untyped where overloads of one count return different types", () => {
    expect(members("tied")).toEqual([]);
  });
});

const readers = [
  (src: string) => extractWithRegex(src, "garage.cpp", "cpp", undefined, readCpp(src)),
  (src: string) => extractWithRegex(src, "garage.cpp", "cpp"),
];

describe("a C++ function's return type", () => {
  beforeAll(() => ensureLanguagesLoaded(["cpp"]));

  it.each([
    ["template <class T> Garage park(T car) { return Garage(); }", "Garage"],
    ["template <class T> template <class U> Garage park(T car, U bay) { return Garage(); }", "Garage"],
    ["static inline Garage* park(int car) { return nullptr; }", "Garage"],
    ["template <class T> void park(T car) { }", null],
  ])("is read behind a template head and modifiers: %s", (line, type) => {
    for (const read of readers) expect(read(`${line}\n`).functions.map((f) => [f.name, f.returnType])).toEqual([["park", type]]);
  });

  it("is read behind a head whose parentheses hold a comparison", () => {
    const src = "template <class T, class = std::enable_if_t<(sizeof(T) > 4)>> Garage park(T car) { return Garage(); }\n";
    expect(readers[0]!(src).functions.map((f) => [f.name, f.returnType])).toEqual([["park", "Garage"]]);
  });
});
