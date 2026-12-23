/**
 * Overloads that differ only in what they bind: members taking a `const`, a named or a temporary object, and parameters
 * written `const T&`, `T&` and `T&&`. The call's object and arguments say which; where the source does not, the tie stays.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanFiles } from "../../../core/scan-testkit.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readCpp } from "./antlr.js";
import { cppAliasedValue, cppParameterBinding, owningPointerReadonly } from "./arg-kinds.js";

/** The one link of the call `name` on the line holding `marker`: the target's text, `tie: ` in front of an ambiguous one. */
async function linksOf(files: Record<string, string>, file: string): Promise<(marker: string, name: string) => string> {
  const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", ...files });
  try {
    const all = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.strategy !== "header-pair");
    const lines = files[file]!.split("\n");
    return (marker, name) => {
      const at = lines.findIndex((l) => l.includes(marker)) + 1;
      expect(at, marker).toBeGreaterThan(0);
      const own = all.filter((l) => l.sourceLine === at && new RegExp(`(?:^|\\W)${name}$`).test(l.callName));
      expect(own.length, `${marker}: ${name}`).toBe(1);
      return `${own[0]!.confidence === "AMBIGUOUS" ? "tie: " : ""}${files[own[0]!.targetFile]!.split("\n")[own[0]!.targetLine - 1]!.trim()}`;
    };
  } finally {
    await scan.done();
  }
}

const HEADER = `#pragma once
#include <memory>
#include <utility>
namespace league {
class Kit { public: Kit(); int size; };
class Roster {
 public:
  int* begin() { return head_; }
  const int* begin() const { return head_; }
  Kit& kit() & { return kit_; }
  const Kit& kit() const& { return kit_; }
  Kit&& kit() && { return std::move(kit_); }
  void add(const Kit& kit) { kit_ = kit; }
  void add(Kit&& kit) { kit_ = std::move(kit); }
  void swap(Roster& other) { begin(); }
  void swap(const Roster& other) const { begin(); }
  int count() const { return *begin(); }
  int recount() { return *this->begin(); }
  int* find(int id);
  const int* find(int id) const;
 private:
  int* head_;
  Kit kit_;
};
class Squad {
 public:
  void total() const;
  void refresh();
 private:
  Roster roster_;
  Roster* loaned_;
  const Roster fixed_;
  mutable Roster cached_;
  std::unique_ptr<const Roster> frozen_;
  Roster& shared_;
};
}
`;

const USE = `#include "league/roster.h"
namespace league {
int* Roster::find(int id) { return head_; }
const int* Roster::find(int id) const { return head_; }
void changed() { Roster r; r.begin(); }
void readOnly(const Roster& r) { r.begin(); }
void readOnlyLocal(Roster r) { const Roster& c = r; c.begin(); }
void throughConst(const Roster* p) { p->begin(); }
void throughPointer(Roster* p) { p->begin(); }
void throughOwner(std::unique_ptr<const Roster> o) { o->begin(); }
void openAuto(const Roster& r) { auto& a = r; a.begin(); }
template <typename T> void anyRoster(T& r) { Roster& own = r; own.begin(); }
void namedKit(Roster r) { r.kit(); }
void readKit(const Roster& r) { r.kit(); }
void addNamed(Roster r, Kit k) { r.add(k); }
void addMoved(Roster r, Kit k) { r.add(std::move(k)); }
void addMade(Roster r) { r.add(makeKit()); }
void swapped(Roster a, Roster b) { a.swap(b); }
void swapRead(Roster a, const Roster& b) { a.swap(b); }
void looked(Roster r, const Roster& c) {
  r.find(3);
  c.find(4);
}
void copied(Roster r) { each([r]() { r.begin(); }); }
void captured(Roster r) { each([&r]() { r.begin(); }); }
void Squad::total() const {
  roster_.begin();
  loaned_->begin();
  cached_.begin();
  shared_.begin();
}
void Squad::refresh() {
  roster_.begin();
  fixed_.begin();
  frozen_->begin();
}
}
`;

