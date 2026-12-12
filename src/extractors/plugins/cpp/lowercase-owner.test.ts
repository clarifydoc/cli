/**
 * A member defined out of line under a lowercase class name (`whistle whistle::blow(int) {`) is the class's member when
 * the file also defines a constructor or destructor of it (`whistle::whistle() {}`), never a free function of a
 * namespace `whistle`; without that sign in its file it stays the free function the linker pairs with the class.
 * (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
namespace league {
class whistle {
 public:
  whistle();
  whistle blow(int times);
  int query(int prop) const;
};
}  // namespace league
`;
const BODY = `#include "whistle.h"
namespace league {
whistle::whistle() {}
whistle whistle::blow(int times) { return *this; }
int whistle::query(int prop) const { return prop; }
}  // namespace league
`;
const CALLER = `#include "whistle.h"
namespace league {
int referee(whistle& w) {
  w.blow(2);
  return w.query(1);
}
}  // namespace league
`;
const TOOLS = `namespace garage {
int pump(int psi) { return psi; }
void tyre::inflate(int psi) { pump(psi); }
}
`;

describe("C++ out-of-line members of a lowercase class", () => {
  it("reads them as members when the file defines the class's constructor", async () => {
    const [body] = await analyzeEach({ "whistle.cpp": BODY }, { language: "cpp" });
    expect(body!.functions.map((f) => f.name)).toEqual([]);
    expect(body!.classes.map((c) => [c.name, c.methods.map((m) => m.name)])).toEqual([["whistle", ["whistle", "blow", "query"]]]);
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "whistle.h": HEADER, "whistle.cpp": BODY, "referee.cpp": CALLER });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "referee.cpp" && l.callName.startsWith("w."));
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort()).toEqual([
        "w.blow -> whistle.cpp:whistle.blow",
        "w.query -> whistle.cpp:whistle.query",
      ]);
    } finally {
      await scan.done();
    }
  });

  it("keeps a lowercase owner with no constructor in the file a namespace", async () => {
    const [tools] = await analyzeEach({ "tools.cpp": TOOLS }, { language: "cpp" });
    expect(tools!.functions.map((f) => [f.name, f.namespace])).toEqual([["pump", "garage"], ["inflate", "garage::tyre"]]);
    expect(tools!.classes).toEqual([]);
  });

  it("keeps a namespace whose function bears its name a namespace: that definition has a return type", async () => {
    const parse = `#include "tally.h"
int tally::tally(const char* s) { return 0; }
void tally::reset() {}
`;
    const [body] = await analyzeEach({ "tally.cpp": parse }, { language: "cpp" });
    expect(body!.functions.map((f) => [f.name, f.namespace])).toEqual([["reset", "tally"]]);
    expect(body!.classes.map((c) => [c.name, c.methods.map((m) => m.name)])).toEqual([["tally", ["tally"]]]);
  });
});

/**
 * A class head split across preprocessor lines (`class` / `#if …` / `alignas(16)` / `#endif` / `gearbox {`) is the
 * class's declaration: its out-of-line members join it, and a construction links the class there, never a stub placed
 * on the first member written below. (real-repo FP)
 */
describe("a class head split by preprocessor lines", () => {
  const GEARBOX = `namespace garage {
class
#if defined(FAST_GEARS)
    alignas(16)
#endif  // FAST_GEARS
        gearbox {
 public:
  gearbox() = default;
  constexpr gearbox(int v);
  constexpr gearbox(long high, long low);
  gearbox& operator=(int v);
 private:
  long lo_;
  long hi_;
};

constexpr gearbox MakeGearbox(long high, long low) {
  return gearbox((high), (low));
}

inline gearbox& gearbox::operator=(int v) { return *this = gearbox(v); }

constexpr gearbox::gearbox(long high, long low) : lo_{low}, hi_{high} {}

constexpr gearbox::gearbox(int v) : lo_{v}, hi_{0} {}
}  // namespace garage
`;
  it("reads the class at its `class` line", async () => {
    const [a] = await analyzeEach({ "gearbox.hpp": GEARBOX }, { language: "cpp" });
    expect(a!.classes.map((c) => [c.name, c.line, !!c.extension])).toEqual([["gearbox", 2, false]]);
  });
  it("links a construction to the class or a constructor, never the operator's line", async () => {
    const { summary, done } = await scanFiles({ "gearbox.hpp": GEARBOX });
    try {
      const at = summary.symbolLinks.filter((l) => l.callName === "gearbox").map((l) => `${l.sourceLine}->${l.targetLine}`);
      expect(at.length).toBe(2);
      expect(at.every((t) => !t.endsWith("->20"))).toBe(true);
    } finally {
      await done();
    }
  });
});

