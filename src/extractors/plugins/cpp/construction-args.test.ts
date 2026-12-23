/**
 * Constructions the overload pass reads by their arguments: a direct initialization states what its declarator passes
 * (`RgbKit kit(colour);` hands a `const HslKit&`: the constructor of that type, never another one-argument one), and a construction through a
 * namespace that passes nothing (`league::Clock()`) of a class whose read constructors all take arguments reaches the
 * class: its default constructor is `= default`, which the reading states no body for. A construction whose one
 * constructor of the count read beside the class cannot take its argument (`RgbKit(uint8_t)` for an `HslKit`) reaches the
 * class: the constructor it means is declared there and defined in another file. So does one through a namespace whose
 * arguments the reading could not count, of a class with several constructors.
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

  it("a construction whose one constructor of the count misfits its argument stays on the class", () => {
    // A second `RgbKit` elsewhere in the project: the construction links the class, whose header defines only the
    // brightness constructor of one argument; the colour ones are declared there and defined in the source file.
    const header = `struct HslKit { float H; };
struct RgbKit {
  RgbKit(uint8_t r, uint8_t g, uint8_t b) : R(r), G(g), B(b) {}
  RgbKit(uint8_t brightness) : R(brightness), G(brightness), B(brightness) {}
  RgbKit(const HslKit& colour);
  RgbKit() : R(0), G(0), B(0) {}
  uint8_t R, G, B;
};
`;
    const source = `#include "kit.h"
RgbKit::RgbKit(const HslKit& colour) {
  R = 1;
}
`;
    const lights = `struct RgbKit {
  RgbKit(uint8_t r, uint8_t g, uint8_t b) : R(r), G(g), B(b) {}
  RgbKit(uint8_t brightness) : R(brightness), G(brightness), B(brightness) {}
  uint8_t R, G, B;
};
`;
    const shirt = `#include "kit.h"
struct ShirtKit {
  ShirtKit(const HslKit& colour);
};
ShirtKit::ShirtKit(const HslKit& colour) {
  RgbKit kit(colour);
}
`;
    const links = buildSymbolLinks([read(header, "neo/kit.h"), read(source, "neo/kit.cc"), read(lights, "lights/kit.h"), read(shirt, "neo/shirt.cc")])
      .filter((l) => l.sourceFile === "neo/shirt.cc" && l.callName === "RgbKit")
      .map((l) => `${l.sourceLine} -> ${l.targetFile}:${l.targetLine} ${l.targetSymbol}`);
    expect(links).toEqual(["6 -> neo/kit.h:2 RgbKit"]);
  });

  it.each([
    ["counted reaches the constructor of the count", "", "whistle_base.whistle_base:7"],
    ["could not count reaches the class of several constructors", "blows...", "whistle_base:4"],
  ])("a construction through a namespace the regex fallback %s", (_, passed, target) => {
    const whistle = `namespace league {
namespace detail {

class whistle_base
{
public:
  whistle_base() noexcept
    : blown_(0)
  {
  }

  whistle_base(whistle_base&& other) noexcept
    : blown_(other.blown_)
  {
  }

private:
  int blown_;
};

} // namespace detail

class whistle : public detail::whistle_base
{
public:
  whistle() noexcept
    : detail::whistle_base(${passed})
  {
  }
};

} // namespace league
`;
    const regexOnly: FileAnalysis = { ...extractWithRegex(whistle, "whistle.hpp", "cpp"), projectId: "root" };
    const links = buildSymbolLinks([regexOnly])
      .filter((l) => l.callName.endsWith("whistle_base") && l.sourceLine === 27)
      .map((l) => `${l.targetSymbol}:${l.targetLine}`);
    expect(links).toEqual([target]);
  });

  it("a construction through a namespace passing nothing reaches the class", () => {
    const links = buildSymbolLinks([read(kit, "kit.h"), read(clockTest, "clock_test.cc")])
      .filter((l) => l.sourceFile === "clock_test.cc" && l.sourceLine === 8)
      .map((l) => `${l.callName} -> ${l.targetSymbol}:${l.targetLine}`)
      .sort();
    expect(links).toContain("league.Clock -> Clock:18");
  });
});
