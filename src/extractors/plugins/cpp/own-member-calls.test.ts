import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

/** A file as the parse reads it (`antlr`) or as the patterns do (`regex`), marked as each is in an analysis. */
const readers = {
  antlr: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root", frontEnd: { parser: "antlr", grammar: "cpp" } }),
  regex: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" }),
};
type Reader = keyof typeof readers;
const both: Reader[] = ["antlr", "regex"];

/** The links of `files`, as `sourceLine -> targetSymbol@targetFile:targetLine`; a tie ends in ` ?`. */
const linksOf = (reader: Reader, files: Record<string, string>) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => readers[reader](src, rel)))
    .filter((l) => !l.navigational && l.relation !== "reference")
    .map((l) => `${l.sourceFile}:${l.sourceLine} -> ${l.targetSymbol.replace(/\(.*/, "")}@${l.targetFile}:${l.targetLine}${l.confidence === "AMBIGUOUS" ? " ?" : ""}`)
    .sort();

/** A member of the caller's class, or of a base, hides every free function of its name (real-repo FP: `swap` and `is_null`). */
describe.each(both)("a bare C++ call of a name the caller's class declares (%s)", (reader) => {
  it("is the member, not the free function of the file", () => {
    expect(linksOf(reader, {
      "car.h": `int shift(int gear);
struct Car {
  int shift(int gear) { return gear; }
  int start(int gear) { return shift(gear); }
  int cruise(int gear) {
    auto up = [&](int by) { return shift(by); };
    return gear;
  }
};
struct Bus : Car {
  int go(int gear) { return shift(gear); }
};
inline int shift(int gear) { return -gear; }
`,
    })).toEqual(["car.h:11 -> Car.shift@car.h:3", "car.h:4 -> Car.shift@car.h:3", "car.h:6 -> Car.shift@car.h:3"]);
  });

  it("is the member whose parameter count does not fit: the free function stays hidden", () => {
    expect(linksOf(reader, {
      "car.h": `inline int shift(int gear) { return -gear; }
struct Car {
  int shift(int gear, int speed) { return gear + speed; }
  int start(int gear) { return shift(gear); }
};
`,
    })).toEqual(["car.h:4 -> Car.shift@car.h:3"]);
  });

  it("is the member a header declares and another file defines", () => {
    expect(linksOf(reader, {
      "car.h": `#pragma once
class Car {
 public:
  int shift(int gear);
  int start(int gear);
};
`,
      "car.cc": `#include "car.h"
static int shift(int gear) { return -gear; }
int Car::shift(int gear) { return gear; }
int Car::start(int gear) { return shift(gear); }
`,
    })).toEqual(["car.cc:4 -> Car.shift@car.cc:3"]);
  });

  it("stays the free function where the call names its scope, or the body brings it in", () => {
    expect(linksOf(reader, {
      "car.h": `namespace garage {
inline int shift(int gear) { return -gear; }
struct Car {
  int shift(int gear) { return gear; }
  int path(int gear) { return garage::shift(gear); }
  int used(int gear) {
    using garage::shift;
    return shift(gear);
  }
};
}
`,
      "van.h": `inline int shift(int gear) { return -gear; }
struct Van {
  int shift(int gear) { return gear; }
  int start(int gear) { return ::shift(gear); }
};
`,
    })).toEqual(["car.h:5 -> shift@car.h:2", "car.h:8 -> shift@car.h:2", "van.h:4 -> shift@van.h:1"]);
  });

  it("stays the free function outside the class, and in a class without the member", () => {
    expect(linksOf(reader, {
      "car.h": `inline int shift(int gear) { return -gear; }
struct Car {
  int shift(int gear) { return gear; }
};
struct Lorry {
  int go(int gear) { return shift(gear); }
};
inline int drive(int gear) {
  auto up = [&](int by) { return shift(by); };
  return shift(gear) + up(gear);
}
`,
    })).toEqual(["car.h:10 -> shift@car.h:1", "car.h:6 -> shift@car.h:1", "car.h:9 -> shift@car.h:1"]);
  });

  it("is neither where a parameter or a local of the function carries the name", () => {
    expect(linksOf(reader, {
      "car.h": `#include <functional>
inline int shift(int gear) { return -gear; }
struct Car {
  int shift(int gear) { return gear; }
  int bound(std::function<int(int)> shift) { return shift(1); }
  int local() {
    auto shift = [](int by) { return by; };
    return shift(1);
  }
};
`,
    })).toEqual([]);
  });

  it("stays the free function where the class only befriends the name", () => {
    const src = `inline int shift(int gear) { return -gear; }
struct Car {
  friend int shift(const Car& car) { return 1; }
  friend int
  shift(const Car& car, long by) { return 2; }
  int go(int gear) { return shift(gear); }
};
`;
    expect(readers[reader](src, "car.h").classes[0]!.methods.map((m) => [m.name, m.friend])).toEqual([["shift", true], ["shift", true], ["go", undefined]]);
    expect(linksOf(reader, { "car.h": src })).toEqual(["car.h:6 -> shift@car.h:1"]);
  });

  it("stays the free function where only a base over the template's own parameter has the member", () => {
    expect(linksOf(reader, {
      "car.h": `inline int shift(int gear) { return -gear; }
template <class T>
struct Base {
  int shift(int gear) { return gear; }
};
template <class T>
struct Car : Base<T> {
  int start(int gear) { return shift(gear); }
  struct Door : public Base<T*> {
    int open(int gear) { return shift(gear); }
  };
};
struct Van : Base<int> {
  int start(int gear) { return shift(gear); }
};
template <int N,
          class T>
struct Bus : Van, Rack<N> {
  int start(int gear) { return shift(gear); }
};
struct Tram : Car<int> {
  int start(int gear) { return shift(gear); }
};
`,
    })).toEqual([
      "car.h:10 -> shift@car.h:1",
      "car.h:14 -> Base.shift@car.h:4",
      "car.h:19 -> Base.shift@car.h:4",
      "car.h:22 -> Base.shift@car.h:4",
      "car.h:8 -> shift@car.h:1",
    ]);
  });

  it("stays the constructor where the call builds the class or its base", () => {
    expect(linksOf(reader, {
      "car.h": `struct Vehicle {
  explicit Vehicle(int seats) { }
};
struct Car : Vehicle {
  Car(int seats):
    Vehicle(seats)
  {}
  Car twin(int seats) { return Car(seats); }
};
`,
    }).filter((l) => l.startsWith("car.h:6 ") || l.startsWith("car.h:8 "))).toEqual(reader === "antlr"
      ? ["car.h:6 -> Vehicle.Vehicle@car.h:2", "car.h:8 -> Car.Car@car.h:5"]
      : ["car.h:6 -> Vehicle@car.h:1", "car.h:8 -> Car@car.h:4"]);
  });
});

