/**
 * The overloads a call chooses from are those its class declares: bodies in the header, in the source files and in a fragment
 * the header includes, and a prototype no analyzed file defines, which no link rests on and which another overload's body never
 * stands in for. Numeric arguments tell the built-in parameter types apart, an operator its right operand.
 */
import { describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanFiles } from "../../../core/scan-testkit.js";
import { cppOverloadTypeKey, numericLiteralKind } from "./arg-kinds.js";
import { bodylessDeclarations } from "./declared-defaults.js";

/** The links of `file`'s calls by line: target text, `ambiguous: ` in front of a tie. */
async function linksOf(files: Record<string, string>, file: string): Promise<(marker: string) => string[]> {
  const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", ...files });
  try {
    const all = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.strategy !== "header-pair");
    const lines = files[file]!.split("\n");
    return (marker) => {
      const at = lines.findIndex((l) => l.includes(marker)) + 1;
      expect(at, marker).toBeGreaterThan(0);
      return [...new Set(all.filter((l) => l.sourceLine === at).map((l) =>
        `${l.confidence === "AMBIGUOUS" ? `ambiguous ${l.overloadsFit}: ` : ""}${l.targetFile}: ${files[l.targetFile]!.split("\n")[l.targetLine - 1]!.trim()}`))];
    };
  } finally {
    await scan.done();
  }
}

const HEADER = `#pragma once
#include <string>
#include <string_view>
namespace league {
struct Wage {
  Wage(long double v);
  Wage(int v);
  Wage(unsigned long long v);
};
class Kit {
 public:
  Kit(const Kit&) = default;
  Kit(Kit&&) = default;
  explicit Kit(std::string_view name);
  explicit Kit(double weight);
};
class Badge {
 public:
  Badge() = default;
  Badge(const Badge&) = default;
  explicit Badge(std::string_view motto);
};
class Bus {
 public:
  void Load(const Bus& other);
  void Load(Bus&& other);
  void Load(std::string_view text);
  void Load(Kit kit);
  void Load(int seats);
  void Paint(float shade);
  void Paint(int code);
  void Wash() = delete;
  void Wash(int minutes);
};
inline void Bus::Load(std::string_view text) { Paint(1); }
inline void Bus::Load(Kit kit) { Paint(2.0f); }
}  // namespace league
`;
const SOURCE = `#include "league/garage.h"
namespace league {
Wage::Wage(long double v) {}
Wage::Wage(unsigned long long v) {}
league::Kit::Kit(double weight) {}
Kit::Kit(std::string_view name) {}
Badge::Badge(std::string_view motto) {}
void Bus::Load(const Bus& other) {}
void Bus::Load(Bus&& other) {}
void Bus::Load(int seats) {}
void Bus::Paint(float shade) {}
void Bus::Wash(int minutes) {}
}  // namespace league
`;
const USE = `#include "league/garage.h"
namespace league {
void intWage() { Wage w(7); }
void wideWage() { Wage w(2.5L); }
void hugeWage() { Wage w(7ull); }
void copied(Kit k) { Kit copy(k); }
void named() { Kit k("home"); }
void weighed() { Kit k(2.5); }
void plain() { auto b = Badge(); }
void unknownMotto() { Badge b(motto()); }
void loadBus(Bus b, Bus o) { b.Load(o); }
void loadText(Bus b) { b.Load("text"); }
void loadKit(Bus b, Kit k) { b.Load(k); }
void loadSeats(Bus b) { b.Load(3); }
void paintCode(Bus b) { b.Paint(3); }
void paintShade(Bus b) { b.Paint(3.0f); }
void wash(Bus b) { b.Wash(3); }
}  // namespace league
`;

