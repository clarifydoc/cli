/**
 * A pointer passed beside an overload that takes the class itself (`park(const Car&)`, `sell(Car)`): it cannot be bound there,
 * so a call takes the overload whose parameter is a pointer, a template's `D*` or a `D` included. A value, a name
 * another declaration hides and an alias that may stand for a pointer are never read so.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
namespace league {
class Vehicle { public: int id; };
class Car : public Vehicle { public: int slot; };
class Mechanic { public: int shirt; };
typedef Car* CarRef;
class Garage {
 public:
  int park(const Car& c) const { return 1; }
  template <typename D> int park(D* d) const { return 2; }
  int tow(const Vehicle& v) const { return 1; }
  template <typename D> int tow(const D* d) const { return 2; }
  int sell(Car c, int price) const { return 1; }
  template <typename D> int sell(D d, int price) const { return 2; }
  int swap(const Car& a, const Car& b) const { return 1; }
  int swap(const Car* a, const Car* b) const { return 2; }
  int move(const Car& c) const { return 1; }
  int move(Car*& c) const { return 2; }
  int lend(CarRef c) const { return 1; }
  int lend(const Mechanic* m) const { return 2; }
  int fix(const Car& c) const { return 1; }
  int fix(const Mechanic* m) const { return 2; }
};
class Yard {
 public:
  void held() { bay_.park(spare_); }
  void owned() { bay_.park(own_); }
  void hidden(const Car& spare_) { bay_.park(spare_); }
 private:
  Car* spare_;
  Car own_;
  Garage bay_;
};
}  // namespace league
`;
const CALLS = `#include "garage.h"
namespace league {
void readonlyPointer(const Garage& g, const Car* c) { g.park(c); }
void pointer(const Garage& g, Car* c) { g.park(c); }
void base(const Garage& g, Car* c) { g.tow(c); }
void any(const Garage& g, Car* c) { g.sell(c, 1); }
void both(const Garage& g, Car* c) { g.swap(c, c); }
void named(const Garage& g, Car* c) { g.move(c); }
void deduced(const Garage& g) { auto* c = new Car(); g.park(c); }
void element(const Garage& g, const std::vector<Car*>& all) { for (auto* c : all) g.park(c); }
void typedElement(const Garage& g, const std::vector<Car*>& all) { for (Car* c : all) g.park(c); }
void value(const Garage& g, const Car& c) { g.park(c); }
void pointed(const Garage& g, Car* c) { g.park(*c); }
void hiddenByElement(const Garage& g, const Car* c, const std::vector<Car>& all) { for (const Car& c : all) g.park(c); }
void hiddenByBlock(const Garage& g) { Car* c = nullptr; { Car c; g.park(c); } }
void hiddenByLambda(const Garage& g, Car* c) { auto f = [&](const Car& c) { g.park(c); }; }
void alias(const Garage& g, Car* c) { g.lend(c); }
void nothingTakesIt(const Garage& g, Car* c) { g.fix(c); }
void unknown(const Garage& g, const lib::Whistle* w) { g.park(w); }
}  // namespace league
`;

describe("C++ overloads taking a pointer beside ones taking the class", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => { scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": HEADER, "calls.cc": CALLS }); });
  afterAll(() => scan.done());

  /** The first parameter of the overload each member call of `caller` links, `tie` where the arguments settle on none. */
  const taken = (caller: string): string[] =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol.split("(")[0] === caller && l.callName.includes(".") && l.relation !== "reference")
      .map((l) => (l.confidence === "AMBIGUOUS" ? "tie" : /\((.*?)[,)]/.exec(HEADER.split("\n")[l.targetLine - 1]!)![1]!));

  it.each([
    ["readonlyPointer", "D* d"],
    ["pointer", "D* d"],
    ["base", "const D* d"],
    ["any", "D d"],
    ["both", "const Car* a"],
    ["named", "Car*& c"],
    ["deduced", "D* d"],
    ["element", "D* d"],
    ["typedElement", "D* d"],
    ["Yard.held", "D* d"],
  ])("takes the pointer of %s to `%s`", (caller, parameter) => {
    expect(taken(caller)).toEqual([parameter]);
  });

  it.each([
    ["value", "const Car& c"],
    ["pointed", "const Car& c"],
    ["hiddenByElement", "const Car& c"],
    ["hiddenByBlock", "const Car& c"],
    ["hiddenByLambda", "const Car& c"],
    ["Yard.owned", "const Car& c"],
    ["Yard.hidden", "const Car& c"],
    ["alias", "CarRef c"],
  ])("leaves %s on `%s`", (caller, parameter) => {
    expect(taken(caller)).toEqual([parameter]);
  });

  it("rules nothing out where no overload left takes the pointer, and ties a pointer to an unknown class", () => {
    expect(taken("nothingTakesIt")).toEqual(["const Car& c"]);
    expect(taken("unknown")).toEqual(["tie"]);
  });
});

/** A pointer to a value only read never goes to a parameter that may change it: the template's `T*` takes it. */
describe("C++ a pointer to const beside a pointer that may change its target", () => {
  it("takes the template, of a class and of a class template alike", async () => {
    const scan = await scanFiles({ "tow.cc": `template <typename F> class Fleet { public: void line(); };
class Car { public: void start(); };
template <typename T> void tow(T* t) { t->x(); }
void tow(Fleet<Car>* f) { f->line(); }
void tow(const Fleet<Car>& f) { f.line(); }
template <typename T> void pull(T* t) { t->x(); }
void pull(Car* c) { c->start(); }
template <typename T> void push(T* t) { t->x(); }
void push(Fleet<const Car>* f) { f->line(); }
void lend(const Fleet<Car>& f) { f.line(); }
void lend(Fleet<Car>* f) { f->line(); }
void readFleet(const Fleet<Car>* p) { tow(p); }
void changeFleet(Fleet<Car>* p) { tow(p); }
void readCar(const Car* p) { pull(p); }
void changeCar(Car* p) { pull(p); }
void fixedPointer(Car* const p) { pull(p); }
void readElements(Fleet<const Car>* p) { push(p); }
void lendFleet(Fleet<Car>* p) { lend(p); }
` });
    try {
      const to = Object.fromEntries((scan.summary.symbolLinks ?? []).filter((l) => /^(?:tow|pull|push|lend)$/.test(l.callName)).map((l) => [l.sourceSymbol, `${l.targetSymbol} ${l.confidence}`]));
      expect(to).toEqual({
        readFleet: "tow(T*) EXTRACTED", changeFleet: "tow(Fleet<Car>*) EXTRACTED", readCar: "pull(T*) EXTRACTED", changeCar: "pull(Car*) EXTRACTED",
        fixedPointer: "pull(Car*) EXTRACTED", readElements: "push(Fleet<const Car>*) EXTRACTED", lendFleet: "lend(Fleet<Car>*) EXTRACTED",
      });
    } finally { await scan.done(); }
  });
});
