import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

/** A file as the parse reads it, marked so (`frontEnd`), or as the patterns do. */
const antlr = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root", frontEnd: { parser: "antlr", grammar: "cpp" } });
const regex = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" });

/** The links of `files`, as `sourceLine -> targetSymbol@targetFile:targetLine`; a guess ends in ` ~`. */
const linksOf = (files: Record<string, string>, read = antlr) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)), undefined)
    .filter((l) => !l.navigational && l.relation !== "reference" && l.strategy !== "value-flow")
    .map((l) => `${l.sourceFile}:${l.sourceLine} -> ${l.targetSymbol.replace(/\(.*/, "")}@${l.targetFile}:${l.targetLine}`)
    .sort();

const garageHeader = `#pragma once
namespace garage {
int load(int bay, int* weight);
}
`;
const garageBody = `#include "garage.h"
namespace garage {
int load(int bay, int* weight) { return bay; }
}
`;

/** A bare name outside a class never means the class's member (real-repo FP: a tool's free function beside a parser's member). */
describe("a bare C++ call beside another class's member of the name", () => {
  it("goes on to the included header, whatever the count, from free functions and other classes", () => {
    expect(linksOf({
      "garage.h": garageHeader,
      "garage.cc": garageBody,
      "bay.cc": `#include "garage.h"
using namespace garage;
struct Lorry {
  int load(int bay) { return bay; }
  int inside(int bay) { return load(bay); }
};
struct Van {
  int run(int bay) { int w = 0; return load(bay, &w); }
  int out(int bay);
};
int Van::out(int bay) { int w = 0; return load(bay, &w); }
static int open(int bay) {
  int w = 0;
  return load(bay, &w);
}
static int same(int bay) { return load(bay); }
`,
    })).toEqual([
      "bay.cc:11 -> load@garage.cc:3",
      "bay.cc:14 -> load@garage.cc:3",
      "bay.cc:16 -> load@garage.cc:3",
      "bay.cc:5 -> Lorry.load@bay.cc:4",
      "bay.cc:8 -> load@garage.cc:3",
    ]);
  });

  it("goes on to the included header where several classes of the file declare the name", () => {
    expect(linksOf({
      "garage.h": garageHeader,
      "garage.cc": garageBody,
      "bay.cc": `#include "garage.h"
using namespace garage;
struct Lorry { int load(int bay) { return bay; } };
struct Van { int load(int bay) { return bay; } };
static int open(int bay) { int w = 0; return load(bay, &w); }
`,
    })).toEqual(["bay.cc:5 -> load@garage.cc:3"]);
  });

  it("links nothing where no header declares the name, and where it is a field of the caller's class", () => {
    expect(linksOf({
      "garage.h": garageHeader,
      "garage.cc": garageBody,
      "bay.cc": `#include "garage.h"
#include <functional>
struct Lorry { int load(int bay) { return bay; } int park(int bay) { return bay; } };
struct Van {
  std::function<int(int, int*)> load;
  explicit Van(int bay) : load(nullptr) {}
  int run(int bay) { return load(bay, nullptr); }
};
static int open(int bay) { return park(bay); }
`,
    })).toEqual([]);
  });

  it("keeps the member of the caller's own class, its base and the class around it", () => {
    expect(linksOf({
      "bay.cc": `struct Lorry {
  int load(int bay) { return bay; }
  static int tow(int bay) { return bay; }
  struct Crane {
    int lift(int bay) { return tow(bay); }
  };
};
struct Trailer : public Lorry {
  int haul(int bay) { return load(bay); }
};
`,
    })).toEqual(["bay.cc:5 -> Lorry.tow@bay.cc:3", "bay.cc:9 -> Lorry.load@bay.cc:2"]);
  });

  it("keeps the member of the class around a nested one defined outside it, and of that class's base", () => {
    expect(linksOf({
      "bay.cc": `struct Truck { static int tow(int bay) { return bay; } };
struct Lorry : Truck {
  static int load(int bay) { return bay; }
  struct Crane { struct Hook; int lift(int bay); };
};
struct Lorry::Crane::Hook { int grab(int bay) { return tow(bay) + load(bay); } };
int Lorry::Crane::lift(int bay) { return load(bay); }
int haul(int bay) { return load(bay); }
`,
    })).toEqual(["bay.cc:6 -> Lorry.load@bay.cc:3", "bay.cc:6 -> Truck.tow@bay.cc:1", "bay.cc:7 -> Lorry.load@bay.cc:3"]);
  });

  it("keeps a friend defined in the class, which the argument's class brings in", () => {
    expect(linksOf({
      "bay.cc": `struct Lorry {
  friend int load(Lorry& lorry, int bay) { return bay; }
};
static int open(Lorry& lorry) { return load(lorry, 2); }
`,
    })).toEqual(["bay.cc:4 -> Lorry.load@bay.cc:2"]);
  });

  describe("keeps the guess where the caller's class or the receiver is not known", () => {
    const lorry = `#include "garage.h"
struct Lorry { int load(int bay) { return bay; } };
`;
    const linkOf = (caller: string, read = antlr) => linksOf({ "garage.h": garageHeader, "garage.cc": garageBody, "bay.cc": lorry + caller }, read);
    const guess = ["bay.cc:3 -> Lorry.load@bay.cc:2"];
    it.each([
      ["an element's member", "static int open(Lorry** all) { return all[0]->load(3); }\n"],
      ["a body a macro call heads", "KICKOFF(first) { load(3); }\n"],
      ["a member's specialization defined outside the class", "template <> int Van::run<2>() { return load(3); }\n"],
      ["a class over its own template parameter", "template <class T> struct Shed : T { int go() { return load(3); } };\n"],
      ["a class over a base the project does not declare", "struct Shed : public library::Rack { int go() { return load(3); } };\n"],
      ["a class whose own head no file states", "int Truck::go() { return load(3); }\n"],
      ["a class under a constraint on the head's line", "template <class T> requires (sizeof(T) > 4) class Car : public Lorry { public: int go() { return load(3); } };\n"],
      ["a head with a semicolon in its comment", "class Car /* a; b */ : public Lorry { public: int go() { return load(3); } };\n"],
      ["a base whose own head is not read whole", "struct Mid /* a; b */ : Lorry {}; struct Car : Mid { int go() { return load(3); } };\n"],
      ["a class nested on its owner's line", "struct Outer { struct Leaf : Lorry { int go() { return load(3); } }; };\n"],
      ["a class without a name", "struct : Lorry { int go() { return load(3); } } car;\n"],
      ["a typedef's class", "typedef struct Tag : Lorry { int go() { return load(3); } } Car;\n"],
    ])("%s", (_, caller) => {
      expect(linkOf(caller)).toEqual(guess);
    });
    it("a class over an alias of its base, whatever other class has the alias's name", () => {
      const files = {
        "other.h": "namespace pitch { class Base { public: int kick(); }; }\n",
        "lorry.h": `class Lorry { public: int load(int bay) { return bay; } };
class Big : public Lorry { };
using Base = Big;
class Bus : public Base { public: int go() { return load(3); } };
`,
      };
      expect(linksOf(files)).toEqual(["lorry.h:4 -> Lorry.load@lorry.h:1"]);
    });
    it("a count a macro's commas hide", () => {
      expect(linksOf({ "bay.cc": `#define PAIR 1, 2
struct Lorry { int tow(int bay, int by) { return bay; } };
KICKOFF(first) { tow(PAIR); }
` })).toEqual(["bay.cc:3 -> Lorry.tow@bay.cc:2"]);
    });
    it.each([
      ["a macro stands for the parameters", "#define SPOT int bay, int by\n", "int load(SPOT) { return bay; }", "load(1, 2)"],
      ["a header's macro stands for the parameters", "", "int load(MOCK_ARGS) { return 1; }", "load(1, 2)"],
      ["a macro stands beside a parameter", "", "int load(int bay, SOURCE_LINE_DEFAULT) { return bay; }", "load(1)"],
      ["a macro may give a parameter its default", "", "int load(int bay, int line OPT(0)) { return bay; }", "load(1)"],
      ["a condition cuts the parameters", "", "int load(int bay\n#ifdef WHEELS\n, int wheels\n#endif\n) { return bay; }", "load(1)"],
      ["a comment in the parameters holds a comma", "", "int load(int bay /* row, column */) { return bay; }", "load(1)"],
      ["an argument is a macro call that passes two", "#define PAIR(x) x, 2\n", "int load(int bay, int by) { return by; }", "load(PAIR(1))"],
      ["an argument is a macro of two values written over two lines", "#define PAIR \\\n  1, 2\n", "int load(int bay, int by) { return by; }", "load(PAIR)"],
      ["an argument on a later line is such a macro call", "#define PAIR(x) x, 2\n", "int load(int bay, int by) { return by; }", "load(\n    PAIR(1))"],
    ])("a count nothing states: %s", (_, macros, member, call) => {
      const head = `${macros}struct Lorry { ${member} };\n`;
      const at = head.split("\n").length;
      expect(linksOf({ "bay.cc": `${head}KICKOFF(first) { ${call}; }\n` }).filter((l) => l.includes("Lorry"))).toEqual([`bay.cc:${at} -> Lorry.load@bay.cc:${macros.split("\n").length}`]);
    });
    it.each([
      ["a parameter whose type is capitals", "int load(SIZE bay, const LONG) { return bay; }", "load(1)"],
      ["an open list, which takes any more but no fewer", "int load(int bay, int by, ...) { return by; }", "load(1)"],
      ["no parameters, written `void`", "int load(void) { return 1; }", "load(1)"],
      ["a macro call around the call, not in it", "int load(int bay, int by) { return by; }", "PAIR(load(1))"],
      ["a macro call in a list of its own", "int load(int bay, int by) { return by; }", "load(wrap(PAIR(1)))"],
    ])("and none where the count is stated: %s", (_, member, call) => {
      const links = linksOf({ "bay.cc": `#define PAIR(x) x, 2\nstruct Lorry { ${member} };\nKICKOFF(first) { ${call}; }\n` });
      expect(links.filter((l) => l.includes("Lorry"))).toEqual([]);
    });
    it("a file the patterns read", () => {
      expect(linkOf("static int open(int bay) { return load(bay); }\n", regex)).toEqual(guess);
    });
  });

  it("refuses the member the exact count does not fit even there, a declaration's default counted", () => {
    const files = (caller: string) => ({
      "garage.h": garageHeader,
      "garage.cc": garageBody,
      "lorry.h": "#pragma once\nclass Lorry {\n public:\n  int load(int bay);\n  int tow(int bay, int speed = 1);\n  int wash(int bay, ...);\n};\n",
      "bay.cc": `#include "garage.h"
#include "lorry.h"
int Lorry::load(int bay) { return bay; }
int Lorry::tow(int bay, int speed) { return bay; }
int Lorry::wash(int bay, ...) { return bay; }
${caller}`,
    });
    expect(linksOf(files("KICKOFF(first) { garage_run(); load(3, nullptr); }\n"))).toEqual(["bay.cc:6 -> load@garage.cc:3"]);
    expect(linksOf(files("KICKOFF(first) { tow(3); }\n"))).toEqual(["bay.cc:6 -> Lorry.tow@bay.cc:4"]);
    expect(linksOf(files("KICKOFF(first) { wash(3, 4, 5); }\n"))).toEqual(["bay.cc:6 -> Lorry.wash@bay.cc:5"]);
  });
});