describe("C++ const and reference overloads", () => {
  const MUTABLE = "int* begin() { return head_; }";
  const CONST = "const int* begin() const { return head_; }";

  it("takes the member the call's object binds", async () => {
    const to = await linksOf({ "league/roster.h": HEADER, "league/use.cc": USE }, "league/use.cc");
    expect(to("void changed", "begin")).toBe(MUTABLE);
    expect(to("void readOnly(", "begin")).toBe(CONST);
    expect(to("void readOnlyLocal", "begin")).toBe(CONST);
    expect(to("void throughConst", "begin")).toBe(CONST);
    expect(to("void throughPointer", "begin")).toBe(MUTABLE);
    expect(to("void throughOwner", "begin")).toBe(CONST);
    expect(to("void namedKit", "kit")).toBe("Kit& kit() & { return kit_; }");
    expect(to("void readKit", "kit")).toBe("const Kit& kit() const& { return kit_; }");
    // `auto&` of a constant roster is constant: the declaration does not say, so the tie stays.
    expect(to("void openAuto", "begin")).toMatch(/^tie: /);
  });

  it("takes a field as the member reaching it and its declaration say", async () => {
    const to = await linksOf({ "league/roster.h": HEADER, "league/use.cc": USE.replace(/ {2}(\w+)(\.|->)begin\(\);\n/g, "  $1$2begin(); // $1\n") }, "league/use.cc");
    const lines = USE.split("\n");
    expect(lines.filter((l) => l.trim() === "roster_.begin();")).toHaveLength(2);
    expect(to("loaned_->begin(); // loaned_", "begin")).toBe(MUTABLE);
    expect(to("cached_.begin(); // cached_", "begin")).toBe(MUTABLE);
    expect(to("shared_.begin(); // shared_", "begin")).toBe(MUTABLE);
    expect(to("fixed_.begin(); // fixed_", "begin")).toBe(CONST);
    expect(to("frozen_->begin(); // frozen_", "begin")).toBe(CONST);
    // In the `const` member first.
    expect(to("roster_.begin(); // roster_", "begin")).toBe(CONST);
    const refreshing = await linksOf({ "league/roster.h": HEADER, "league/use.cc": USE.replace("void Squad::total() const {\n  roster_.begin();", "void Squad::total() const {") }, "league/use.cc");
    expect(refreshing("roster_.begin();", "begin")).toBe(MUTABLE);
  });

  it("takes the member's own object for a bare and a `this->` call", async () => {
    const to = await linksOf({ "league/roster.h": HEADER }, "league/roster.h");
    expect(to("int count() const", "begin")).toBe(CONST);
    expect(to("int recount()", "begin")).toBe(MUTABLE);
  });

  it("takes the parameter a named, a moved and a constant argument binds", async () => {
    const to = await linksOf({ "league/roster.h": HEADER, "league/use.cc": USE }, "league/use.cc");
    expect(to("void addNamed", "add")).toBe("void add(const Kit& kit) { kit_ = kit; }");
    expect(to("void addMoved", "add")).toBe("void add(Kit&& kit) { kit_ = std::move(kit); }");
    // What `makeKit()` returns is not known: a reference or a temporary.
    expect(to("void addMade", "add")).toMatch(/^tie: /);
    expect(to("void swapped", "swap")).toBe("void swap(Roster& other) { begin(); }");
    expect(to("void swapRead", "swap")).toBe("void swap(const Roster& other) const { begin(); }");
  });

  it("keeps a copy a lambda captures apart from the variable", async () => {
    const to = await linksOf({ "league/roster.h": HEADER, "league/use.cc": USE }, "league/use.cc");
    // The copy is read-only in the lambda, which only `mutable` changes: never the mutable member with certainty.
    expect(to("void copied", "begin")).toMatch(/^tie: /);
    expect(to("void captured", "begin")).toBe(MUTABLE);
  });

  it("pairs each body after the class with the declaration of its own qualifier", async () => {
    const to = await linksOf({ "league/roster.h": HEADER, "league/use.cc": USE }, "league/use.cc");
    expect(to("  r.find(3);", "find")).toBe("int* Roster::find(int id) { return head_; }");
    expect(to("  c.find(4);", "find")).toBe("const int* Roster::find(int id) const { return head_; }");
  });

  it("takes a test's fixture for the class its fields belong to", async () => {
    const source = `#include "league/roster.h"
namespace league {
class RosterTest : public ::testing::Test {
 protected:
  Roster roster_;
  const Roster& read_ = roster_;
};
TEST_F(RosterTest, Walks) {
  roster_.begin();
  read_.begin();
}
}
`;
    const to = await linksOf({ "league/roster.h": HEADER, "league/roster_test.cc": source }, "league/roster_test.cc");
    expect(to("  roster_.begin();", "begin")).toBe(MUTABLE);
    expect(to("  read_.begin();", "begin")).toBe(CONST);
  });

  it("knows a variable typed by an alias of a class template for one of the template", async () => {
    const header = `#pragma once
namespace league {
template <typename T>
class Bench {
 public:
  void merge(Bench& other) { size_ = 1; }
  void merge(Bench&& other) { size_ = 2; }
  int count() { return size_; }
  int count() const { return size_ + 0; }
 private:
  int size_;
};
class Player { public: int id; };
}
`;
    const source = `#include "league/bench.h"
namespace league {
using Squad = Bench<Player>;
using LockedSquad = const Bench<Player>;
void joined(Squad a, Squad b) { a.merge(b); }
void joinedLocked(Squad a, LockedSquad b) { a.merge(b); }
void counted(Squad a) { a.count(); }
void countedLocked(LockedSquad& a) { a.count(); }
}
`;
    const to = await linksOf({ "league/bench.h": header, "league/use.cc": source }, "league/use.cc");
    expect(to("void joined(", "merge")).toBe("void merge(Bench& other) { size_ = 1; }");
    expect(to("void joinedLocked(", "merge")).toMatch(/^tie: /);
    expect(to("void counted(", "count")).toBe("int count() { return size_; }");
    expect(to("void countedLocked(", "count")).toBe("int count() const { return size_ + 0; }");
  });

  it("links the body for a mutable object only where the const one is only declared", async () => {
    const files = {
      "league/roster.h": HEADER,
      "league/use.cc": USE.replace("const int* Roster::find(int id) const { return head_; }\n", ""),
    };
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", ...files });
    try {
      const lines = files["league/use.cc"].split("\n");
      const at = (text: string) => (scan.summary.symbolLinks ?? []).filter((l) => l.strategy !== "header-pair" && l.sourceFile === "league/use.cc" && lines[l.sourceLine - 1] === text && /find$/.test(l.callName));
      expect(at("  r.find(3);").map((l) => l.confidence)).not.toContain("AMBIGUOUS");
      expect(at("  r.find(3);")).toHaveLength(1);
      expect(at("  c.find(4);")).toEqual([]);
    } finally {
      await scan.done();
    }
  });
});

