/**
 * Which constructor a C++ construction runs: another one of the class where it is handed on, the copy every class has where
 * none takes a value of the class, the copying or the moving one by the argument, and a class built on the way to a parameter.
 */
import { describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanFiles } from "../../../core/scan-testkit.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readCpp } from "./antlr.js";

/** The links onto `name` by the text of the line calling it: each target's text, `tie: ` in front of an ambiguous one. */
async function linksOf(source: string): Promise<(marker: string, name: string) => string[]> {
  const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "league.cc": source });
  try {
    const all = scan.summary.symbolLinks ?? [];
    const lines = source.split("\n");
    return (marker, name) => {
      const at = lines.findIndex((l) => l.includes(marker)) + 1;
      expect(at, marker).toBeGreaterThan(0);
      return all.filter((l) => l.sourceLine === at && l.callName === name).map((l) => `${l.confidence === "AMBIGUOUS" ? "tie: " : ""}${lines[l.targetLine - 1]!.trim()}`);
    };
  } finally {
    await scan.done();
  }
}

const SOURCE = `#include <string>
#include <utility>
namespace league {
class Referee { public: int id; };
class Badge {
 public:
  explicit Badge(int n) : number_(n) {}
  Badge(const Badge& other) : Badge(*other) {}
  int operator*() const { return number_; }
 private:
  int number_;
};
class Ticket {
 public:
  Ticket(int seat, int row) {}
  Ticket(const Referee& r, int row) : Ticket(seatOf(r), row) {}
  static int seatOf(const Referee& r) { return 1; }
};
class OpenPitch { public: int size; };
class Pitch {
 public:
  Pitch() {}
  Pitch(const void* data, int size) {}
  Pitch(const OpenPitch& b) {}
  template <typename T, int N>
  Pitch(const Span<T, N>& span, int x = 0) {}
};
class Locker {
 public:
  template <typename T>
  explicit Locker(T&& held) {}
  Locker(int size) {}
};
class Seat {
 public:
  explicit Seat(int number) {}
};
class Access {
 public:
  Access(Referee r) {}
  Access(const Access& other) {}
  Access(Access&& other) {}
};
class Amount {
 public:
  Amount(double v) {}
};
class Wage {
 public:
  Wage(const char* text) {}
  Wage(long cents);
};
void book(Referee r) {}
void book(Amount a) {}
void fill(Referee r) {}
void fill(Wage w) {}
Pitch copied(const Pitch& b) { return Pitch(b); }
void copiedLocal(Pitch b) { Pitch p{b}; }
Pitch opened(const OpenPitch& b) { return Pitch(b); }
Locker lockerOf(Locker& b) { return Locker(b); }
void copiedSeat(const Seat& s) { Seat own(s); }
void numberedSeat(int n) { Seat own(n); }
void copyBraced(Access a) { Access b{a}; }
void moveBraced(Access a) { Access b{std::move(a)}; }
void copyRound(Access a) { Access b(a); }
void moveRound(Access a) { Access b(std::move(a)); }
Access moveMade(Access a) { return Access(std::move(a)); }
Access copyRead(const Access& a) { return Access(a); }
void books() { book(3); }
void fills() { fill(3); }
}
`;

describe("C++ constructor picks", () => {
  it("never links a constructor handing the construction on to itself", async () => {
    const to = await linksOf(SOURCE);
    // `*other` runs the class's own `operator*`: an `int`, no `Badge`.
    expect(to("Badge(const Badge& other) :", "Badge")).toEqual(["explicit Badge(int n) : number_(n) {}"]);
    expect(to("Ticket(const Referee& r, int row) :", "Ticket")).toEqual(["Ticket(int seat, int row) {}"]);
  });

  it("rests a copy no constructor takes on the class", async () => {
    const to = await linksOf(SOURCE);
    expect(to("Pitch copied", "Pitch")).toEqual(["class Pitch {"]);
    expect(to("void copiedLocal", "Pitch")).toEqual(["class Pitch {"]);
    expect(to("Pitch opened", "Pitch")).toEqual(["Pitch(const OpenPitch& b) {}"]);
    // Also where the class has one constructor to choose from.
    expect(to("void copiedSeat", "Seat")).toEqual(["class Seat {"]);
    expect(to("void numberedSeat", "Seat")).toEqual(["explicit Seat(int number) {}"]);
    // A constructor taking anything may well take the class's own value.
    expect(to("Locker lockerOf", "Locker")).not.toContain("class Locker {");
  });

  it("copies a named value and moves one given away", async () => {
    const to = await linksOf(SOURCE);
    for (const by of ["void copyBraced", "void copyRound", "Access copyRead"]) expect(to(by, "Access"), by).toEqual(["Access(const Access& other) {}"]);
    for (const by of ["void moveBraced", "void moveRound", "Access moveMade"]) expect(to(by, "Access"), by).toEqual(["Access(Access&& other) {}"]);
  });

  it("builds a parameter's class from what one of its constructors takes, converted", async () => {
    const to = await linksOf(SOURCE);
    // `int` to `double` to `Amount`; no constructor of `Referee` takes a number.
    expect(to("void books", "book")).toEqual(["void book(Amount a) {}"]);
    // `Wage(long)` is only declared: it builds the class all the same.
    expect(to("void fills", "fill")).toEqual(["void fill(Wage w) {}"]);
  });

  it("marks the call handing the construction on, not the one building a base class or a field", async () => {
    await ensureLanguagesLoaded(["cpp"]);
    const source = "class Club : public Team { public: Club(int id) : Club(id, 2) {} Club(int id, int year) : Team(id), badge_(year) {} Badge badge_; };";
    const calls = extractWithRegex(source, "use.cc", "cpp", undefined, readCpp(source)).classes[0]!.methods.flatMap((m) => m.calls);
    expect(calls.filter((c) => c.delegates).map((c) => c.name)).toEqual(["Club"]);
    expect(calls.map((c) => c.name)).toContain("Team");
  });
});
