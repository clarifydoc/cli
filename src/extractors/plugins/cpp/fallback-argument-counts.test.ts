/**
 * A C++ file with syntax errors falls back to the regex reading, whose calls state how many arguments they pass, counted
 * on the call's text: an overload is picked by it, and only a call whose text does not say how many stays a tie of all.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { countedArguments } from "./arg-count.js";

/** What the call `rank(` of the text passes, by the text alone. */
const counted = (text: string) => {
  const lines = text.split("\n");
  const row = lines.findIndex((l) => l.includes("rank("));
  return countedArguments(lines, row, lines[row]!.indexOf("rank(") + "rank(".length);
};

describe("countedArguments", () => {
  it.each([
    ["rank()", 0],
    ["rank( )", 0],
    ["rank(club)", 1],
    ["rank(club, 2); rank(1)", 2],
    ["rank(\n  club, // the first, of two\n  2\n)", 2],
    ['rank("")', 1],
    ['rank("a, b)", 2)', 2],
    ["rank(',', ')')", 2],
    ["rank(1'000, 2)", 2],
    ["rank(R\"x(\n a, b)\n)x\", 2)", 2],
    ["rank(play(1, 2), {3, 4}, clubs[at(5, 6)])", 3],
    ["rank([&](int a, int b) { return a; }, 2)", 2],
    ["rank(Pair<int, int>(1, 2))", 1],
    ["rank(Pair<int, Row<int>>{1, 2}, 3)", 2],
    ["rank(Pair<int, int>::of(1), 3)", 2],
    ["rank(static_cast<int>(a), b)", 2],
    ["rank(a << 2, b >> 1)", 2],
    ["rank(a < b, c)", 2],
    ["rank(sizeof...(clubs), 2)", 2],
  ])("counts %j", (text, argCount) => {
    expect(counted(text)).toMatchObject({ argCount, approximate: true });
  });

  it.each([
    ["rank(3)", "int"],
    ["rank(2.5f)", "float"],
    ['rank("a, b")', "string"],
    ["rank('a')", "char"],
    ["rank(true)", "boolean"],
    ["rank(nullptr)", "null"],
    ["rank(club)", "?"],
    ["rank(std::move(club))", "?"],
    ['rank("a" + club)', "?"],
    ['rank("a" + play("b"))', "?"],
    ["rank(\n  3)", "?"],
  ])("says what the lone argument of %j is", (text, kind) => {
    expect(counted(text)).toEqual({ argCount: 1, argKinds: [kind], approximate: true });
  });

  it("says nothing of what several arguments are", () => {
    expect(counted("rank(1, 2)")).toEqual({ argCount: 2, approximate: true });
    expect(counted("rank()")).toEqual({ argCount: 0, approximate: true });
  });

  it.each([
    ["a pack expansion", "rank(clubs...)"],
    ["a destructor called by name", "club->~rank()"],
    ["a comma two comparisons may hold", "rank(a < b, c > d)"],
    ["a preprocessor line inside the list", "rank(a\n#if WIDE\n  , b\n#endif\n)"],
    ["a list of blanks, a comment's or a raw string's", 'rank(R"(a, b")")'],
    ["a list that does not close", "rank(a, b;\n}"],
    ["a list past the text's end", "rank(a, b"],
  ])("says nothing for %s", (_, text) => {
    expect(counted(text)).toBeNull();
  });
});

const KITS = `int rank(int a) { return a; }
int rank(int a, int b) { return a + b; }
int rank(int a, int b, int c) { return a + b + c; }
int only(int a) { return a; }

void broken() {
  int x = = 3 ];
  @@ club
}
void twoCalls() {
  rank(1); rank(1, 2);
}
void nested() {
  int s = rank(1, rank(2),
     3);
}
void unsaid(int a, int b) {
  rank(a < b, b > a);
}
void macro() {
  only(CLUB, 2);
  rank(1, 2, 3, 4);
}
`;

