/**
 * Bodies of a lowercase class whose qualifier alone does not spell the class's path: a class template's
 * (`template <typename T> int box<T>::put(…)`), whose head's parameters the object binds, and one named through a using
 * (`int clock::at(…)` at file scope after `using namespace league;`). (real-repo FP)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
namespace league {
struct kickoff { int slot; };
class clock {
 public:
  int at(int n) { return n; }
  int at(const kickoff& k);
  int named(int n) { return n; }
  int named(const kickoff& k);
  int inner(int n) { return n; }
  int inner(const kickoff& k);
  int later(int n) { return n; }
  int later(const kickoff& k);
  int real(int n) { return n; }
  int real(const kickoff& k);
  int dead(int n) { return n; }
  int dead(const kickoff& k);
  int torn(int n) { return n; }
  int torn(const kickoff& k);
  int declared(const kickoff& k);
  class hand {
   public:
    int turn(int n) { return n; }
    int turn(const kickoff& k);
  };
};
class whistle {
 public:
  int blow(int n) { return n; }
  int blow(const kickoff& k);
};
namespace cup {
class medal {
 public:
  int pin(int n) { return n; }
  int pin(const kickoff& k);
};
}
template <typename T>
class box {
 public:
  int put(int n) { return n; }
  int put(const kickoff& k);
  int turn(int n) { return n; }
  int turn(const kickoff& k);
  int only(int n) { return n; }
  int only(const kickoff& k);
  template <typename U> int make(int n) { return n; }
  template <typename U> int make(const kickoff& k);
};
}
`;
const RALLY = `#pragma once
#include "clock.h"
namespace rally {
class whistle {
 public:
  int blow(int n) { return n; }
  int blow(const league::kickoff& k);
};
class flag {
 public:
  int wave(int n) { return n; }
  int wave(const league::kickoff& k);
};
}
`;
const FILES: Record<string, string> = {
  "CMakeLists.txt": "project(league)\n",
  "clock.h": HEADER,
  "rally.h": RALLY,
  "used.cc": `#include "rally.h"
#include "clock.h"
using namespace league; using namespace rally;
int clock::at(const kickoff& k) { return 2; }
int clock::hand::turn(const kickoff& k) { return 2; }
int whistle::blow(const kickoff& k) { return 2; }
`,
  "named.cc": `#include "clock.h"
using league::clock;
int clock::named(const league::kickoff& k) { return 2; }
`,
  "inner.cc": `#include "clock.h"
void warm() {
  using namespace league;
}
int clock::inner(const league::kickoff& k) { return 2; }
`,
  "later.cc": `#include "clock.h"
/*
using namespace league;
*/
int clock::later(const league::kickoff& k) { return 2; }
using namespace league;
`,
  "real.cc": `#include "clock.h"
using namespace league;
namespace clock {
int real(const kickoff& k) { return 2; }
}
`,
  "torn.cc": `#include "clock.h"
