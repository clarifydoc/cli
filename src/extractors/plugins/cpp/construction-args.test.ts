/**
 * Constructions the overload pass reads by their arguments: a direct initialization states what its declarator passes
 * (`RgbKit kit(colour);` hands a `const HslKit&`: the constructor of that type, never another one-argument one), and a construction through a
 * namespace that passes nothing (`league::Clock()`) of a class whose read constructors all take arguments reaches the
 * class: its default constructor is `= default`, which the reading states no body for.
 */
import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" });

const kit = `namespace league {
struct HslKit;
struct HsbKit;
struct RgbKit {
  RgbKit(uint8_t r, uint8_t g, uint8_t b) : R(r), G(g), B(b) {}
  explicit RgbKit(uint8_t brightness) : R(brightness), G(brightness), B(brightness) {}
  RgbKit(const HslKit& colour);
  RgbKit(const HsbKit& colour);
  RgbKit() : R(0), G(0), B(0) {}
  uint8_t R, G, B;
};
struct HslKit {
  float H;
};
struct HsbKit {
  float B;
};
class Clock {
 public:
  explicit Clock(int zone) : zone_(zone) {}
  Clock() = default;
  const char* name() const { return "utc"; }
 private:
  int zone_ = 0;
};
}  // namespace league
`;

const kitSource = `#include "kit.h"
namespace league {
RgbKit::RgbKit(const HsbKit& colour) {
  R = 2;
}

RgbKit::RgbKit(const HslKit& colour) {
  R = 1;
}
}  // namespace league
`;

const caller = `#include "kit.h"
namespace league {
void Paint(const HslKit& colour) {
  RgbKit kit(colour);
}
void Shade(const HsbKit& colour) {
  RgbKit kit(colour);
}
}  // namespace league
`;

const clockTest = `#include "gtest/gtest.h"
#include "kit.h"

namespace {

TEST(Clock, Kickoff) {
  league::Clock clock;
  EXPECT_EQ("UTC", league::Clock().name());
}

}  // namespace
`;

describe("C++ construction arguments", () => {
  it("a direct initialization passing a variable reaches the constructor of its type", () => {
    const links = buildSymbolLinks([read(kit, "kit.h"), read(kitSource, "kit.cc"), read(caller, "paint.cc")])
      .filter((l) => l.sourceFile === "paint.cc" && l.callName === "RgbKit")
      .map((l) => `${l.sourceLine} -> ${l.targetFile}:${l.targetLine}`)
      .sort();
    expect(links).toEqual(["4 -> kit.cc:7", "7 -> kit.cc:3"]);
  });

  it("a construction through a namespace passing nothing reaches the class", () => {
    const links = buildSymbolLinks([read(kit, "kit.h"), read(clockTest, "clock_test.cc")])
      .filter((l) => l.sourceFile === "clock_test.cc" && l.sourceLine === 8)
      .map((l) => `${l.callName} -> ${l.targetSymbol}:${l.targetLine}`)
      .sort();
    expect(links).toContain("league.Clock -> Clock:18");
  });
});