describe("C++ overloads whose binding stands elsewhere or nowhere", () => {
  it("never refuses a static member for the object of the call", async () => {
    const header = `#pragma once
namespace league {
class Roster { public: int size; };
class Staff {
 public:
  static bool fits(const Roster& roster);
  bool fits(int id) const;
  bool check(const Roster& roster) const { return fits(roster); }
  static int scale(int value) { return value; }
  int scale(double value) const { return 2; }
  int total() const { return scale(3); }
};
}
`;
    const source = `#include "league/staff.h"
namespace league {
bool Staff::fits(const Roster& roster) { return true; }
bool Staff::fits(int id) const { return false; }
void look(const Staff& staff, const Roster& roster) { staff.fits(roster); }
void lookById(const Staff& staff) { staff.fits(3); }
}
`;
    const files = { "league/staff.h": header, "league/staff.cc": source };
    const inHeader = await linksOf(files, "league/staff.h");
    expect(inHeader("bool check(", "fits")).toBe("bool Staff::fits(const Roster& roster) { return true; }");
    expect(inHeader("int total()", "scale")).toBe("static int scale(int value) { return value; }");
    const to = await linksOf(files, "league/staff.cc");
    expect(to("void look(", "fits")).toBe("bool Staff::fits(const Roster& roster) { return true; }");
    expect(to("void lookById(", "fits")).toBe("bool Staff::fits(int id) const { return false; }");
  });

  // The parse does not read a capture of `*this`: the patterns read the file, and state no binding.
  const UNREAD = "void later() { run([*this]() { report(); }); }";

  it("keeps a member of a file the parse cannot read among the candidates", async () => {
    const header = `#pragma once
namespace league {
class Player { public: int id; };
class Squad {
 public:
  bool has(const Player& player) const { return true; }
  bool has(int id) const;
  ${UNREAD}
};
}
`;
    const source = `#include "league/squad.h"
namespace league {
bool Squad::has(int id) const { return false; }
void look(const Squad& squad, const Player& player) { squad.has(player); }
}
`;
    expect(extractWithRegex(header, "squad.h", "cpp", undefined, readCpp(header)).classes.find((c) => c.name === "Squad")!.methods[0]!.objectBinding).toBeUndefined();
    const to = await linksOf({ "league/squad.h": header, "league/squad.cc": source }, "league/squad.cc");
    expect(to("void look(", "has")).toBe("bool has(const Player& player) const { return true; }");
  });

  it("pairs no body of such a file with a prototype of another qualifier", async () => {
    const files = {
      "league/bench.h": "#pragma once\nnamespace league {\nclass Bench {\n public:\n  int at(int i);\n  int at(int i) const;\n  void later();\n  int only(int i);\n  int only(int i) const;\n};\n}\n",
      "league/bench.cc": `#include "league/bench.h"\nnamespace league {\nint Bench::at(int i) { return 1; }\nint Bench::at(int i) const { return 2; }\nint Bench::only(int i) const { return 5; }\n${UNREAD.replace("later", "Bench::later")}\n}\n`,
      "league/use.cc": `#include "league/bench.h"\nnamespace league {\nvoid look(const Bench& bench) { bench.only(3); }\n}\n`,
    };
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", ...files });
    try {
      const pairs = (scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "header-pair").map((l) => l.sourceSymbol);
      expect(pairs.filter((s) => /\.(?:at|only)\b/.test(s))).toEqual([]);
    } finally {
      await scan.done();
    }
    expect((await linksOf(files, "league/use.cc"))("void look(", "only")).toBe("int Bench::only(int i) const { return 5; }");
  });
});

