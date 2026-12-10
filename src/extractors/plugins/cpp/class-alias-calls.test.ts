/**
 * E-651: `using Base = Engine<T>;` in a class, then `: Base(args)` in its constructor, constructs the engine; a namesake
 * `Base` another header declares is not it. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const GARAGE = `#pragma once
#include "node.h"
template <typename T>
struct Engine {
  Engine(int bytes, int count) {}
};
template <typename T>
struct SparkEngine : public Engine<T> {
  using Base = Engine<T>;
  SparkEngine(int bytes, int count) : Base(bytes, count) {}
};
`;
const BAG = `#pragma once
#include "node.h"
template <typename Alloc>
struct Bag {
  using allocator_type = Alloc;
  Bag(const Alloc& alloc) : gear_(allocator_type(alloc)) {}
};
`;
const NODE = `#pragma once
struct Base { static void clear(); };
struct Node { void reset() { Base::clear(); } };
struct Alloc { Alloc(int) {} };
`;

describe("C++ class-scope alias construction (E-651)", () => {
  it("links the aliased class's constructor, never a namesake of the alias", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": GARAGE, "node.h": NODE });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "garage.h" && /Engine|Base/.test(l.callName));
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual(["Engine -> garage.h:Engine.Engine"]);
    } finally {
      await scan.done();
    }
  });

  it("leaves an alias of a template parameter alone: it is no class of the project", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bag.h": BAG, "node.h": NODE });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "bag.h");
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}`)).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("follows an alias of a class in the league namespace, and leaves a standard library head alone", async () => {
    const qualified = GARAGE.replace("using Base = Engine<T>;", "using Base = league::Engine<T>;");
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": qualified.replace("template <typename T>\nstruct Engine", "namespace league {\ntemplate <typename T>\nstruct Engine").replace("template <typename T>\nstruct SparkEngine", "}\ntemplate <typename T>\nstruct SparkEngine"), "node.h": NODE });
    const library = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": GARAGE.replace("using Base = Engine<T>;", "using Base = std::vector<T>;"), "node.h": NODE });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "garage.h" && /Engine|Base/.test(l.callName));
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual(["Engine -> garage.h:Engine.Engine"]);
      const std = (library.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "garage.h" && /Engine|Base|vector/.test(l.callName));
      expect(std.map((l) => l.callName)).not.toContain("vector");
    } finally {
      await scan.done();
      await library.done();
    }
  });
});

const SQUAD = `#pragma once
#include "node.h"
namespace league {
namespace internal {
template <class Policy>
class raw_squad {
 public:
  void swap(raw_squad& other) noexcept {}
  static void clear() {}
};
}  // namespace internal
template <class Key>
class squad_map : public internal::raw_squad<Key> {
  using Base = typename squad_map::raw_squad;
 public:
  void swap(squad_map& other) noexcept { Base::swap(other); }
  void reset() { Base::clear(); }
};
template <class T>
class Bench {
 public:
  void swap(Bench& other) {}
};
template <class T>
class Reserves : public Bench<T> {
  using Base = league::Bench<T>;
 public:
  void swap(Reserves& other) { Base::swap(other); }
};
template <class A, class B>
class Kit {
 public:
  static int fit() { return 1; }
  template <int N>
  class Spare {
   public:
    static int fit() { return N; }
  };
};
class Locker {
  using Fitted = Kit<int, char>::Spare<1>;
 public:
  int size() const { return Fitted::fit(); }
};
}  // namespace league
`;

describe("C++ member calls through a class-scope alias", () => {
  it("links the aliased class's member, the injected base name and a nested class of an instantiation included, never a namesake class Base (real-repo FP)", async () => {
    const node = NODE.replace("static void clear();", "static void clear();\n  static void swap(int other) {}");
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "squad.h": SQUAD, "node.h": node });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "squad.h");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort()).toEqual([
        "Locker.size Spare.fit -> squad.h:Kit.Spare.fit",
        "Reserves.swap Bench.swap -> squad.h:Bench.swap",
        "squad_map.reset raw_squad.clear -> squad.h:raw_squad.clear",
        "squad_map.swap raw_squad.swap -> squad.h:raw_squad.swap",
      ]);
    } finally {
      await scan.done();
    }
  });
});

const BENCH = `#pragma once
namespace league {
template <class T>
class Bench {
 public:
  void swap(Bench& o) {}
  void rotate() {}
};
}  // namespace league
`;
const RESERVES = `#pragma once
#include "bench.h"
#include "kit_bench.h"
namespace club {
template <class T>
class Reserves : public kit::Bench<T> {
  using Base = kit::Bench<T>;
 public:
  void swap(Reserves& o) { Base::swap(o); }
  void spin() { Base::rotate(); }
  void tidy() { kit::Bench<T>::rotate(); }
};
}  // namespace club
`;

describe("C++ member calls through a path to a namespace the project does not declare", () => {
  it("links no namesake class of another namespace, through an alias or written out", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bench.h": BENCH, "reserves.h": RESERVES });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "reserves.h");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("links no namesake through a namespace the project only forward-declares a class in", async () => {
    // The foreign header is never part of the scan: only a forward declaration of its class is.
    const fwd = "#pragma once\nnamespace kit {\ntemplate <class T> class Bench;\n}\n";
    const reserves = RESERVES.replace("kit_bench.h", "kit_fwd.h");
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bench.h": BENCH, "kit_fwd.h": fwd, "reserves.h": reserves });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "reserves.h");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("links no namesake through nested or one-line namespaces that only forward-declare it", async () => {
    const header = "#pragma once\nnamespace league {\nclass Bench {\n public:\n  static void swap(int n);\n  static void rotate();\n};\n}  // namespace league\n";
    const body = "#include \"bench.h\"\nnamespace league {\nvoid Bench::swap(int n) {}\nvoid Bench::rotate() {}\n}  // namespace league\n";
    const fwd = "#pragma once\nnamespace motors { namespace parts {\nclass Bench;\n} }\nnamespace kit { class Bench; struct Locker; }\n";
    const spin = "#include \"fwd.h\"\nvoid spin() {\n  kit::Bench::swap(1);\n  motors::parts::Bench::rotate();\n}\n";
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bench.h": header, "bench.cpp": body, "fwd.h": fwd, "spin.cpp": spin });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "spin.cpp");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("still links a project class its own namespace forward-declares in one header and defines in another", async () => {
    const fwd = "#pragma once\nnamespace league { namespace pitch {\nclass Bench;\n} }\n";
    const header = "#pragma once\n#include \"fwd.h\"\nnamespace league { namespace pitch {\nclass Bench {\n public:\n  static void swap(int n);\n};\n} }\n";
    const body = "#include \"bench.h\"\nnamespace league { namespace pitch {\nvoid Bench::swap(int n) {}\n} }\n";
    const coach = "#include \"fwd.h\"\n#include \"bench.h\"\nvoid plan() { league::pitch::Bench::swap(1); }\nnamespace league {\nvoid drill() { pitch::Bench::swap(2); }\n}\n";
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "fwd.h": fwd, "bench.h": header, "bench.cpp": body, "coach.cpp": coach });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "coach.cpp");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort()).toEqual([
        "drill Bench.swap -> bench.cpp:Bench.swap",
        "plan Bench.swap -> bench.cpp:Bench.swap",
      ]);
    } finally {
      await scan.done();
    }
  });

  it("still links the class when the path names its namespace", async () => {
    const own = RESERVES.replace(/kit::Bench/g, "league::Bench");
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bench.h": BENCH, "reserves.h": own });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "reserves.h");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort()).toEqual([
        "Reserves.spin Bench.rotate -> bench.h:Bench.rotate",
        "Reserves.swap Bench.swap -> bench.h:Bench.swap",
        "Reserves.tidy Bench.rotate -> bench.h:Bench.rotate",
      ]);
    } finally {
      await scan.done();
    }
  });

  it("reads a namespace alias in front of the path as the namespace it names (real-repo FP)", async () => {
    // The class is split over a header and its body file, both in `league::squad_internal`.
    const header = "#pragma once\nnamespace league {\nnamespace squad_internal {\nclass Coach {\n public:\n  static int rotate(int n);\n};\n}  // namespace squad_internal\n}  // namespace league\n";
    const body = "#include \"coach.h\"\nnamespace league {\nnamespace squad_internal {\nint Coach::rotate(int n) { return n; }\n}  // namespace squad_internal\n}  // namespace league\n";
    const drill = `#include "coach.h"
namespace {
namespace squad = league::squad_internal;
int drill() {
  return squad::Coach::rotate(2);
}
}  // namespace
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "coach.h": header, "coach.cpp": body, "drill.cpp": drill });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "drill.cpp");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual(["drill Coach.rotate -> coach.cpp:Coach.rotate"]);
    } finally {
      await scan.done();
    }
  });

  it("reads a namespace the files open in a one-line nested head as the project's own", async () => {
    // Every file opens `league::pitch` as `namespace league { namespace pitch {` on one line.
    const header = "#pragma once\nnamespace league { namespace pitch {\nclass Bench {\n public:\n  static void swap(int n);\n  static void rotate();\n};\n} }\n";
    const body = "#include \"bench.h\"\nnamespace league { namespace pitch {\nvoid Bench::swap(int n) {}\nvoid Bench::rotate() {}\n} }\n";
    const coach = "#include \"bench.h\"\nnamespace league {\nvoid plan() { pitch::Bench::swap(1); }\n}\n";
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bench.h": header, "bench.cpp": body, "coach.cpp": coach });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "coach.cpp");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual(["plan Bench.swap -> bench.cpp:Bench.swap"]);
    } finally {
      await scan.done();
    }
  });

  it("reads a namespace that only re-exports a project class as the project's own", async () => {
    const garage = "#pragma once\nnamespace motors {\nclass Car {\n public:\n  static Car build(int n);\n  static void park();\n};\n}  // namespace motors\n";
    const body = "#include \"garage.h\"\nnamespace motors {\nCar Car::build(int n) { return Car(); }\nvoid Car::park() {}\n}  // namespace motors\n";
    const depot = "#include \"kit.h\"\nvoid depot() { kit::Car::build(2); }\n";
    for (const kit of ["#pragma once\n#include \"garage.h\"\nnamespace kit { using motors::Car; }\n", "#pragma once\n#include \"garage.h\"\nnamespace kit { using Car = motors::Car; }\n"]) {
      const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": garage, "garage.cpp": body, "kit.h": kit, "depot.cpp": depot });
      try {
        const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "depot.cpp");
        expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`), kit).toEqual(["depot Car.build -> garage.cpp:Car.build"]);
      } finally {
        await scan.done();
      }
    }
  });
});