/** A `using` of several names (C++17) is one the grammar does not read, so such a file is the patterns'. */
describe("a bare C++ call of a name a using-declaration brings in beside another", () => {
  it("is the free function in the body, on whatever place of the list the name stands", () => {
    expect(linksOf("regex", {
      "car.h": `inline int shift(int gear) { return -gear; }
struct Car {
  int shift(int gear) { return gear; }
  int start(int gear) { using std::move, garage::shift; return shift(gear); }
  int stop(int gear) {
    using garage::shift, std::move;
    return shift(gear);
  }
  int roll(int gear) { using std::move, std::swap; return shift(gear); }
};
`,
    })).toEqual(["car.h:4 -> shift@car.h:1", "car.h:7 -> shift@car.h:1", "car.h:9 -> Car.shift@car.h:3"]);
  });
});

describe("a bare C++ call that writes the template arguments of its own class's member", () => {
  it("is the specialization of them defined outside the class, else the member", () => {
    expect(linksOf("antlr", {
      "garage.h": `#pragma once
class Garage {
 public:
  template <typename T>
  T park() const { return T(); }
  const char* label() const;
  int rows() const;
  bool open() const;
};
`,
      "garage.cc": `#include "garage.h"
template <>
int Garage::park<int>() const { return 3; }
template <>
const char* Garage::park<const char*>() const { return "bay"; }
const char* Garage::label() const { return park<const char*>(); }
int Garage::rows() const { return park<int>(); }
bool Garage::open() const { return park<bool>(); }
`,
    })).toEqual(["garage.cc:6 -> park@garage.cc:5", "garage.cc:7 -> park@garage.cc:3", "garage.cc:8 -> Garage.park@garage.h:5"]);
  });
});