const CARS = `struct Bay { int n; };
struct Row { int n; };
class Car {
 public:
  Car(const Bay* b) {}
  Car(const Row* r) {}
  Car(Bay& b, int n)
      : Car(b.at()) {}
  Car(Row& r, int n, int m)
      : Car(r.at()) {}
};
void broken() {
  int x = = 3 ];
  @@ club
}
`;

const BROKEN = "void broken() {\n  int x = = 3 ];\n  @@ club\n}\n";

const COPIES = `namespace league {
class Club {
 public:
  explicit Club(int a) { n = a; }
  Club(int a, int b) { n = b; }
  Club join(const Club& o) const { return Club(o); }
  int n;
};
Club make(const Club& o);
Club copied(const Club& o) { return Club(o); }
Club moved(Club&& o) { return Club(std::move(o)); }
Club made(const Club& o) { return Club(make(o)); }
Club numbered() { return Club(3); }
Club paired() { return Club(3, 4); }
class Player {
 public:
  Player(const Player& p) { n = p.n; }
  Player(int a, int b) { n = b; }
  int n;
};
Player twin(const Player& p) { return Player(p); }
}
league::Club outer(const league::Club& o) { return league::Club(o); }
league::Club* fresh(const league::Club& o) { return new league::Club(o); }
${BROKEN}`;

const DESTROYED = `namespace league {
class Bench {
 public:
  Bench() {}
  Bench(int seats) {}
  ~Bench() {}
};
void leave(Bench* b) { b->~Bench(); }
void leaveOne(Bench& b) { b.~Bench(); }
void leavePath(Bench* b) { b->league::Bench::~Bench(); }
Bench* again(void* p) { return new (p) Bench(4); }
int rank(int a) { return a; }
int inverted() { return ~rank(4); }
}
${BROKEN}`;

const CHAINED = `class Runner { public: int kick() { return 3; } };
Runner runner(int a) { return Runner(); }
class Referee {
 public:
  int kick(int a) { return a; }
  int kick() {
    return runner(1)
        .kick();
  }
  int start(Runner** rows) { return rows[0]->kick(); }
  int stop() { return kick(); }
};
${BROKEN}`;

const GARAGE_H = `#pragma once
namespace league {
struct Garage {
  Garage(int a);
  Garage(int a, int b);
  Garage(const char* s, int b, int c);
};
int tow(int a);
int tow(int a, int b);
}
`;
const GARAGE = `#include "garage.h"
namespace league {
Garage::Garage(int a) {}
Garage::Garage(int a, int b) {}
Garage::Garage(const char* s, int b, int c) {}
int tow(int a) { return 1; }
}
`;
const TOW = `#include "garage.h"
namespace league {
int tow(int a, int b) { return 1; }
}
`;
const USE = `#include "garage.h"
void copied(const league::Garage& o) { auto g = league::Garage(o); }
void numbered() { auto g = league::Garage(3); }
void paired() { auto g = league::Garage(3, 4); }
void unfit() { auto g = league::Garage(1, 2, 3, 4); }
void towOne() { league::tow(1); }
void towTwo() { league::tow(1, 2); }
${BROKEN}`;

