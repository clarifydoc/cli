/**
 * E-604: C++ overload keys for integer typedefs, narrow integers and dependent types. A project typedef of an integer
 * is that integer for the overload pass, an `int` argument converts to a narrow integer (a conversion, never an
 * impossible fit), and a dependent argument spelled as the parameter is takes that parameter exactly.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const SOURCE = `#include <cstdint>
typedef uint32_t Address;
using Gear = unsigned char;
struct Car { int id; };
using Ride = Car;
template <class C> struct BasicView { const C* text; };
using View = BasicView<char>;
void show(View v) {}
void show(BasicView<wchar_t> w) {}
struct Garage {
  void put(uint8_t b) {}
  void put(const Car& car) {}
  void seek(Address a) {}
  void seek(long wide) {}
  void both(long wide) {}
  void both(uint8_t b) {}
  void shade(bool on) {}
  void shade(const Car& car) {}
  void shift(Gear g) {}
  void shift(const Car& car) {}
  void park(Ride& ride) {}
  void park(int spot) {}
};
void narrowLiteral(Garage& g) { g.put(3); }
void narrowCar(Garage& g, Car c) { g.put(c); }
void aliasVar(Garage& g, Address a) { g.seek(a); }
void aliasPeer(Garage& g, uint32_t when) { g.seek(when); }
void tie(Garage& g) { g.both(3); }
void boolArg(Garage& g, int n) { g.shade(n); }
void aliasLiteral(Garage& g) { g.shift(2); }
void aliasCar(Garage& g, Car c) { g.shift(c); }
void classAliasVar(Garage& g, Ride r) { g.park(r); }
void classAliasInt(Garage& g) { g.park(4); }
void viewLiteral() { show("text"); }
`;

// (real-repo FP) an argument typed by a class's own alias (`Offset`) against a parameter typed by a global integer alias:
// the class-scoped alias folds nothing, so the argument is known by its spelling only and is no impossible fit.
const SCOPED = `#include <cstdint>
using u32 = uint32_t;
struct Gear { int id; };
struct Clutch {
  using Offset = unsigned int;
  void emit(Gear g) {}
  void emit(u32 value) {}
  void emit(Gear g, u32 value) {}
  Offset where() { return 1; }
  void press(Offset offset) { emit(offset); }
  void both(Offset offset) { emit(Gear(), offset); }
};
`;

const DEPENDENT = `struct Car { int id; };
struct Referee { int id; };
template <class Token> void start(const Car& c, int n) {}
template <class Token> void start(type_identity_t<Token>& t, int n) {}
template <class Token> void start(const Referee& r, int n) {}
template <class Token> void viaSame(type_identity_t<Token>& token) { start(token, 1); }
template <class Token> void viaOther(range_value_t<Token>& token) { start(token, 1); }
`;

const picked = async (file: string, source: string) => {
  const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", [file]: source });
  try {
    const lines = source.split("\n");
    return (scan.summary.symbolLinks ?? []).map((l) => ({ caller: l.sourceSymbol, target: lines[l.targetLine - 1]!.trim(), confidence: l.confidence, fit: l.overloadsFit }));
  } finally {
    await scan.done();
  }
};

describe("C++ overload keys for typedefs, narrow integers and dependent types (E-604)", () => {
  it("converts an int literal to a narrow integer where no other overload fits", async () => {
    const links = await picked("garage.cc", SOURCE);
    const by = (caller: string) => links.find((l) => l.caller === caller)!;
    expect(by("narrowLiteral").target).toContain("put(uint8_t b)");
    expect(by("narrowLiteral").confidence).not.toBe("AMBIGUOUS");
    // `both(3)`: the widening to `long` fits, so the narrowing to `uint8_t` is no candidate beside it.
    expect(by("tie").target).toContain("both(long wide)");
    expect(by("boolArg").target).toContain("shade(bool on)");
    // Decoy: a `Car` argument still never reaches the integer.
    expect(by("narrowCar").target).toContain("put(const Car& car)");
  });

  it("reads a typedef of an integer as that integer, a class argument never fitting it", async () => {
    const links = await picked("garage.cc", SOURCE);
    const by = (caller: string) => links.find((l) => l.caller === caller)!;
    expect(by("aliasVar").target).toContain("seek(Address a)");
    // The typedef's own integer is an exact match; the `long` overload is only a conversion away.
    expect(by("aliasPeer").target).toContain("seek(Address a)");
    expect(by("aliasLiteral").target).toContain("shift(Gear g)");
    expect(by("aliasCar").target).toContain("shift(const Car& car)");
    // An alias of a class keeps its own spelling (a literal still reaches an alias of a class by a conversion): a `Ride` variable meets `park(Ride&)`.
    expect(by("classAliasVar").target).toContain("park(Ride& ride)");
    expect(by("classAliasInt").target).toContain("park(int spot)");
    expect(by("viewLiteral").target).toContain("show(View v)");
  });

  it("leaves an argument typed by a class-scoped alias unknown, never impossible for an integer parameter", async () => {
    const links = await picked("clutch.cc", SCOPED);
    const press = links.find((l) => l.caller === "Clutch.press")!;
    expect(press).toMatchObject({ confidence: "AMBIGUOUS", fit: 2 });
    expect(links.find((l) => l.caller === "Clutch.both")!.target).toContain("emit(Gear g, u32 value)");
  });

  it("never folds an alias written through its class by a namespace alias of the same name (real-repo FP)", async () => {
    const source = `#include <cstdint>
#include <cstddef>
using u32 = uint32_t;
using Offset = size_t;
struct Shift { enum Enum { Low, High }; };
class Gearbox {
 public:
  using Offset = u32;
  void Emit(u32 v) {}
  void Emit(Shift::Enum e) {}
};
class Mechanic {
  Gearbox box_;
  void tune(int at) { Gearbox::Offset offset = at; box_.Emit(offset); }
};
`;
    const links = await picked("mechanic.cc", source);
    const tune = links.find((l) => l.caller === "Mechanic.tune")!;
    // The class's own `Offset` is known by its spelling only: a tie, never a pick of the enum overload.
    expect(tune).toMatchObject({ confidence: "AMBIGUOUS", fit: 2 });
  });

  it("takes a dependent argument spelled as the parameter exactly, and no other overload", async () => {
    const links = await picked("start.cc", DEPENDENT);
    const same = links.find((l) => l.caller === "viaSame")!;
    expect(same.target).toContain("type_identity_t<Token>& t");
    expect(same.confidence).toBe("EXTRACTED");
    // Another dependent spelling is unknown to the overload that takes it; the two overloads whose `Token` no parameter mentions
    // cannot be called without template arguments (`requiresTemplateArgs`), so that overload is the one.
    const other = links.find((l) => l.caller === "viaOther")!;
    expect(other.target).toContain("type_identity_t<Token>& t");
    expect(other.confidence).toBe("EXTRACTED");
  });

  it("keeps a pointer to a char typedef a C string, so a literal reaches it", async () => {
    const source = `typedef char Byte;
void honk(const Byte* p) {}
void honk(int n) {}
void call() { honk("abc"); }
`;
    const links = await picked("honk.cc", source);
    const honk = links.find((l) => l.caller === "call")!;
    expect(honk.target).toContain("honk(const Byte* p)");
    expect(honk.confidence).not.toBe("AMBIGUOUS");
  });
});