/** What runs is the specialization the arguments deduce, though the call writes none (real-repo FP: `Push(count >= 2)`). */
describe("a bare C++ call whose arguments deduce a specialization of its own class's member", () => {
  const garage = (calls: string) => ({
    "garage.cc": `struct Ticket {};
struct Garage {
  template <class T> int park(T bay) { return 0; }
  template <class T> int wash(T bay, int by) { return 0; }
  template <class T> int lock(T bay) { return 0; }
  int wash(int bay, int by) { return by; }
  int open(const char* name, Ticket ticket, Unseen* other);
};
template <> int Garage::park<int>(int bay) { return 1; }
template <> int Garage::park<const char*>(const char* bay) { return 2; }
template <> int Garage::park<Ticket>(Ticket bay) { return 3; }
template <> int Garage::wash<int>(int bay, int by) { return 4; }
template <> int Garage::lock<bool>(bool bay) { return 5; }
int Garage::open(const char* name, Ticket ticket, Unseen* other) { return ${calls}; }
`,
  });
  it.each([
    ["the specialization of a literal's type", "park(3)", "park@garage.cc:9"],
    ["the specialization of a parameter's type, a pointer's its own", "park(name)", "park@garage.cc:10"],
    ["the specialization of a class", "park(ticket)", "park@garage.cc:11"],
    ["the specialization of a condition's type", "lock(name == nullptr)", "lock@garage.cc:13"],
    ["the member where a condition only chooses what is passed", "park(name == nullptr ? 'a' : 'b')", "Garage.park@garage.cc:3"],
    ["the member where no specialization has the type", "park(true)", "Garage.park@garage.cc:3"],
    ["the overload that is no template before the specialization of its types", "wash(3, 4)", "Garage.wash@garage.cc:6"],
  ])("is %s", (_, calls, target) => {
    expect(linksOf("antlr", garage(calls))).toEqual([`garage.cc:14 -> ${target}`]);
  });

  const linkOf = (reader: Reader, files: Record<string, string>, name: string) => {
    const link = buildSymbolLinks(Object.entries(files).map(([rel, src]) => readers[reader](src, rel))).find((l) => l.callName === name)!;
    return [link.targetSymbol, link.targetLine, link.confidence];
  };
  it.each([
    ["the member where an argument's type is not known", "park(other->bay())", ["Garage.park", 3, "INFERRED"]],
    ["the specialization of `bool` where a condition is passed, whose operator may be a class's", "lock(name == nullptr)", ["lock", 13, "INFERRED"]],
    ["the member where a condition is passed and none is on `bool`", "park(name == nullptr)", ["Garage.park", 3, "INFERRED"]],
  ])("is, marked a guess, %s", (_, calls, target) => {
    expect(linkOf("antlr", garage(calls), calls.split("(")[0]!)).toEqual(target);
  });

  /** The patterns read no argument's type, so a specialization may always be what runs (a file with one statement no grammar reads). */
  it("is the member, marked a guess, in a file the patterns read", () => {
    expect(linkOf("regex", garage("park(name)"), "park")).toEqual(["Garage.park", 3, "INFERRED"]);
  });

  it.each(both)("reads the path the specialization's name is written through, which its class is (%s)", (reader) => {
    const a = readers[reader](`template <> int league::Garage<int>::park<int>(int bay) { return 1; }
template <> int park<int>(int bay) { return 2; }
template <> Row<int> Garage::park<Pair<int, Ticket*>, 3>(Row<int> rows) { return rows; }
int Garage::open() { return 3; }
template <class T> Row<T> Garage::list(Row<T> rows) { return rows; }
`, "garage.cc");
    const all = [...a.functions, ...a.classes.flatMap((c) => c.methods)].sort((x, y) => x.line - y.line);
    expect(all.map((f) => [f.name, f.specializedOn, f.specializedIn])).toEqual([
      ["park", ["int"], "league::Garage"], ["park", ["int"], undefined], ["park", ["Pair<int, Ticket*>", "3"], "Garage"], ["open", undefined, undefined], ["list", undefined, undefined],
    ]);
  });

  it("is no specialization of another class's member, nor of a free template", () => {
    expect(linksOf("antlr", {
      "garage.cc": `template <class T> int park(T bay) { return 0; }
struct Depot { template <class T> int park(T bay) { return 0; } };
struct Garage {
  template <class T> int park(T bay) { return 0; }
  int open() { return park(3); }
};
template <> int park<int>(int bay) { return 1; }
template <> int Depot::park<int>(int bay) { return 2; }
`,
    })).toEqual(["garage.cc:5 -> Garage.park@garage.cc:4"]);
  });
});