/** `std::fill` under a `using namespace std` is no function of the project (the member refused, the next step guessed it). */
describe("a bare C++ call past another class's member, to a function of an included header", () => {
  const files = (call: string) => ({
    "garage.h": "#pragma once\nvoid load(int bay, int by = 1);\nvoid tow(int bay, ...);\n",
    "garage.cc": '#include "garage.h"\nvoid load(int bay, int by) { }\nvoid tow(int bay, ...) { }\n',
    "bay.cc": `#include "garage.h"
using namespace std;
struct Lorry { int load(int bay) { return bay; } int tow() { return 1; } };
struct Van { int load(int bay) { return bay; } int tow() { return 1; } };
static void open(int* a, int* b) { ${call}; }
`,
  });
  it("links nothing where it passes more than the function takes", () => {
    expect(linksOf(files("load(a, b, 0)"))).toEqual([]);
  });
  it("links the function where a default or its open list takes the count", () => {
    expect(linksOf(files("load(3)"))).toEqual(["bay.cc:5 -> load@garage.cc:2"]);
    expect(linksOf(files("tow(1, 2, 3, 4)"))).toEqual(["bay.cc:5 -> tow@garage.cc:3"]);
  });
});

describe("what a C++ definition is a member of", () => {
  it("is open behind a macro's head and a path no class took, and nowhere else", () => {
    const a = antlr(`namespace garage {
struct Van { explicit Van(int bay) { } ~Van() { } int run(int bay); operator bool() { return true; } };
int Van::run(int bay) { return bay; }
KICKOFF(first) { }
template <> int Lorry::haul<2>() { return 2; }
int park(int bay) { return bay; }
}
int garage::tow(int bay) { return bay; }
`, "bay.cc");
    const all = [...a.functions, ...a.classes.flatMap((c) => c.methods)];
    expect([...new Set(all.filter((f) => f.openOwner).map((f) => f.name))].sort()).toEqual(["KICKOFF", "haul"]);
  });
});