describe("C++ names declared with an alias", () => {
  const ALIASES = `#pragma once
#include <memory>
namespace league {
class Kit {
 public:
  int* begin() { return size_; }
  const int* begin() const { return size_; }
  int* size_;
};
using KitPtr = std::shared_ptr<Kit>;
using LockedPtr = std::shared_ptr<const Kit>;
using KitRaw = Kit*;
using KitRef = Kit&;
using LockedRef = const Kit&;
typedef const Kit& TypedefRef;
using Locked = const Kit;
using Again = Locked;
using Made = std::add_const_t<Kit>;
void pack(Kit& kit) { }
void pack(const Kit& kit) { }
void keep(const LockedPtr& kit) { }
void keep(LockedPtr&& kit) { }
template <typename T>
class Bench {
 public:
  int count() { return 1; }
  int count() const { return 2; }
};
class Club {
 public:
  void read() const;
  void change();
  using Entry = Kit;
  void give(Entry&& entry);
  void giveLocked();
  void take(const Entry& entry) { }
  void take(Entry&& entry) { }
 private:
  const Kit kept_;
  KitPtr shared_;
  LockedPtr locked_;
  KitRaw raw_;
  KitRef ref_;
  LockedRef lockedRef_;
  Again again_;
  Locked* far_;
};
}
`;
  const USES = `#include "league/kit.h"
namespace league {
void byRef(LockedRef kit) { kit.begin(); }
void byTypedef(TypedefRef kit) { kit.begin(); }
void byPointee(Locked* kit) { kit->begin(); }
void byTrait(Made kit) { kit.begin(); }
void packed(LockedRef kit) { pack(kit); }
void packedRef(KitRef kit) { pack(kit); }
void Club::read() const {
  shared_->begin();
  raw_->begin();
  ref_.begin();
}
void Club::change() {
  locked_->begin();
  lockedRef_.begin();
  again_.begin();
  far_->begin();
}
void local() {
  using Own = const Kit&;
  using Plain = Kit;
  using Kept = decltype(made);
  Kit made;
  Own own = made;
  own.begin();
  Plain plain;
  plain.begin();
  Bench<Kept> bench;
  bench.count();
}
void Club::give(Entry&& entry) { take(std::move(entry)); }
void Club::giveLocked() { take(std::move(kept_)); }
void hand(LockedPtr kit) { keep(std::move(kit)); }
}
`;

  it("reads the constness, the reference and the pointer the alias holds", async () => {
    const CHANGES = "int* begin() { return size_; }";
    const READS = "const int* begin() const { return size_; }";
    const to = await linksOf({ "league/kit.h": ALIASES, "league/use.cc": USES }, "league/use.cc");
    expect(to("void byRef(", "begin")).toBe(READS);
    expect(to("void byTypedef(", "begin")).toBe(READS);
    expect(to("void byPointee(", "begin")).toBe(READS);
    // What a trait makes of the type is not stated.
    expect(to("void byTrait(", "begin")).toMatch(/^tie: /);
    expect(to("void packed(", "pack")).toBe("void pack(const Kit& kit) { }");
    expect(to("void packedRef(", "pack")).toBe("void pack(Kit& kit) { }");
    expect(to("  shared_->", "begin")).toBe(CHANGES);
    expect(to("  raw_->", "begin")).toBe(CHANGES);
    expect(to("  ref_.", "begin")).toBe(CHANGES);
    expect(to("  locked_->", "begin")).toBe(READS);
    expect(to("  lockedRef_.", "begin")).toBe(READS);
    expect(to("  again_.", "begin")).toBe(READS);
    expect(to("  far_->", "begin")).toBe(READS);
    expect(to("  own.", "begin")).toMatch(/^tie: /);
    expect(to("  plain.", "begin")).toBe(CHANGES);
    expect(to("  bench.", "count")).toBe("int count() { return 1; }");
    expect(to("void Club::give(", "take")).toBe("void take(Entry&& entry) { }");
    // The pointer is given away, not the constant kit it reaches.
    expect(to("void hand(", "keep")).toBe("void keep(LockedPtr&& kit) { }");
    // Nothing is taken out of a constant field.
    expect(to("void Club::giveLocked(", "take")).toMatch(/^tie: /);
  });
});