using namespace league;
int clock::torn(const kickoff& k) { return 2; }
int clock::declared(const kickoff& k) { return 2; }
int broken( { [ ;
`,
  "dead.cc": `#include "clock.h"
#if 0
using namespace league;
#endif
int clock::dead(const league::kickoff& k) { return 2; }
`,
  "unseen.cc": `#include "clock.h"
using namespace rally;
int flag::wave(const league::kickoff& k) { return 2; }
`,
  "medal.cc": `#include "clock.h"
namespace league {
using namespace cup;
int medal::pin(const kickoff& k) { return 2; }
}
`,
  "box.cc": `#include "clock.h"
namespace league {
template <typename T>
int box<T>::put(const kickoff& k) { return 2; }
template <typename T>
int box<T>::turn(const kickoff& k) { return 2; }
template <>
int box<int>::turn(const kickoff& k) { return 3; }
template <typename T>
int box<T*>::turn(const kickoff& k) { return 4; }
template <typename T>
template <typename U>
int box<T>::make(const kickoff& k) { return 2; }
template <>
int box<kickoff>::only(const kickoff& k) { return 3; }
}
`,
  "tools/other.cc": `class clock {
 public:
  int ring() { return 1; }
};
`,
  "season.cc": `#include "clock.h"
class Season {
 public:
  void Run(const league::kickoff& k);
  league::clock c_;
  league::box<char> b_;
};
void Season::Run(const league::kickoff& k) {
  c_.at(k);
  c_.at(1);
  c_.declared(k);
  b_.put(k);
  b_.put(1);
  b_.make<int>(k);
}
`,
};

describe("a lowercase class's body written as a template's or through a using", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => { scan = await scanFiles(FILES); });
  afterAll(() => scan.done());

  const writtenAt = (file: string, line: number): string => FILES[file]!.split("\n")[line - 1]!.trim();
  /** What the call written `call` links, a tie marked. */
  const linksOf = (call: string): string[] => {
    const line = FILES["season.cc"]!.split("\n").findIndex((l) => l.includes(call)) + 1;
    expect(line, call).toBeGreaterThan(0);
    return (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "season.cc" && l.sourceLine === line)
      .map((l) => `${l.confidence === "AMBIGUOUS" ? "tie " : ""}${l.targetFile}: ${writtenAt(l.targetFile, l.targetLine)}`);
  };
  /** The members the bodies of `file` are paired with. */
  const membersOf = (file: string): string[] =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "header-pair" && l.callName === "declaration" && l.sourceFile === file)
      .map((l) => `${writtenAt(file, l.sourceLine)} -> ${l.targetSymbol.replace(/\(.*/, "")}`);

  it.each([
    ["c_.at(k)", "used.cc: int clock::at(const kickoff& k) { return 2; }"],
    ["c_.at(1)", "clock.h: int at(int n) { return n; }"],
    ["c_.declared(k)", "torn.cc: int clock::declared(const kickoff& k) { return 2; }"],
    ["b_.put(k)", "box.cc: int box<T>::put(const kickoff& k) { return 2; }"],
    ["b_.put(1)", "clock.h: int put(int n) { return n; }"],
    ["b_.make<int>(k)", "box.cc: int box<T>::make(const kickoff& k) { return 2; }"],
  ])("links %s to %s", (call, target) => {
    expect(linksOf(call)).toEqual([target]);
  });

  it("pairs through a using directive, a nested class with it, and none of two used namespaces' classes", () => {
    expect(membersOf("used.cc")).toEqual([
      "int clock::at(const kickoff& k) { return 2; } -> clock.at",
      "int clock::hand::turn(const kickoff& k) { return 2; } -> clock.hand.turn",
    ]);
  });

  it.each([
    ["named.cc", "a using declaration of the class", "clock.named"],
    ["medal.cc", "a directive inside a namespace", "medal.pin"],
  ])("pairs in %s: %s", (file, _what, member) => {
    expect(membersOf(file)).toEqual([expect.stringMatching(new RegExp(`-> ${member.replace(".", "\\.")}$`))]);
  });

  it("pairs in a file with a syntax error, beside a namesake class of a file it does not include", () => {
    expect(membersOf("torn.cc").map((m) => m.replace(/.* -> /, ""))).toEqual(["clock.torn", "clock.declared"]);
  });

  it.each([
    ["inner.cc", "a directive inside a function's body"],
    ["later.cc", "a directive in a comment and one after the body"],
    ["dead.cc", "a directive in a block no compiler takes"],
    ["real.cc", "a real namespace of the class's name"],
    ["unseen.cc", "a class of a header the file does not include"],
  ])("pairs nothing in %s: %s", (file) => {
    expect(membersOf(file)).toEqual([]);
  });

  it("takes no specialization for the template's body, but where the template has none", () => {
    expect(membersOf("box.cc")).toEqual([
      "int box<T>::put(const kickoff& k) { return 2; } -> box.put",
      "int box<T>::turn(const kickoff& k) { return 2; } -> box.turn",
      "int box<T>::make(const kickoff& k) { return 2; } -> box.make",
      "int box<kickoff>::only(const kickoff& k) { return 3; } -> box.only",
    ]);
  });
});