/** The base's last name is not the base (real-repo shape: a class over a library's `exception` beside the project's own). */
describe.each(both)("a bare C++ call in a class whose base shares its name with a class of the project (%s)", (reader) => {
  const rig = (ns: string) => `#pragma once
namespace ${ns} {
struct Rig { int load(int bay) { return bay; } };
}
`;
  const lorry = (head: string, include = "") => `${include}static int load(int bay) { return -bay; }
struct Lorry : ${head} { int go() { return load(3); } };
`;
  it.each([
    ["a library's, by its path", { "pitch/rig.h": rig("pitch"), "lorry.cc": lorry("vendor::Rig") }],
    ["a library's, beside an included namesake", { "pitch/rig.h": rig("pitch"), "lorry.cc": lorry("vendor::Rig", '#include "pitch/rig.h"\n') }],
    ["the standard library's", { "pitch/rig.h": rig("pitch").replace("Rig", "exception"), "lorry.cc": lorry("public std::exception") }],
    ["written bare, the namesake in a header no file includes with it", { "pitch/rig.h": rig("pitch"), "lorry.cc": lorry("Rig", "#include <vendor/crane.h>\n") }],
  ])("stays the free function: %s", (_, files) => {
    const at = files["lorry.cc"]!.startsWith("#") ? 2 : 1;
    expect(linksOf(reader, files as unknown as Record<string, string>)).toEqual([`lorry.cc:${at + 1} -> load@lorry.cc:${at}`]);
  });

  it.each([
    ["included, by its path", { "pitch/rig.h": rig("pitch"), "lorry.cc": lorry("pitch::Rig", '#include "pitch/rig.h"\n') }, "lorry.cc:3"],
    ["included, through a namespace alias", { "pitch/rig.h": rig("pitch"), "lorry.cc": lorry("yard::Rig", '#include "pitch/rig.h"\nnamespace yard = pitch;\n') }, "lorry.cc:4"],
    ["included before it by another file", { "rig.h": rig("pitch"), "lorry.h": lorry("pitch::Rig"), "main.cc": '#include "rig.h"\n#include "lorry.h"\n' }, "lorry.h:2"],
    ["included by a path no file has", { "src/pitch/rig.h": rig("pitch"), "lorry.cc": lorry("pitch::Rig", "#include <league/rig.h>\n") }, "lorry.cc:3"],
  ])("is the member of the base %s", (_, files, at) => {
    const base = Object.keys(files)[0]!;
    expect(linksOf(reader, files as unknown as Record<string, string>)).toEqual([`${at} -> Rig.load@${base}:3`]);
  });
});

describe("a bare C++ call no own overload takes, beside one a using-declaration brings in", () => {
  it("is the base's member; one an own overload may take stays its", () => {
    expect(linksOf("antlr", {
      "truck.cc": `static int load(int bay) { return -bay; }
struct Lorry {
  int load(int bay) { return bay; }
};
struct Truck : Lorry {
  using Lorry::load;
  int load(int bay, int by) { return by; }
  int go() { return load(3); }
  int run() { return load(3, 4); }
};
`,
    })).toEqual(["truck.cc:8 -> Lorry.load@truck.cc:3", "truck.cc:9 -> Truck.load@truck.cc:7"]);
  });
});

describe("a bare C++ call in a class nested in one with a static member of the name", () => {
  it("is that member, not the free function; a member that needs an object says nothing", () => {
    expect(linksOf("antlr", {
      "car.cc": `static int shift(int gear) { return -gear; }
static int wash(int by) { return -by; }
struct Car {
  static int shift(int gear) { return gear; }
  int wash(int by) { return by; }
  struct Inner {
    int go(int gear) { return shift(gear); }
    int clean(int by) { return wash(by); }
    int global(int gear) { return ::shift(gear); }
    struct Bolt;
  };
};
struct Car::Inner::Bolt { int turn(int gear) { return shift(gear); } };
`,
    })).toEqual(["car.cc:13 -> Car.shift@car.cc:4", "car.cc:7 -> Car.shift@car.cc:4", "car.cc:8 -> wash@car.cc:2", "car.cc:9 -> shift@car.cc:1"]);
  });
});
