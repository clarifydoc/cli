/**
 * An `explicit` constructor converts no argument to its class: `fit(3)` beside `fit(Tyre)` and `fit(Rim)` is the `Rim` one where only
 * `Rim(int)` is implicit. The definition in a source file never repeats `explicit`, so its declaration in the header says it.
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

/**
 * `call<Name>() { use<Name>(3); }` beside `use<Name>(<Name>)` and `use<Name>(Rim)`: which one each call links, by name. `other`:
 * a header of its own, so what the parse cannot read there leaves `header` alone.
 */
async function converted(header: string, source: string, names: readonly string[], other = ""): Promise<Record<string, string>> {
  const use = names.map((n) => `void use${n}(${n} v) { v.a(); }\nvoid use${n}(Rim v) { v.b(); }\nvoid call${n}() { use${n}(3); }\n`).join("");
  const include = `#include "kit.h"\n${other ? '#include "other.h"\n' : ""}`;
  const scan = await scanFiles({
    "kit.h": `#pragma once\nnamespace league {\nclass Rim {\n public:\n  Rim(int size) { size_ = size; }\n  int size_;\n};\n${header}}\n`,
    ...(other ? { "other.h": `#pragma once\nnamespace league {\n${other}}\n` } : {}),
    "kit.cc": `${include}namespace league {\n${source}}\n`,
    "run.cc": `${include}namespace league {\n${use}}\n`,
  });
  try {
    const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "run.cc");
    return Object.fromEntries(names.map((n) => [n, links.filter((l) => l.sourceSymbol === `call${n}`).map((l) => (l.confidence === "AMBIGUOUS" ? `tie ${l.overloadsFit}` : l.targetSymbol)).join(", ")]));
  } finally {
    await scan.done();
  }
}

