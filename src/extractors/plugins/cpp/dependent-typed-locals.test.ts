/**
 * E-583: a local whose declared type is a library alias template over a template parameter (`range_value_t<T>`,
 * `std::decay_t<T>`) is unknown to the overload pick: the call is a tie between the overloads no argument misfits,
 * never a concrete pick. A local of a type the project declares (`Car`, a class template of the file) still picks.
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

const source = `#include <string>
void paint(const std::string& colour) {}
void paint(int code) {}
void paint(const Car& car) {}
void paint(const whistle_t<int>& whistle) {}
struct Car { int wheels; };
template <class T> struct Garage { T slot; };
template <class T>
void aliasLocal(T& cars) {
  using value_type = range_value_t<T>;
  value_type first;
  paint(first);
}
template <class T>
void qualifiedLocal(T& cars) {
  std::decay_t<T> second;
  paint(second);
}
template <class T>
void ownClassLocal(T& cars) {
  Garage<T> third;
  paint(third);
}
template <class T>
void projectAlias(T& cars) {
  whistle_t<T> fifth;
  paint(fifth);
}
template <class T>
void plainLocal(T& cars) {
  Car fourth;
  paint(fourth);
}
`;

const whistleHeader = "template <class Referee> struct whistle_t { Referee who; };\n";

const read = (s: string): FileAnalysis => {
  const parsed = readCpp(s);
  expect(parsed.syntaxErrors).toBe(0);
  return { ...extractWithRegex(s, "league/garage.cpp", "cpp", undefined, parsed), projectId: "root" };
};

describe("C++ dependent-typed local argument (E-583)", () => {
  it("picks no overload for a library alias template over a parameter", () => {
    const whistle = { ...extractWithRegex(whistleHeader, "league/whistle.h", "cpp"), projectId: "root" };
    const links = buildSymbolLinks([read(source), whistle]).filter((l) => l.callName === "paint");
    const by = Object.fromEntries(links.map((l) => [l.sourceSymbol, l]));
    for (const caller of ["aliasLocal", "qualifiedLocal"]) {
      expect(by[caller]?.confidence, caller).not.toBe("EXTRACTED");
      expect(by[caller]?.overloadsFit, caller).toBeGreaterThan(1);
    }
    // A class of the project spelled with `_t` is no library alias: it still picks.
    expect(source.split("\n")[by.projectAlias!.targetLine - 1]).toContain("whistle_t<int>");
    expect(source.split("\n")[by.plainLocal!.targetLine - 1]).toContain("paint(const Car& car)");
  });
});
