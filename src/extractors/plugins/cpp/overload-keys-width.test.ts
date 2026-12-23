/**
 * E-593: C++ overload keys keep integer width and signedness: a literal's suffix, a local's declared type and a `size_t` pick
 * the overload of their own signedness, and an integer cast is known by its spelling (`~uint64_t`): the overload of that key
 * takes it exactly where it has a body, and the call links nothing where it is only declared (no other overload's body is its).
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const SOURCE = `#include <cstdint>
struct Car { int id; };
struct Writer {
  void put(int32_t v) {}
  void put(uint32_t v) {}
  void put(int64_t v) {}
  void put(uint64_t v) {}
  void put(const Car& car) {}
  void wrapUnsigned(int64_t v) { put(static_cast<uint64_t>(v)); }
  void wrapSigned(uint64_t v) { put(static_cast<int32_t>(v)); }
  void wrapCar(int v) { put(static_cast<Car>(v)); }
};
struct Declared {
  void put(int32_t v) {}
  void put(uint32_t v) {}
  void put(int64_t v);
  void wrapDeclared(uint64_t v) { put(static_cast<int64_t>(v)); }
};
void literals(Writer& w) { w.put(7); }
void suffixed(Writer& w) { w.put(7u); }
void longSuffix(Writer& w) { w.put(7UL); }
void signedLong(Writer& w) { w.put(7L); }
void sizeVar(Writer& w, size_t n) { w.put(n); }
void carArg(Writer& w, Car c) { w.put(c); }
void unsignedLocal(Writer& w) { unsigned int count = 3; w.put(count); }
`;

describe("C++ overload keys keep width and signedness (E-593)", () => {
  it("picks by the literal's suffix, the variable's declared signedness and a cast's spelling", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "writer.cc": SOURCE });
    try {
      const lines = SOURCE.split("\n");
      const by = (caller: string) => {
        const l = (scan.summary.symbolLinks ?? []).filter((x) => x.sourceSymbol === caller && x.callName.endsWith("put"));
        return l.map((x) => (x.confidence === "AMBIGUOUS" ? "ambiguous: " : "") + lines[x.targetLine - 1]!.trim());
      };
      // A cast is the exact overload of its spelling where that overload has a body.
      expect(by("Writer.wrapUnsigned")).toEqual(["void put(uint64_t v) {}"]);
      expect(by("Writer.wrapSigned")).toEqual(["void put(int32_t v) {}"]);
      // A cast to a class states nothing (the name may be a template parameter).
      expect(by("Writer.wrapCar")[0]).toMatch(/^ambiguous: /);
      // The overload the cast names is only declared: the call reaches no other's body.
      expect(by("Declared.wrapDeclared")).toEqual([]);
      expect(by("literals")).toEqual(["void put(int32_t v) {}"]);
      expect(by("suffixed")).toEqual(["void put(uint32_t v) {}"]);
      expect(by("longSuffix")).toEqual(["void put(uint64_t v) {}"]);
      expect(by("signedLong")).toEqual(["void put(int64_t v) {}"]);
      expect(by("sizeVar")).toEqual(["void put(uint64_t v) {}"]);
      expect(by("unsignedLocal")).toEqual(["void put(uint32_t v) {}"]);
      // Decoy: a `Car` argument never reaches an integer overload.
      expect(by("carArg")).toEqual(["void put(const Car& car) {}"]);
    } finally {
      await scan.done();
    }
  });
});