/**
 * A local or parameter named like a lowercase class but declared with another type (`gear_type gear;`,
 * `const basic_gear<P>& gear`, `const garage::bench::gear& gear` through a class's member type, a local
 * `typename Protocol::gear gear;` of a type that depends on a template parameter) is that value:
 * `gear.resize(n)` is no call of the class `gear`'s member. A local typed as the class itself, and a call written
 * through the class's path, still reach it. (real-repo FP)
 */
describe("a value named like a lowercase class", () => {
  it("links no member of the class through a local or parameter of another type", async () => {
    const { summary, done } = await scanFiles({
      "garage/gear.hpp": `namespace garage {
namespace detail {
class gear
{
public:
  gear();
  void resize(int teeth);
  static gear make();
};
} // namespace detail
} // namespace garage
`,
      "garage/impl/gear.ipp": `#include "garage/gear.hpp"
namespace garage {
namespace detail {
gear::gear()
{
}

void gear::resize(int teeth)
{
}

gear gear::make()
{
  return gear();
}
} // namespace detail
} // namespace garage
`,
      "garage/box_service.hpp": `#include "garage/gear.hpp"
namespace garage {
template <typename Protocol>
class box_service
{
public:
  typedef typename Protocol::gear gear_type;
  gear_type local_gear() const
  {
    gear_type gear;
    gear.resize(3);
    detail::gear::make();
    return gear;
  }
  void own_gear() const
  {
    detail::gear gear;
    gear.resize(2);
  }
  void spare_gear() const
  {
    typename Protocol::gear gear;
    gear.resize(5);
  }
};
template <typename Protocol>
int measure(const basic_gear<Protocol>& gear)
{
  gear.resize(1);
  return 0;
}
class bench
{
public:
  typedef basic_gear<bench> gear;
};
int fit(const garage::bench::gear& gear)
{
  gear.resize(4);
  return 0;
}
} // namespace garage
`,
    });
    try {
      const rows = summary.symbolLinks.filter((l) => l.sourceFile === "garage/box_service.hpp" && l.callName.startsWith("gear."))
        .map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetSymbol}`).sort();
      expect(rows).toEqual(["12 gear.make -> gear.make", "18 gear.resize -> gear.resize"]);
    } finally {
      await done();
    }
  });

  it("types no parameter written through a class's member type as a namesake class of another namespace", async () => {
    const { summary, done } = await scanFiles({
      "garage/gear.hpp": `namespace garage {
namespace detail {
class gear
{
public:
  int teeth() const { return 1; }
};
class rack
{
public:
  int teeth() const { return 2; }
};
} // namespace detail
} // namespace garage
`,
      "garage/bench.hpp": `#include "garage/gear.hpp"
namespace garage {
template <typename Owner>
class basic_gear
{
public:
  int teeth() const { return 0; }
};
class bench
{
public:
  typedef basic_gear<bench> gear;
};
} // namespace garage
`,
      "garage/fitter.hpp": `#include "garage/bench.hpp"
class fitter
{
public:
  fitter(const garage::bench::gear& gear)
  {
    count_ = gear.teeth();
  }
private:
  int count_;
};
`,
    });
    try {
      const rows = summary.symbolLinks.filter((l) => l.sourceFile === "garage/fitter.hpp" && l.callName === "gear.teeth")
        .map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`);
      expect(rows.filter((r) => r.includes("garage/gear.hpp"))).toEqual([]);
    } finally {
      await done();
    }
  });

  it("types a parameter written through the namespace of a class declared in two copies of the tree", async () => {
    const pit = `namespace garage {
class pit
{
public:
  int start() { return 1; }
};
} // namespace garage
`;
    const { summary, done } = await scanFiles({
      "include/garage/pit.hpp": pit,
      "mirror/include/garage/pit.hpp": pit,
      "examples/crew.cpp": `#include "garage/pit.hpp"
class crew
{
public:
  crew(garage::pit& pit)
    : laps_(pit.start())
  {
  }
private:
  int laps_;
};
`,
    });
    try {
      const rows = summary.symbolLinks.filter((l) => l.sourceFile === "examples/crew.cpp" && l.callName === "pit.start")
        .map((l) => `${l.callName} -> ${l.targetSymbol}`);
      expect(rows).toEqual(["pit.start -> pit.start"]);
    } finally {
      await done();
    }
  });
});