describe("C++ overloads a class declares", () => {
  it("chooses among the header's bodies, the source file's and the ones only declared", async () => {
    const to = await linksOf({ "league/garage.h": HEADER, "league/garage.cc": SOURCE, "league/use.cc": USE }, "league/use.cc");
    // `Wage(int)` has no body here: the class, never the `long double` constructor.
    expect(to("intWage")).toEqual(["league/garage.h: struct Wage {"]);
    expect(to("wideWage")).toEqual(["league/garage.cc: Wage::Wage(long double v) {}"]);
    expect(to("hugeWage")).toEqual(["league/garage.cc: Wage::Wage(unsigned long long v) {}"]);
    expect(to("copied")).toEqual(["league/garage.h: class Kit {"]);
    expect(to("named")).toEqual(["league/garage.cc: Kit::Kit(std::string_view name) {}"]);
    expect(to("weighed")).toEqual(["league/garage.cc: league::Kit::Kit(double weight) {}"]);
    expect(to("plain")).toEqual(["league/garage.h: class Badge {"]);
    // A defaulted copy constructor is no rival for an argument nobody types.
    expect(to("unknownMotto")).toContain("league/garage.cc: Badge::Badge(std::string_view motto) {}");
    // `const Bus&` and `Bus&&` stay a tie; neither inline body is in it.
    expect(to("loadBus")).toEqual(["ambiguous 2: league/garage.cc: void Bus::Load(const Bus& other) {}"]);
    expect(to("loadText")).toEqual(["league/garage.h: inline void Bus::Load(std::string_view text) { Paint(1); }"]);
    expect(to("loadKit")).toEqual(["league/garage.h: inline void Bus::Load(Kit kit) { Paint(2.0f); }"]);
    expect(to("loadSeats")).toEqual(["league/garage.cc: void Bus::Load(int seats) {}"]);
    // `Paint(int)` is only declared: no link onto `Paint(float)`.
    expect(to("paintCode")).toEqual([]);
    expect(to("paintShade")).toEqual(["league/garage.cc: void Bus::Paint(float shade) {}"]);
    expect(to("void wash")).toEqual(["league/garage.cc: void Bus::Wash(int minutes) {}"]);
  });

  it("takes the bodies of a fragment the header includes, one per platform a tie", async () => {
    const files = {
      "league/score.h": `#pragma once
namespace league {
class Score {
 public:
  Score(int goals);
  Score(long goals);
  Score(float rate);
  Score(double rate);
};
}  // namespace league
#if defined(FAST)
#include "league/score_fast.inc"
#else
#include "league/score_plain.inc"
#endif
`,
      "league/score_fast.inc": `namespace league {
constexpr Score::Score(int goals) {}
constexpr Score::Score(long goals) {}
}  // namespace league
`,
      "league/score_plain.inc": `namespace league {
constexpr Score::Score(int goals) {}
}  // namespace league
`,
      "league/score.cc": `#include "league/score.h"
namespace league {
Score::Score(float rate) {}
Score::Score(double rate) {}
}  // namespace league
`,
      "league/use.cc": `#include "league/score.h"
void twoBodies() { auto s = league::Score(3); }
void oneBody() { auto s = league::Score(3L); }
void rated() { auto s = league::Score(3.5); }
`,
    };
    const to = await linksOf(files, "league/use.cc");
    expect(to("twoBodies")).toEqual([expect.stringMatching(/^ambiguous 2: league\/score_(?:fast|plain)\.inc: constexpr Score::Score\(int goals\) \{\}$/)]);
    expect(to("oneBody")).toEqual(["league/score_fast.inc: constexpr Score::Score(long goals) {}"]);
    expect(to("rated")).toEqual(["league/score.cc: Score::Score(double rate) {}"]);
  });

  it("reaches the body beside the caller where two platform files define one overload", async () => {
    const part = (note: string): string => `#include "league/gate.h"
namespace league {
void Gate::Close(int minutes) { ${note}(); }
void Gate::Close(const char* reason) {}
void Gate::Lock() { Close(5); }
}  // namespace league
`;
    const files = {
      "league/gate.h": `#pragma once
namespace league {
class Gate {
 public:
  void Close(int minutes);
  void Close(const char* reason);
  void Close(int minutes, int seconds) {}
  void Lock();
};
}  // namespace league
`,
      "league/gate_home.cc": part("home"),
      "league/gate_away.cc": part("away"),
    };
    // The header's own overload makes the class's list the one chosen from, where each body stands for one declaration.
    expect((await linksOf(files, "league/gate_home.cc"))("Close(5)")).toEqual(["league/gate_home.cc: void Gate::Close(int minutes) { home(); }"]);
    expect((await linksOf(files, "league/gate_away.cc"))("Close(5)")).toEqual(["league/gate_away.cc: void Gate::Close(int minutes) { away(); }"]);
  });

  it("reads the parameters of a call operator past the parentheses of its name, and pairs each overload", async () => {
    const source = `#include "whistle.h"
void Whistle::operator()(const char* tune) const {}
void Whistle::operator()(int beeps) {}
`;
    const scan = await scanFiles({
      "CMakeLists.txt": "project(league)\n",
      "whistle.h": "#pragma once\nstruct Whistle {\n  void operator()(const char* tune) const;\n  void operator()(int beeps);\n};\n",
      "whistle.cc": source,
    });
    try {
      const pairs = (scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "header-pair" && l.sourceFile === "whistle.cc");
      expect(pairs.map((l) => [l.sourceLine, l.targetSymbol, l.targetFile, l.targetLine])).toEqual([
        [2, "Whistle.operator()(const char*)", "whistle.h", 3],
        [3, "Whistle.operator()(int)", "whistle.h", 4],
      ]);
    } finally {
      await scan.done();
    }
  });

  it("holds back a prototype a body it cannot pair may define", async () => {
    // The list of the definition names a type the header spells another way: `Sign(Fee)` may be its prototype.
    const files = {
      "league/desk.h": `#pragma once
namespace league {
using Fee = int;
class Desk {
 public:
  void Sign(float share);
  void Sign(Fee fee);
};
}  // namespace league
`,
      "league/desk.cc": `#include "league/desk.h"
namespace league {
void Desk::Sign(float share) {}
void Desk::Sign(int fee) {}
}  // namespace league
`,
      "league/use.cc": `#include "league/desk.h"
void signs(league::Desk d) { d.Sign(3); }
`,
    };
    const to = await linksOf(files, "league/use.cc");
    expect(to("signs")).toEqual(["league/desk.cc: void Desk::Sign(int fee) {}"]);
  });
});

