import { describe, it, expect } from "vitest";
import { extractCFamilyTypeAliases } from "./c-family-aliases.js";

const aliases = (src: string) => extractCFamilyTypeAliases(src.split("\n")).map((a) => `${a.name} = ${a.type}`);

describe("C and C++ type aliases", () => {
  it("reads `using` and `typedef` aliases at file and namespace scope", () => {
    expect(aliases(`#include <memory>
namespace league {
class Car;
using Ride = Car;
typedef Car Motor;
using CarPtr = std::shared_ptr<Car>;
typedef const Car* CarRef;
typedef std::map<int, Car> Garage;
using namespace std;
using league::Car;
}
`)).toEqual([
      "Ride = Car",
      "Motor = Car",
      "CarPtr = std::shared_ptr<Car>",
      "CarRef = Car",
      "Garage = std::map<int, Car>",
    ]);
  });

  it("reads a using alias whose type is written on the lines below (real-repo FP)", () => {
    expect(aliases(`namespace league {
using FixtureList =
    ::league::internal::Recorder<Fixture>;
using Roster =
    Squad<
        Player>;
template <class T>
using Bench =
    Squad<T>;
}
`)).toEqual(["FixtureList = ::league::internal::Recorder<Fixture>", "Roster = Squad< Player>"]);
  });

  it("reads a namespace alias as a type-alias entry the linker can rewrite", () => {
    expect(aliases("namespace lib = home;\nnamespace util = league::util;\n")).toEqual([
      "lib = home",
      "util = league::util",
    ]);
  });

  it("reads C struct typedefs, written apart or around the struct's body", () => {
    expect(aliases(`struct car;
typedef struct car car_t;
typedef struct engine {
  int cylinders;
} engine_t;
typedef struct wheel { int size; } wheel_t;
typedef struct {
  int x;
} point_t;
typedef void (*car_cb)(car_t* c);
`)).toEqual(["car_t = car", "engine_t = engine", "wheel_t = wheel"]);
  });

  it("names a class member alias by the class's path and leaves function bodies and templates alone", () => {
    expect(aliases(`class Table {
 public:
  class Iterator;
  using Ptr = std::shared_ptr<Table>;
  void Scan() {
    using Row = Iterator;
  }
};
template <typename T>
using Box = std::vector<T>;
struct car* make_car(int seats) {
  typedef struct car vehicle;
  return 0;
}
`)).toEqual(["Table::Ptr = std::shared_ptr<Table>"]);
  });

  it("reads a typedef inside an extern \"C\" block as one at file scope", () => {
    expect(aliases(`#ifdef __cplusplus
extern "C" {
#endif
typedef struct club_gear {
  int (*shift)(int,
              int);
} club_gear_t;
#ifdef __cplusplus
}
#endif
`)).toEqual(["club_gear_t = club_gear"]);
  });

  it("reads an alias after a one-line template function, and one inside a one-line struct", () => {
    expect(aliases(`template <class T> void tune(T car) { car.go(); }
using Ride = Car;
struct Garage { typedef Boot* Shelf; using Bay = Car; void tidy(Shelf shelf); };
template <class T>
using Box = std::vector<T>;
using Motor = Car;
`)).toEqual(["Ride = Car", "Garage::Shelf = Boot", "Garage::Bay = Car", "Motor = Car"]);
  });

  it("leaves an alias template and a one-line struct's methods out", () => {
    expect(aliases("template <class T> struct Box { using Item = T; };\nstruct Pit { void f() { using Gear = Car; } };\n")).toEqual(["Box::Item = T"]);
  });

  it("reads an alias after an access specifier in a one-line class", () => {
    expect(aliases("class Lot : public Garage { public: typedef Boot Shelf; private: using Bay = Car; };\n")).toEqual(["Lot::Shelf = Boot", "Lot::Bay = Car"]);
  });
});