describe("what a C++ call states of its values", () => {
  beforeAll(async () => {
    await ensureLanguagesLoaded(["cpp"]);
  });

  const read = (source: string) => extractWithRegex(source, "use.cc", "cpp", undefined, readCpp(source));
  const first = (body: string, leaf: string) => {
    const file = read(body);
    return [...file.functions, ...file.classes.flatMap((c) => c.methods)].flatMap((f) => f.calls).find((c) => c.name.endsWith(leaf))!;
  };

  it("marks each argument named, read-only, given away or unknown", () => {
    expect(first("void f(Kit a, const Kit& b, auto& c) { pack(a, b, c, std::move(a), 3, make()); }", "pack").argValues).toBe("mclrr-");
    expect(first("void f(Kit* a, const Kit* b) { pack(*a, *b, a); }", "pack").argValues).toBe("mc-");
    expect(first("void f() { pack(make()); }", "pack").argValues).toBeUndefined();
  });

  it("marks the object a member is called on", () => {
    expect(first("void f(const Roster& r) { r.begin(); }", "begin").objectValue).toBe("c");
    expect(first("void f(Roster r) { r.begin(); }", "begin").objectValue).toBe("m");
    expect(first("void f(Roster r) { r.kit().wash(); }", "wash").objectValue).toBeUndefined();
  });

  it("keeps two calls of one name on two objects apart", () => {
    const file = read("void f(Roster r, const Roster& c) { for (;;) { wash(r); wash(c); } }");
    expect(file.functions[0]!.calls.filter((c) => c.name === "wash").map((c) => c.argValues)).toEqual(["m", "c"]);
  });

  it("states what a member takes as its object", () => {
    const file = read("class Roster {\n public:\n  int a() { return 1; }\n  int b() const { return 1; }\n  int c() & { return 1; }\n  int d() && { return 1; }\n  int e() const && { return 1; }\n  int f() const noexcept { return 1; }\n};\n");
    expect(file.classes[0]!.methods.map((m) => m.objectBinding)).toEqual(["changeable", "readonly", "named", "temporary", "temporary-readonly", "readonly"]);
  });

  it("states a member that takes no object, and one whose definition does not say", () => {
    const own = read("class Roster {\n public:\n  static int a() { return 1; }\n  template <typename T> static int b(T v) { return 1; }\n  template <typename T> int c(T v) { return 1; }\n};\n");
    expect(own.classes[0]!.methods.map((m) => m.objectBinding)).toEqual(["any", "any", "changeable"]);
    const after = read("int Roster::a() { return 1; }\nint Roster::b() const { return 1; }\nint free() { return 1; }\n");
    expect(after.classes[0]!.methods.map((m) => m.objectBinding)).toEqual(["unqualified", "readonly"]);
    expect(after.functions.map((f) => f.objectBinding)).toEqual([undefined]);
  });

  it("reads a name by the declaration its place sees", () => {
    const values = (body: string) => read(body).classes[0]!.methods[0]!.calls.filter((c) => c.name === "kit.wash").map((c) => c.objectValue);
    const inClub = (body: string) => values(`class Club {\n  void run() {\n${body}\n  }\n  Kit kit;\n};\n`);
    expect(inClub("{ const Kit kit; pack(kit); }\nkit.wash();")).toEqual(["m"]);
    expect(inClub("each([](const Kit& kit) { pack(kit); });\nkit.wash();")).toEqual(["m"]);
    expect(inClub("if (const Kit* kit = find()) { pack(kit); }\nkit.wash();")).toEqual(["m"]);
    expect(inClub("for (const Kit& kit : all()) { pack(kit); }\nkit.wash();")).toEqual(["m"]);
    expect(inClub("void (*pack)(const Kit& kit);\nkit.wash();")).toEqual(["m"]);
    expect(inClub("for (const Kit& kit : all()) { kit.wash(); }")).toEqual(["c"]);
    expect(inClub("Kit kit;\n{ const Kit kit; kit.wash(); }")).toEqual(["c"]);
    // A name the lambda declares itself is no copy of the function's.
    expect(inClub("each([=]() { Kit kit; kit.wash(); });")).toEqual(["m"]);
  });
});