describe("C++ constructions the declared constructors do not settle", () => {
  it("links the class for a count no constructor takes only where one takes a braced list", async () => {
    const files = {
      "league/kits.h": `#pragma once
#include <initializer_list>
struct Lift {
  Lift(int id) : id_(id) {}
  Lift(const char* name) : id_(1) {}
  Lift(const Lift&) = default;
  int id_;
};
struct Crane {
  Crane(const Crane&) = default;
  Crane(int first, int last) {}
  Crane(std::initializer_list<int> loads) {}
};
struct Cursor {
  Cursor() = default;
  Cursor(int* first, int* last) {}
  Cursor next() {
    Cursor before(*this);
    return before;
  }
};
`,
      "league/other.h": "#pragma once\nnamespace depot { template <class T> struct CountedBay { CountedBay(int* a, int* b) {} }; }\n",
      "league/use.cc": `#include "league/kits.h"
#include "league/other.h"
void local() {
  using Lift = depot::CountedBay<int>;
  int a = 0, b = 0;
  Lift lift(&a, &b);
}
void listed() { Crane crane{12, 34, 56}; }
`,
    };
    const to = await linksOf(files, "league/use.cc");
    // `Lift` is another type's alias here: a class whose constructors all take one argument is not it.
    expect(to("Lift lift")).toEqual([]);
    expect(to("void listed")).toEqual(["league/kits.h: struct Crane {"]);
    // The implicit copy constructor, in a member of the class.
    expect((await linksOf(files, "league/kits.h"))("Cursor before")).toEqual(["league/kits.h: struct Cursor {"]);
  });

  it("ties a conversion of a temporary with an overload that forwards it", async () => {
    const files = {
      "league/rope.h": `#pragma once
#include <string>
#include <string_view>
class Rope {
 public:
  Rope(const Rope& other) = default;
  explicit Rope(std::string_view text);
  template <typename T> explicit Rope(T&& text);
  void Tie(std::string_view text);
  void Tie(int knots);
  template <typename T> void Tie(T&& text);
};
inline Rope::Rope(std::string_view text) {}
`,
      "league/rope.cc": `#include "league/rope.h"
template <typename T> Rope::Rope(T&& text) {}
void Rope::Tie(std::string_view text) {}
void Rope::Tie(int knots) {}
template <typename T> void Rope::Tie(T&& text) {}
`,
      "league/use.cc": `#include "league/rope.h"
void made() { auto r = Rope(std::string(100, 'x')); }
void named(std::string s) { auto r = Rope(s); }
void viewed() { auto r = Rope(std::string_view("x")); }
void copied(Rope other) { auto r = Rope(other); }
void tieMade(Rope r) { r.Tie(std::string(3, 'x')); }
void tieKnots(Rope r) { r.Tie(3); }
`,
    };
    const to = await linksOf(files, "league/use.cc");
    // `T&&` takes the temporary as it is, before any conversion; whether a constraint refuses it is not stated.
    expect(to("void made")).toEqual(["ambiguous 2: league/rope.cc: template <typename T> Rope::Rope(T&& text) {}"]);
    expect(to("void tieMade")).toEqual([expect.stringMatching(/^ambiguous 2: league\/rope\.cc: /)]);
    // A named value and an exact match stay the overload that names the type.
    expect(to("void named")).toEqual(["league/rope.h: inline Rope::Rope(std::string_view text) {}"]);
    expect(to("void viewed")).toEqual(["league/rope.h: inline Rope::Rope(std::string_view text) {}"]);
    expect(to("void tieKnots")).toEqual(["league/rope.cc: void Rope::Tie(int knots) {}"]);
    // The template's prototype is known for its own, so the copy constructor no file defines is a candidate.
    expect(to("void copied")).toEqual(["league/rope.h: class Rope {"]);
  });

  it("tells overloads written on one line apart", async () => {
    const files = {
      "bin.h": "#pragma once\nclass Bin { public: void Put(int a); void Put(double b) {} void Put(const char* c); void Put(char d); };\n",
      "bin.cc": '#include "bin.h"\nvoid Bin::Put(int a) {}\nvoid Bin::Put(const char* c) {}\n',
      "use.cc": '#include "bin.h"\nvoid weighed(Bin b) { b.Put(3.5); }\nvoid counted(Bin b) { b.Put(3); }\nvoid named(Bin b) { b.Put("x"); }\n',
    };
    const to = await linksOf(files, "use.cc");
    expect(to("weighed")).toEqual([expect.stringMatching(/^bin\.h: class Bin/)]);
    expect(to("counted")).toEqual(["bin.cc: void Bin::Put(int a) {}"]);
    expect(to("named")).toEqual(["bin.cc: void Bin::Put(const char* c) {}"]);
  });
});