describe("C++ overloaded calls in a file read by patterns", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "kits.cpp": KITS, "cars.cpp": CARS, "copies.cpp": COPIES, "destroyed.cpp": DESTROYED, "chained.cpp": CHAINED, "garage.h": GARAGE_H, "garage.cpp": GARAGE, "tow.cpp": TOW, "use.cpp": USE });
  });
  afterAll(() => scan.done());

  const links = (caller: string) =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller).map((l) => `${l.targetSymbol} ${l.confidence}`).sort();

  it("picks each call's overload by the arguments written", () => {
    expect(links("twoCalls")).toEqual(["rank(int) EXTRACTED", "rank(int,int) EXTRACTED"]);
    expect(links("nested")).toEqual(["rank(int) EXTRACTED", "rank(int,int,int) EXTRACTED"]);
  });

  it("keeps a call whose text does not say how many it passes a tie of all", () => {
    expect(links("unsaid")).toEqual(["rank(int,int,int) AMBIGUOUS"]);
  });

  it("refuses no definition by a count read off text", () => {
    expect(links("macro")).toEqual(["only EXTRACTED", "rank(int,int,int) AMBIGUOUS"]);
  });

  it("keeps the link of each constructor that hands its work to the class, whichever constructor it means", () => {
    expect(links("Car.Car(Bay&,int)")).toEqual(["Car EXTRACTED"]);
    expect(links("Car.Car(Row&,int,int)")).toEqual(["Car EXTRACTED"]);
  });

  const linksIn = (file: string, caller: string) =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.sourceSymbol === caller).map((l) => `${l.targetFile}:${l.targetSymbol} ${l.confidence}`).sort();

  it("keeps a construction that may copy a value of the class on the class, not on a constructor taking one value", () => {
    expect(linksIn("copies.cpp", "Club.join")).toEqual(["copies.cpp:Club EXTRACTED"]);
    for (const caller of ["copied", "moved", "outer", "fresh"]) expect([caller, linksIn("copies.cpp", caller)]).toEqual([caller, ["copies.cpp:Club EXTRACTED"]]);
    expect(linksIn("copies.cpp", "made")).toContain("copies.cpp:Club EXTRACTED");
    expect(linksIn("copies.cpp", "numbered")).toEqual(["copies.cpp:Club.Club(int) EXTRACTED"]);
    expect(linksIn("copies.cpp", "paired")).toEqual(["copies.cpp:Club.Club(int,int) EXTRACTED"]);
    // A copy constructor that is written is the one of the count.
    expect(linksIn("copies.cpp", "twin")).toEqual(["copies.cpp:Player.Player(const Player&) EXTRACTED"]);
  });

  it("keeps such a construction through a namespace on the class another file declares, and one of a count none takes", () => {
    expect(linksIn("use.cpp", "copied")).toEqual(["garage.h:Garage INFERRED"]);
    expect(linksIn("use.cpp", "numbered")).toEqual(["garage.cpp:Garage.Garage(int) INFERRED"]);
    expect(linksIn("use.cpp", "paired")).toEqual(["garage.cpp:Garage.Garage(int,int) INFERRED"]);
    expect(linksIn("use.cpp", "unfit")).toEqual(["garage.h:Garage INFERRED"]);
  });

  it("picks no constructor for a destructor called by name", () => {
    for (const caller of ["leave", "leaveOne", "leavePath"]) expect([caller, linksIn("destroyed.cpp", caller)]).toEqual([caller, ["destroyed.cpp:Bench EXTRACTED"]]);
    expect(linksIn("destroyed.cpp", "again")).toEqual(["destroyed.cpp:Bench.Bench(int) EXTRACTED"]);
    expect(linksIn("destroyed.cpp", "inverted")).toEqual(["destroyed.cpp:rank EXTRACTED"]);
  });

  it("picks no overload for a member call whose receiver was not read", () => {
    for (const caller of ["Referee.kick()", "Referee.start"]) expect([caller, linksIn("chained.cpp", caller).filter((l) => / (?:EXTRACTED|INFERRED)$/.test(l) && l.includes("Referee.kick"))]).toEqual([caller, []]);
    expect(linksIn("chained.cpp", "Referee.stop")).toEqual(["chained.cpp:Referee.kick() EXTRACTED"]);
  });

  it("picks the overload of a count among files that each define one", () => {
    expect(linksIn("use.cpp", "towOne")).toEqual(["garage.cpp:tow INFERRED"]);
    expect(linksIn("use.cpp", "towTwo")).toEqual(["tow.cpp:tow INFERRED"]);
  });
});