describe("C++ explicit constructors", () => {
  it("convert no argument, written in the class, after it or in a source file", async () => {
    const header = `class Tyre {
 public:
  explicit Tyre(int size);
};
class Hub {
 public:
  explicit constexpr Hub(int size, int bolts = 5) noexcept : size_(size) {}
  int size_;
};
class Axle {
 public:
  inline explicit
  Axle(int size);
};
inline Axle::Axle(int size) { keep(size); }
class Bolt {
 public:
  template <typename U>
  explicit Bolt(U u) { keep(u); }
  explicit Bolt(int size) { keep(size); }
};
`;
    expect(await converted(header, "Tyre::Tyre(int size) { keep(size); }\n", ["Tyre", "Hub", "Axle", "Bolt"])).toEqual({
      Tyre: "useTyre(Rim)", Hub: "useHub(Rim)", Axle: "useAxle(Rim)", Bolt: "useBolt(Rim)",
    });
  });

  it("leave the tie where another constructor converts or the reading does not say", async () => {
    const header = `class Plain {
 public:
  Plain(int size);
};
class Wide {
 public:
  explicit Wide(int size) { keep(size); }
  Wide(double size) { keep(size); }
};
class Any {
 public:
  template <typename T>
  Any(T&& t) { keep(t); }
  explicit Any(int size);
};
class Half {
 public:
#if defined(LEAGUE_STRICT)
  explicit
#endif
  Half(int size) { keep(size); }
};
class HalfDeclared {
 public:
#if defined(LEAGUE_STRICT)
  explicit
#endif
  HalfDeclared(int size);
};
class Branch {
 public:
#if defined(LEAGUE_STRICT)
  explicit Branch(int size);
#else
  Branch(int size);
#endif
};
class Macro {
 public:
  LEAGUE_EXPLICIT Macro(int size) { keep(size); }
};
`;
    const source = ["Plain", "Any", "HalfDeclared", "Branch"].map((n) => `${n}::${n}(int size) { keep(size); }\n`).join("");
    const names = ["Plain", "Wide", "Any", "Half", "HalfDeclared", "Branch", "Macro"];
    expect(await converted(header, source, names)).toEqual(Object.fromEntries(names.map((n) => [n, "tie 2"])));
  });

  it("leave the tie where a constructor nobody lists, or one taking the argument another way, may convert", async () => {
    const header = `using Distance = long;
class Pack {
 public:
  template <typename... A>
  Pack(A&&... a) { keep(a...); }
  explicit Pack(int size) { keep(size); }
};
class Staff {
 public:
  Staff(int number) { keep(number); }
};
class Coach : public Staff {
 public:
  using Staff::Staff;
  explicit Coach(long number) { keep(number); }
};
template <typename T>
class Fleet {
 public:
  Fleet(int size) { keep(size); }
};
class Squad : public Fleet<Staff> {
 public:
  using Fleet<Staff>::Fleet;
  explicit Squad(int size) { keep(size); }
};
class Declared {
 public:
  template <typename T>
  Declared(T&& t);
  explicit Declared(int size) { keep(size); }
};
class Way {
 public:
  Way(Distance length) { keep(length); }
  explicit Way(int size) { keep(size); }
};
class Twin {
 public:
  Twin(long size);
  explicit Twin(int size) { keep(size); }
};
class Twin {
 public:
  Twin(long size);
  explicit Twin(int size) { keep(size); }
};
class Oneliner { public: template <typename A> Oneliner(A&& a) { keep(a); } explicit Oneliner(int n) { keep(n); } };
// None of these converts from a number.
class Shut {
 public:
  using Table = Fleet<Staff>;
  Shut(const Shut& other) { copy(other); }
  Shut(const Staff& staff) { keep(staff); }
  template <typename T>
  explicit Shut(T&& t);
  template <typename T>
  Shut(T&& t, int size);
  explicit Shut(int size) { keep(size); }
};
`;
    const other = "class Cond {\n public:\n  explicit(false) Cond(int size);\n  explicit (kStrict) Cond(long size);\n};\nclass Told {\n public:\n  explicit Told(int size);\n};\n";
    const ties = ["Pack", "Coach", "Squad", "Declared", "Way", "Twin", "Oneliner", "Cond"];
    expect(await converted(header, "Cond::Cond(int size) { keep(size); }\nTold::Told(int size) { keep(size); }\n", [...ties, "Shut", "Told"], other)).toEqual({
      ...Object.fromEntries(ties.map((n) => [n, "tie 2"])), Shut: "useShut(Rim)", Told: "useTold(Rim)",
    });
  });

  it("are stated on the constructor alone, and not on a class of the name in another namespace", async () => {
    const twins = "namespace other { class Twin { public: Twin(int n) { keep(n); } }; }\nclass Twin { public: explicit Twin(int n) { keep(n); } };\n";
    expect(await converted(twins, "", ["Twin"])).toEqual({ Twin: "tie 2" });
    const [read] = await analyzeEach({ "kit.h": "class Kit {\n public:\n  explicit Kit(int n) { a(n); }\n  Kit(const char* s) { b(s); }\n  explicit operator bool() const { return c(); }\n  void wash(int n) { d(n); }\n};\n" }, { language: "cpp" });
    expect(read!.classes[0]!.methods.filter((m) => m.noConversion).map((m) => m.line)).toEqual([3]);
  });
});

/** A parameter pointing to a class template (`Tactic<F>*`) is a pointer like any other: it takes the pointer handed to it. */
describe("C++ a construction of a class template", () => {
  it("reaches the constructor taking the pointer it passes, not the one taking anything", async () => {
    const scan = await scanFiles({ "move.cc": `#include <functional>
template <typename F>
class Tactic {
 public:
  virtual ~Tactic() {}
};
template <typename F>
class Move {
 public:
  template <typename G>
  Move(G&& fun) { init(fun); }
  explicit Move(Tactic<F>* tactic) { keep(tactic); }
  template <typename H>
  explicit Move(const Move<H>& other) { copy(other); }
};
template <typename F>
Move<F> planned(Tactic<F>* tactic) { return Move<F>(tactic); }
template <typename F>
Move<F> counted(int n) { return Move<F>(n); }
` });
    try {
      const to = (from: string): string[] => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol.startsWith(from) && l.callName === "Move").map((l) => `${l.targetSymbol} ${l.confidence}`);
      expect(to("planned")).toEqual(["Move.Move(Tactic<F>*) EXTRACTED"]);
      expect(to("counted")).toEqual(["Move.Move(G&&) EXTRACTED"]);
    } finally { await scan.done(); }
  });
});