describe("C++ operators defined as friends in their class", () => {
  it("leaves a member operator a tie beside a free one of the file on the same class", async () => {
    const source = `struct Mix {
  int n;
  Mix operator-(int k) { return *this; }
  Mix operator-() { return *this; }
  Mix operator+(int k) { return *this; }
  Mix operator+(const Mix& m) { return *this; }
};
Mix operator-(Mix a, double d) { return a; }
struct Cone { int n; };
Cone operator-(Cone a) { return a; }
Cone operator*(Cone a) { return a; }
void apart(Cone a, Cone b) { auto x = a * b; }
void thinner(Mix a) { auto x = a - 3.0; }
void thicker(Mix a) { auto x = a + 3; }
`;
    const to = await linksOf({ "mix.cc": source }, "mix.cc");
    expect(to("thinner").sort()).toEqual(["ambiguous 2: mix.cc: Mix operator-() { return *this; }", "mix.cc: Mix operator-(Mix a, double d) { return a; }"]);
    // A unary operator is not what two operands call.
    expect(to("void apart")).toEqual([]);
    expect(to("thicker")).toEqual(["mix.cc: Mix operator+(int k) { return *this; }"]);
  });

  it("chooses by the right operand, and never the one whose left operand is another type", async () => {
    const source = `struct Slot {
  int n;
  friend Slot operator+(Slot a, long k) { return a; }
  friend Slot operator+(long k, Slot a) { return a; }
  friend Slot operator-(Slot a) { return a; }
  friend Slot operator-(Slot a, long k) { return a; }
  friend long operator-(Slot a, Slot b) { return 0; }
  friend long operator%(long k, Slot a) { return 0; }
  using Self = Slot;
  friend bool
  operator==(const Self& a, const Self& b) { return a.n == b.n; }
};
using Bay = Slot;
void between(Slot s, Slot t) { auto x = s - t; }
void earlier(Slot s) { auto x = s - 50; }
void byName(Slot s, long k) { auto x = s - k; }
void later(Slot s) { auto x = s + 50; }
void aliased(Bay s, Bay t) { auto x = s - t; }
void otherSide(Slot s) { auto x = s % 2; }
bool same(Slot s, Slot t) { return s == t; }
`;
    const to = await linksOf({ "slot.cc": source }, "slot.cc");
    expect(to("between")).toEqual(["slot.cc: friend long operator-(Slot a, Slot b) { return 0; }"]);
    expect(to("earlier")).toEqual(["slot.cc: friend Slot operator-(Slot a, long k) { return a; }"]);
    expect(to("byName")).toEqual(["slot.cc: friend Slot operator-(Slot a, long k) { return a; }"]);
    expect(to("later")).toEqual(["slot.cc: friend Slot operator+(Slot a, long k) { return a; }"]);
    // An alias of the class is known by its spelling only, as in any call's argument: a tie holding the right one.
    expect(to("aliased")).toEqual(["ambiguous 2: slot.cc: friend long operator-(Slot a, Slot b) { return 0; }"]);
    expect(to("otherSide")).toEqual([]);
    // The class under an alias of its own is still the operand on the left.
    expect(to("bool same")).toEqual(["slot.cc: operator==(const Self& a, const Self& b) { return a.n == b.n; }"]);
  });
});

