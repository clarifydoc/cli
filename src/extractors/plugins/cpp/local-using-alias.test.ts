import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const readers = {
  antlr: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" }),
  regex: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" }),
};

const linksOf = (read: (src: string, rel: string) => FileAnalysis, files: Record<string, string>) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)))
    .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)
    .sort();

const header = `#pragma once
namespace league {
class Squad { public: void insert(int a) { count = a; } int count; };
}
`;

describe.each(Object.entries(readers))("C++ block-local using alias (%s)", (_n, read) => {
  it("a block-local `using Squad = std::set<int>` is no namespace member", () => {
    const links = linksOf(read, {
      "src/squad.h": header,
      "src/use.cpp": `#include "squad.h"
namespace league {
void f() {
  using Squad = std::set<int>;
  Squad s;
  s.insert(1);
}
}
`,
    });
    expect(links.filter((l) => l.includes("Squad.insert") || l.includes("insert"))).toEqual([]);
  });

  it("a block-local typedef is no namespace member either", () => {
    const links = linksOf(read, {
      "src/squad.h": header,
      "src/use.cpp": `#include "squad.h"
namespace league {
void f() {
  typedef std::set<int> Squad;
  Squad s;
  s.insert(1);
}
}
`,
    });
    expect(links.filter((l) => l.includes("insert"))).toEqual([]);
  });

  it("without the alias, `Squad s;` links to league::Squad", () => {
    const links = linksOf(read, {
      "src/squad.h": header,
      "src/use.cpp": `#include "squad.h"
namespace league {
void f() {
  Squad s;
  s.insert(1);
}
}
`,
    });
    expect(links.filter((l) => l.includes("insert")).length).toBe(1);
  });

  const registry = `#pragma once
class Registry {
 public:
  void set(int* ptr) { p = ptr; }
  int* p;
};
inline void set(int n) { n++; }
`;
  it("a call of a block-local alias name (a construction) links to no member or function of that name", () => {
    const links = linksOf(read, {
      "src/registry.h": registry,
      "src/use.cpp": `#include "registry.h"
void f() {
  using set = std::set<int>;
  auto a = set(1, 2);
  auto b = set{1};
}
`,
    });
    expect(links.filter((l) => l.includes(" set ->"))).toEqual([]);
  });

  it("a block-local typedef alias name called as a construction links nowhere", () => {
    const links = linksOf(read, {
      "src/registry.h": registry,
      "src/use.cpp": `#include "registry.h"
void f() {
  typedef std::set<int> set;
  auto a = set(1, 2);
}
`,
    });
    expect(links.filter((l) => l.includes(" set ->"))).toEqual([]);
  });

  it("decoy: the same call without the alias keeps its link", () => {
    const links = linksOf(read, {
      "src/registry.h": registry,
      "src/use.cpp": `#include "registry.h"
void f() {
  set(1);
}
`,
    });
    expect(links.filter((l) => l.includes(" set ->")).length).toBe(1);
  });

  const setLinks = (use: string) => linksOf(read, { "src/registry.h": `#pragma once
inline void set(int n) { n++; }
`, "src/use.cpp": `#include "registry.h"\n${use}` }).filter((l) => l.includes(" set ->"));

  it("a namespace-level alias and typedef do not stop the link", () => {
    expect(setLinks("using set = std::set<int>;\nvoid f() { set(1); }\n").length).toBe(1);
    expect(setLinks("typedef std::set<int> set;\nvoid f() { set(1); }\n").length).toBe(1);
  });

  it("a class-member alias, in a class or in a local class, does not bind the function's call", () => {
    expect(setLinks("struct K { using set = int; };\nvoid f() { set(1); }\n").length).toBe(1);
    expect(setLinks("void f() { struct L { using set = int; }; set(1); }\n").length).toBe(1);
  });

  it("a call after the alias's block keeps its link", () => {
    expect(setLinks("void f() {\n  {\n    using set = std::set<int>;\n    set(1, 2);\n  }\n  set(3);\n}\n").length).toBe(1);
  });

  it("a function-pointer typedef in a block binds its name", () => {
    expect(setLinks("void f() {\n  typedef void (*set)(int);\n  set(1);\n}\n")).toEqual([]);
  });

  it("a typedef split over two lines binds its name in both readers", () => {
    expect(setLinks("void f() {\n  typedef std::set<int>\n      set;\n  set(1);\n}\n")).toEqual([]);
    expect(setLinks("void f() {\n  typedef std::set<int>\n      sets;\n  set(1);\n}\n").length).toBe(1);
  });

  it("a function records a typedef split over two lines at its first line", () => {
    const fn = read("void run() {\n  typedef Boot*\n      Shelf;\n  Shelf s;\n}\n", "src/run.cpp").functions.find((f) => f.name === "run");
    expect(fn?.localAliases).toEqual([{ name: "Shelf", type: "Boot", line: 2 }]);
  });

  const typesOf = (src: string) => Object.fromEntries((read(src, "src/run.cpp").functions.find((f) => f.name === "run")?.localTypes ?? []).map((l) => [l.name, l.type]));

  it("a local alias types only an unqualified written name", () => {
    const types = typesOf(`void run() {
  using value_type = range_value_t<T>;
  value_type first;
  typename std::iterator_traits<T>::value_type fourth;
  Garage<T>::value_type fifth;
}
`);
    expect(types.first).toBe("range_value_t<T>");
    expect(types.fourth).not.toBe("range_value_t<T>");
    expect(types.fifth).not.toBe("range_value_t<T>");
  });

  it("a function records the aliases its body declares", () => {
    const fns = read("using Pit = Car;\nvoid run(Car c) {\n  using Ride = Car;\n  typedef Boot* Shelf;\n  Ride r;\n}\nvoid idle() { }\n", "src/run.cpp").functions;
    expect(fns.find((f) => f.name === "run")?.localAliases).toEqual([{ name: "Ride", type: "Car", line: 3 }, { name: "Shelf", type: "Boot", line: 4 }]);
    expect(fns.find((f) => f.name === "idle")?.localAliases).toBeUndefined();
  });
});

describe.each(Object.entries(readers))("C++ type macros (%s)", (_n, read) => {
  it("a file-level #define whose body is a type is an alias; a macro renaming a function or a constant, and every other macro, are not", () => {
    const aliases = read("#define BOOTPTR Boot*\n#define KIT const Boot&\n#define PTR(T) T*\n#define LACES 4\n#define kick_off _kick_off64\n#define TOP_SPEED MAX_SPEED\n#define MUTABLE const\n#define BOOL int\n#define BYTE unsigned char\n#define SQUAD std::vector<Boot>\n#define SPEED (1 + 2)\nnamespace pit {\n#define PITPTR Car*\n}\nvoid f() {\n#define SHOE Boot*\n}\n", "src/a.h").typeAliases ?? [];
    expect(aliases.map((a) => `${a.name}=${a.type}`)).toEqual(["BOOTPTR=Boot", "KIT=Boot", "BOOL=int", "BYTE=unsigned char", "SQUAD=std::vector<Boot>", "PITPTR=Car"]);
  });
});