describe("cppParameterBinding", () => {
  it("reads the reference and the constness of what it refers to", () => {
    expect(cppParameterBinding("const Kit&")).toEqual({ binding: "readonly", referent: "Kit" });
    expect(cppParameterBinding("Kit const &")).toEqual({ binding: "readonly", referent: "Kit" });
    expect(cppParameterBinding("Kit&")).toEqual({ binding: "named", referent: "Kit" });
    expect(cppParameterBinding("Kit &&")).toEqual({ binding: "temporary", referent: "Kit" });
    expect(cppParameterBinding("const Kit&&")).toEqual({ binding: "temporary-readonly", referent: "Kit" });
    expect(cppParameterBinding("std::vector<const Kit*>&")).toEqual({ binding: "named", referent: "std::vector<constKit*>" });
    // The pointer is what the reference binds, not what it points at.
    expect(cppParameterBinding("const Kit*&")).toEqual({ binding: "named", referent: "constKit*" });
    expect(cppParameterBinding("Kit* const&")?.binding).toBe("readonly");
    expect(cppParameterBinding("Kit")).toBeNull();
    expect(cppParameterBinding("Kit*")).toBeNull();
  });

  it("reads what an alias holds", () => {
    expect(cppAliasedValue("const Kit")).toEqual({ held: "value", readonly: true });
    expect(cppAliasedValue("Bench<const Kit>")).toEqual({ held: "value", readonly: false });
    expect(cppAliasedValue("const Kit&")).toEqual({ held: "reference", readonly: true });
    expect(cppAliasedValue("Kit* const")).toEqual({ held: "pointer", readonly: false });
    expect(cppAliasedValue("std::unique_ptr<const Kit>")).toEqual({ held: "pointer", readonly: true });
    for (const unsaid of ["std::add_const_t<Kit>", "Bench<Kit>::const_reference", "Kit**", "void(Kit&)", "Kit[4]"]) expect(cppAliasedValue(unsaid), unsaid).toBeNull();
  });

  it("reads what an owning pointer reaches", () => {
    expect(owningPointerReadonly("std::unique_ptr<const Kit>")).toBe(true);
    expect(owningPointerReadonly("const std::shared_ptr<Kit>&")).toBe(false);
    expect(owningPointerReadonly("std::vector<std::unique_ptr<Kit>>")).toBeNull();
  });
});
