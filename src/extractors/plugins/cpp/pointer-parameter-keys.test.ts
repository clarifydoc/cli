/**
 * E-619: a C++ pointer parameter is keyed as a pointer (`int*`), so a value never takes it, a pointer never takes the
 * value it points to, and an alias under a pointer folds as the alias alone does.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const SOURCE = `typedef char Byte;
typedef int Word;
struct Car { int id; };
struct SportsCar : Car { int boost; };
void honk(const Byte* s) {}
void honk(int n) {}
void blow(Word* w) {}
void blow(long n) {}
void park(Car* c) {}
void park(long n) {}
void steer(Car* c) {}
void steer(Word* w) {}
void fuel(int* tank) {}
void fuel(long litres) {}
void ring(const unsigned char* data) {}
void ring(int n) {}
struct Garage {
  Word* spot_;
  long size_;
  void useSpot() { blow(spot_); }
  void useSize() { blow(size_); }
};
void cString() { honk("abc"); }
void aliasLocal() { Word* wp = nullptr; blow(wp); }
void aliasParam(Word* q) { blow(q); }
void aliasValue() { Word w = 0; blow(w); }
void literal() { blow(5); }
void nullLiteral() { blow(nullptr); }
void intLocal() { int x = 0; fuel(x); }
void intPointerLocal() { int* tank = nullptr; fuel(tank); }
void intParamValue(int n) { fuel(n); }
void derived(SportsCar* sc) { park(sc); }
void classPointers(SportsCar* sc) { steer(sc); }
void textToBytes() { ring("abc"); }
`;

const picked = async () => {
  const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.cc": SOURCE });
  try {
    const lines = SOURCE.split("\n");
    return (scan.summary.symbolLinks ?? []).map((l) => ({ caller: l.sourceSymbol, target: lines[l.targetLine - 1]!.trim(), confidence: l.confidence }));
  } finally {
    await scan.done();
  }
};

describe("C++ pointer parameter keys (E-619)", () => {
  it("keeps a pointer to a char typedef a C string, and reads a pointer to another typedef as a pointer", async () => {
    const links = await picked();
    const by = (caller: string) => links.find((l) => l.caller === caller)!;
    expect(by("cString").target).toContain("honk(const Byte* s)");
    expect(by("aliasLocal").target).toContain("blow(Word* w)");
    expect(by("aliasParam").target).toContain("blow(Word* w)");
    expect(by("Garage.useSpot").target).toContain("blow(Word* w)");
    expect(by("nullLiteral").target).toContain("blow(Word* w)");
  });

  it("never gives a pointer parameter a value, nor a value parameter a pointer", async () => {
    const links = await picked();
    const by = (caller: string) => links.find((l) => l.caller === caller)!;
    expect(by("aliasValue").target).toContain("blow(long n)");
    expect(by("Garage.useSize").target).toContain("blow(long n)");
    expect(by("literal").target).toContain("blow(long n)");
    expect(by("intLocal").target).toContain("fuel(long litres)");
    expect(by("intParamValue").target).toContain("fuel(long litres)");
    expect(by("intPointerLocal").target).toContain("fuel(int* tank)");
    // A string literal reaches no pointer to unsigned characters.
    expect(by("textToBytes").target).toContain("ring(int n)");
  });

  it("still ranks a pointer to a project class by its hierarchy", async () => {
    const links = await picked();
    const by = (caller: string) => links.find((l) => l.caller === caller)!;
    expect(by("derived").target).toContain("park(Car* c)");
    expect(by("classPointers").target).toContain("steer(Car* c)");
  });
});

// (real-repo FP) a nullability annotation between the star and the name is no part of the parameter's type.
describe("C++ pointer parameter with a nullability annotation", () => {
  it("reads `char* annotated_nonnull buffer` as a pointer to char and picks by the integer argument", async () => {
    const definitions = `#include <cstdint>
char* annotated_nonnull emit(int32_t i, char* annotated_nonnull buffer) { return buffer; }
char* annotated_nonnull emit(uint32_t i, char* annotated_nonnull buffer) { return buffer; }
char* annotated_nonnull emit(int64_t i, char* annotated_nonnull buffer) { return buffer; }
`;
    const caller = `#include "emit.h"
char* format(int line, char* buffer) {
  char* p = buffer;
  p = emit(line, p);
  return p;
}
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "emit.cc": definitions, "emit.h": "char* emit(int32_t i, char* buffer);\n", "format.cc": caller });
    try {
      const lines = definitions.split("\n");
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "format" && l.targetFile === "emit.cc");
      expect(links).toHaveLength(1);
      expect(lines[links[0]!.targetLine - 1]).toContain("emit(int32_t i");
    } finally {
      await scan.done();
    }
  });
});

describe("C++ header pairs of a pointer overload beside a value overload", () => {
  it("pairs the definition of `Garage::park(char c)` with the header's value declaration, never the pointer one", async () => {
    const header = `class Garage {
 public:
  void park(wchar_t* annotated_nullable name);
  void park(wchar_t c);
};
`;
    const source = `#include "garage.h"
void Garage::park(wchar_t c) {}
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": header, "garage.cc": source });
    try {
      const pairs = (scan.summary.symbolLinks ?? []).filter((l) => l.callName === "declaration" || l.callName === "definition");
      expect(pairs.length).toBeGreaterThan(0);
      for (const l of pairs) expect([l.sourceFile === "garage.h" ? l.sourceLine : l.targetLine]).toEqual([4]);
    } finally {
      await scan.done();
    }
  });
});