describe("C++ declarations and literals", () => {
  it("keys long double apart and reads a literal's suffix in a direct initialization", () => {
    expect(["long double", "double", "const long double&"].map(cppOverloadTypeKey)).toEqual(["ldouble", "double", "ldouble"]);
    const a = extractWithRegex("void fill() {\n  Car a(7ull, 2.5L, 1.5f, 0x1F, 1e-3, 'c', -2, 7u);\n}\n", "car.cc", "cpp");
    const call = a.functions[0]!.calls.find((c) => c.name === "Car")!;
    expect(call.argKinds).toEqual(["ulong", "ldouble", "float", "int", "double", "char", "int", "uint"]);
    // A user-defined literal is of the type its operator returns, a digit separator says nothing.
    expect(["10_span", "10ms", "1.5_span", "2.5s", "0x", "e3"].map(numericLiteralKind)).toEqual([null, null, null, null, null, null]);
    expect(["1'000", "0b101u", "0xFul", "10lu", "0x1.8p3", ".5", "1."].map(numericLiteralKind)).toEqual(["int", "uint", "ulong", "ulong", "double", "double", "double"]);
    const own = extractWithRegex("void fill() {\n  Car a(10_span, 7);\n}\n", "car.cc", "cpp");
    expect(own.functions[0]!.calls.find((c) => c.name === "Car")!.argKinds).toEqual(["?", "int"]);
  });

  it("roots a scope path at the namespace around it that it names", () => {
    const a = extractWithRegex(`namespace league {
void league::Club::Sign() {}
void Club::Train() {}
void cup::Club::Draw() {}
}
`, "club.cc", "cpp");
    expect(a.classes.map((c) => [c.name, c.namespace, c.methods.map((m) => m.name)])).toEqual([
      ["league::Club", "league", ["Sign", "Train"]],
      ["league::cup::Club", "league::cup", ["Draw"]],
    ]);
  });

  it("reads operators, destructors and the block a declaration stands in, and no call", () => {
    const braces: number[] = [];
    const found = bodylessDeclarations(`class Slot {
  // Ends a slot.
  ~Slot();
  Slot& operator+=(long k);
  bool operator()(int n) const;
  explicit operator bool() const;
  friend bool operator==(const Slot& a, const Slot& b);
  template <typename T> void Fit(T value);
  virtual void Hold() = 0;
  int Rank(int a,
           int b) const;
  void Play() { return Kick(ball); }
  bool open = Ready<Fit()>();
};
`, () => true, braces);
    expect(braces).toEqual([1, 12]);
    expect(found.map((d) => [d.name, d.line, d.tail, d.block, d.friend, d.templated])).toEqual([
      ["~Slot", 3, "", 0, false, false],
      ["operator+=", 4, "", 0, false, false],
      ["operator()", 5, "const", 0, false, false],
      ["operator bool", 6, "const", 0, false, false],
      ["operator==", 7, "", 0, true, false],
      ["Fit", 8, "", 0, false, true],
      ["Hold", 9, "= 0", 0, false, false],
      ["Rank", 10, "const", 0, false, false],
    ]);
  });
});
