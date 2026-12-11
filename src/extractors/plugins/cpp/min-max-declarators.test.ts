/**
 * `static constexpr garage::gearbox(max)() {`: a declarator name in parentheses, written so a `max` macro cannot
 * expand there. The grammar read it as a construction and refused the file, whose calls then lost their argument
 * counts, so a two-argument construction elsewhere in it linked the class instead of its constructor. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";
import { unwrapMinMaxNames } from "./antlr.js";

const GEARBOX = `#pragma once
#include <limits>
namespace garage {

class gearbox {
 public:
  constexpr gearbox(int v);
  friend constexpr gearbox GearboxMax();

 private:
  constexpr gearbox(unsigned long high, unsigned long low);
  unsigned long lo_;
  unsigned long hi_;
};

constexpr gearbox GearboxMax() {
  return gearbox((std::numeric_limits<unsigned long>::max)(),
                 (std::numeric_limits<unsigned long>::max)());
}

constexpr gearbox::gearbox(unsigned long high, unsigned long low) : lo_{low}, hi_{high} {}
constexpr gearbox::gearbox(int v) : lo_{static_cast<unsigned long>(v)}, hi_{0} {}

}  // namespace garage

namespace std {
template <>
class numeric_limits<garage::gearbox> {
 public:
  static constexpr garage::gearbox(min)() { return 0; }
  static constexpr garage::gearbox(max)() { return garage::GearboxMax(); }
};
}  // namespace std
`;

describe("C++ declarator names written as (min) and (max)", () => {
  it("unwraps only a parenthesized min or max after a name and before its parameters, keeping columns", () => {
    expect(unwrapMinMaxNames("  static gearbox(max)() {")).toBe("  static gearbox max () {");
    expect(unwrapMinMaxNames("  static limits<T>(min) (x);")).toBe("  static limits<T> min  (x);");
    expect(unwrapMinMaxNames("  return (std::numeric_limits<int>::max)();")).toBe("  return (std::numeric_limits<int>::max)();");
    expect(unwrapMinMaxNames("  int x = (max)(a, b);")).toBe("  int x = (max)(a, b);");
    expect(unwrapMinMaxNames("  static gearbox(lowest)() {")).toBe("  static gearbox(lowest)() {");
  });

  it("parses the file, so a construction elsewhere in it reaches the constructor its arguments fit", async () => {
    const [file] = await analyzeEach({ "gearbox.h": GEARBOX }, { language: "cpp" });
    expect(file!.frontEnd?.fallback).toBeUndefined();
    const scan = await scanFiles({ "CMakeLists.txt": "project(garage)\n", "gearbox.h": GEARBOX });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "GearboxMax" && l.callName === "gearbox");
      expect(links.map((l) => `${l.targetSymbol}:${l.targetLine}`)).toEqual(["gearbox.gearbox(unsigned long,unsigned long):21"]);
    } finally {
      await scan.done();
    }
  });
});
