import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";
import { declaredNamespaces, namespacesByLine } from "./classes.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

/** A file as the parse reads it (`antlr`) or as the patterns do (`regex`). */
const readers = {
  antlr: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" }),
  regex: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" }),
};

const linksOf = (read: (src: string, rel: string) => FileAnalysis, files: Record<string, string>) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)))
    .filter((l) => !l.navigational)
    .map((l) => `${l.sourceFile}:${l.sourceLine} ${l.callName} -> ${l.targetFile}:${l.targetLine} ${l.targetSymbol}`)
    .sort();

/**
 * A capitalized name written through a lowercase namespace (`league::FlushScores()`) keeps its qualifier: a namesake
 * in a namespace nearer the caller (`league::match_internal::FlushScores`) is not taken for it, and a class of that
 * namespace (`league::Club(3)`) is still its construction (real-repo FP shape: a public wrapper calling the internal
 * function of its name, and the internal code calling the public one back).
 */
const SCORES_H = `#pragma once
namespace league {
namespace match_internal {
void FlushScores();
void AddScore(int score);
}  // namespace match_internal
}  // namespace league
`;
const SCORES_CC = `#include "scores.h"
namespace league {
namespace match_internal {
void FlushScores() {}
void AddScore(int score) {}
void Report(int level) {
  league::FlushScores();
  league::Club club = league::Club(level);
}
}  // namespace match_internal
}  // namespace league
`;
const REGISTRY_H = `#pragma once
#include "scores.h"
namespace league {
class Club {
 public:
  explicit Club(int id);
};
inline void FlushScores() { match_internal::FlushScores(); }
inline void AddScore(int score) { match_internal::AddScore(score); }
}  // namespace league
`;
const CLUB_CC = `#include "registry.h"
namespace league {
Club::Club(int id) {}
}  // namespace league
`;
const REFEREE_CC = `#include "registry.h"
namespace referee {
void Whistle() {
  league::FlushScores();
  league::match_internal::FlushScores();
  auto club = league::Club(7);
  auto other = new league::Club(8);
}
}  // namespace referee
`;

describe.each(Object.entries(readers))("C++ capitalized names behind a namespace (%s)", (reader, read) => {
  it("keeps the namespace of a capitalized call, so the nearer namesake is not its target", () => {
    expect(linksOf(read, { "src/scores.h": SCORES_H, "src/scores.cc": SCORES_CC, "src/registry.h": REGISTRY_H, "src/club.cc": CLUB_CC, "src/referee.cc": REFEREE_CC })).toEqual([
      "src/referee.cc:4 league.FlushScores -> src/registry.h:8 FlushScores",
      "src/referee.cc:5 match_internal.FlushScores -> src/scores.cc:4 FlushScores",
      "src/referee.cc:6 league.Club -> src/club.cc:3 Club.Club",
      "src/referee.cc:7 Club -> src/club.cc:3 Club.Club",
      "src/registry.h:8 match_internal.FlushScores -> src/scores.cc:4 FlushScores",
      "src/registry.h:9 match_internal.AddScore -> src/scores.cc:5 AddScore",
      "src/scores.cc:7 league.FlushScores -> src/registry.h:8 FlushScores",
      "src/scores.cc:8 league.Club -> src/club.cc:3 Club.Club",
    ]);
  });

  it("names `new league::Club(…)` once, by the class", () => {
    const calls = read(REFEREE_CC, "src/referee.cc").functions.find((f) => f.name === "Whistle")!.calls;
    expect(calls.filter((c) => c.line === 7).map((c) => `${c.name}:${c.receiverType}`)).toEqual(["Club:league::Club"]);
  });

  it("reads each of two namespaces' namesakes in one header by the namespace written", () => {
    const endian = `#pragma once
namespace league {
namespace home_order {
inline int Load(const char* p) { return p[0]; }
}  // namespace home_order
namespace away_order {
inline int Load(const char* p) { return p[1]; }
}  // namespace away_order
}  // namespace league
`;
    const user = `#include "order.h"
namespace league {
int Kickoff(const char* p) { return home_order::Load(p) + league::away_order::Load(p); }
}  // namespace league
`;
    expect(linksOf(read, { "src/order.h": endian, "src/user.cc": user })).toEqual([
      "src/user.cc:3 away_order.Load -> src/order.h:7 Load",
      "src/user.cc:3 home_order.Load -> src/order.h:4 Load",
    ]);
  });

  it("reaches overloads two files define in the namespace through the one the caller includes", () => {
    const flags = `#pragma once
namespace league {
template <typename T>
inline bool ParseLineup(const char* text, T* dst) { return text != nullptr; }
}  // namespace league
`;
    const clock = `namespace league {
struct Minutes { int n; };
bool ParseLineup(const char* text, Minutes* dst) { return text != nullptr; }
}  // namespace league
`;
    const user = `#include "flags.h"
namespace referee {
bool Read(const char* text, int* goals) { return league::ParseLineup(text, goals); }
}  // namespace referee
`;
    expect(linksOf(read, { "src/flags.h": flags, "src/clock.cc": clock, "src/user.cc": user })).toEqual([
      "src/user.cc:3 league.ParseLineup -> src/flags.h:4 ParseLineup",
    ]);
  });

  it("reads a capitalized call through a class alias as the bare member name, not a namespace's", () => {
    const roster = `#pragma once
namespace league {
template <typename P>
class roster_node {
 public:
  static int SlotSize(int n) { return n * 2; }
};
template <typename P>
class roster {
  using squad_type = roster_node<P>;
 public:
  int Size() const { return squad_type::SlotSize(3); }
};
}  // namespace league
`;
    expect(linksOf(read, { "src/roster.h": roster })).toEqual([
      "src/roster.h:12 SlotSize -> src/roster.h:6 roster_node.SlotSize",
    ]);
  });

  it("keeps both rows of a call through the file's own namespace written with two argument lists", () => {
    const status = `#pragma once
namespace league {
int Fault();
int Fault(const char* why);
}  // namespace league
`;
    const test = `#include "status.h"
namespace league {
int Fault() { return 1; }
int Fault(const char* why) { return 2; }
namespace {
int Check() { return league::Fault() + league::Fault("offside"); }
}  // namespace
}  // namespace league
`;
    // The patterns count no arguments: one row stands for both there, as for any bare call.
    const rows = read(test, "src/status.cc").functions.find((f) => f.name === "Check")!.calls.map((c) => `${c.name}/${c.argCount}`);
    expect(rows).toEqual(reader === "antlr" ? ["Fault/0", "Fault/1"] : ["Fault/undefined"]);
  });

  it("links `league::PositionName(x)` inside a member to the namespace's function, not a namesake member (real-repo FP)", () => {
    const header = `#pragma once
namespace league {
const char* PositionName(int code);
}  // namespace league
`;
    const body = `#include "position.h"
namespace league {
const char* PositionName(int code) { return code ? "custom" : "type"; }
}  // namespace league
`;
    const sheet = `#include "position.h"
namespace league {
class SheetBase {
 public:
  const char* PositionName(int index) const;
};
const char* SheetBase::PositionName(int index) const { return "named"; }
class Sheet : public SheetBase {
 public:
  void Fill(int index, int code);
};
void Sheet::Fill(int index, int code) {
  const char* name = league::PositionName(code);
  const char* match = PositionName(index);
}
}  // namespace league
`;
    const links = linksOf(read, { "src/position.h": header, "src/position.cc": body, "src/sheet.cc": sheet });
    expect(links.filter((l) => l.startsWith("src/sheet.cc:13"))).toEqual(["src/sheet.cc:13 league.PositionName -> src/position.cc:3 PositionName"]);
  });

  it.each(["Check", "check"])("links `league::%s(…)` through `league.h` to the namespace's function, never a namesake member of a class there", (name) => {
    const header = `#pragma once
namespace club {
namespace league {
struct Squad { int size; };
bool ${name}(const Squad& home, const Squad& away);
class Fixture {
 public:
  virtual bool ${name}(int round, int* out) = 0;
  bool CheckBoth(const Squad& home, const Squad& away);
};
class Derby : public Fixture {
 public:
  bool ${name}(int round, int* out) override;
};
}  // namespace league
}  // namespace club
`;
    const body = `#include "league.h"
namespace club {
namespace league {
bool ${name}(const Squad& home, const Squad& away) { return home.size == away.size; }
bool Fixture::CheckBoth(const Squad& home, const Squad& away) {
  return league::${name}(home, away);
}
bool Derby::${name}(int round, int* out) { return round > 0; }
}  // namespace league
}  // namespace club
`;
    const referee = `#include "league.h"
namespace club {
namespace referee {
bool Judge(const league::Squad& home, const league::Squad& away) {
  return league::${name}(home, away);
}
}  // namespace referee
}  // namespace club
`;
    const links = linksOf(read, { "src/league.h": header, "src/league.cc": body, "src/referee.cc": referee });
    expect(links.filter((l) => /^src\/(?:referee\.cc:5|league\.cc:6) /.test(l))).toEqual([
      `src/league.cc:6 league.${name} -> src/league.cc:4 ${name}`,
      `src/referee.cc:5 league.${name} -> src/league.cc:4 ${name}`,
    ]);
  });

  it("keeps a member call on a local named like an included header (`table.Rank()` through `table.h`)", () => {
    const header = `#pragma once
namespace league {
template <class... Ts>
class TableImpl {
 public:
  int Rank() const { return 1; }
};
template <class... Ts>
class Table : public TableImpl<Ts...> {};
}  // namespace league
`;
    const match = `#include "table.h"
class Sheet {
 public:
  Sheet(int round) {
    const L table(round);
    rank_ = table.Rank();
  }
 private:
  using L = league::Table<int, char>;
  int rank_;
};
`;
    const links = linksOf(read, { "src/table.h": header, "src/match.cc": match });
    expect(links.filter((l) => l.startsWith("src/match.cc:6 "))).toEqual(["src/match.cc:6 table.Rank -> src/table.h:6 TableImpl.Rank"]);
  });

  it("types a chain on the result of a capitalized call through a namespace", () => {
    const header = `#pragma once
namespace league {
class Commentary {
 public:
  explicit Commentary(int line);
  int& stream() { return line_; }
 private:
  int line_;
};
Commentary LiveCommentary(int line);
}  // namespace league
`;
    const body = `#include "commentary.h"
namespace league {
Commentary::Commentary(int line) : line_(line) {}
Commentary LiveCommentary(int line) { return Commentary(line); }
}  // namespace league
`;
    const test = `#include "commentary.h"
void Write(int* out) {}
void Check() {
  Write(&league::LiveCommentary(1234).stream());
}
`;
    const links = linksOf(read, { "src/commentary.h": header, "src/commentary.cc": body, "src/commentary_test.cc": test });
    expect(links.filter((l) => l.startsWith("src/commentary_test.cc:4"))).toEqual([
      "src/commentary_test.cc:4 LiveCommentary().stream -> src/commentary.h:6 Commentary.stream",
      "src/commentary_test.cc:4 Write -> src/commentary_test.cc:2 Write",
      "src/commentary_test.cc:4 league.LiveCommentary -> src/commentary.cc:4 LiveCommentary",
    ]);
  });

  it("links a capitalized call through a namespace no project file declares to no namesake", () => {
    const test = `namespace league {
int Pair(int a, int b) { return a + b; }
void CheckPairs() { auto m = testing::Pair(1, 2); }
}  // namespace league
`;
    expect(linksOf(read, { "src/pairs_test.cc": test })).toEqual([]);
  });
});

/** The links made from one file, by target: `line callName -> file:line symbol` without the source file. */
const fromFile = (links: string[], file: string): string[] => links.filter((l) => l.startsWith(`${file}:`)).map((l) => l.slice(file.length + 1));

/**
 * The ways a file writes `namespace league { inline namespace v2 { … } }`, each turning the two heads below into its
 * own spelling: on two lines, the inline one's brace on the next line, both heads on one line, and C++20's nested form.
 */
const INLINE_SPELLINGS: Record<string, (src: string) => string> = {
  "two lines": (src) => src,
  "brace on the next line": (src) => src.replace("inline namespace v2 {\n", "inline namespace v2\n{\n"),
  "one line": (src) => src.replace("namespace league {\ninline namespace v2 {\n", "namespace league { inline namespace v2 {\n"),
  "nested (C++20)": (src) => src.replace("namespace league {\ninline namespace v2 {\n", "namespace league::inline v2 {\n").replace(/}\n}\n$/, "}\n"),
};

/** The 1-based line of `text` in `src`. */
const lineOf = (src: string, text: string): number => src.split("\n").findIndex((l) => l.includes(text)) + 1;

describe.each(Object.entries(readers))("C++ capitalized names behind a namespace, what the namespace holds (%s)", (_reader, read) => {
  const INLINE_H = `#pragma once
namespace league {
inline namespace v2 {
class Club { public: Club(int n); int size() const; };
void FlushScores();
}
}
`;
  const INLINE_CC = `#include "club.h"
namespace league {
inline namespace v2 {
Club::Club(int n) {}
int Club::size() const { return 1; }
void FlushScores() {}
}
}
`;

  describe.each(Object.entries(INLINE_SPELLINGS))("an inline namespace written %s", (_spelling, spell) => {
    const clubH = spell(INLINE_H);
    const clubCc = spell(INLINE_CC);
    const expected = [`-> src/club.cc:${lineOf(clubCc, "Club::Club(")} Club.Club`, `-> src/club.cc:${lineOf(clubCc, "void FlushScores")} FlushScores`];

    it("reaches a class and a function of an inline namespace through the namespace around it", () => {
      const referee = `#include "club.h"
namespace referee {
void Whistle() {
  league::Club c = league::Club(3);
  league::FlushScores();
}
}
`;
      const links = linksOf(read, { "src/club.h": clubH, "src/club.cc": clubCc, "src/referee.cc": referee });
      expect(fromFile(links, "src/referee.cc").map((l) => l.replace(/^\d+ \S+ /, ""))).toEqual(expected);
    });

    it("reaches the inline namespace's class, not a namesake of the caller's namespace", () => {
      const referee = `#include "club.h"
namespace referee {
class Club { public: Club(int n) {} };
void FlushScores() {}
void Whistle() {
  league::Club c = league::Club(3);
  league::FlushScores();
}
}
`;
      const links = linksOf(read, { "src/club.h": clubH, "src/club.cc": clubCc, "src/referee.cc": referee });
      expect(fromFile(links, "src/referee.cc").map((l) => l.replace(/^\d+ \S+ /, ""))).toEqual(expected);
    });

    it("states the inline namespace by its full path", () => {
      expect(read(clubH, "src/club.h").inlineNamespaces).toEqual(["league::v2"]);
    });
  });

  it("files what an inline namespace holds under its full path, in every spelling", () => {
    for (const spell of Object.values(INLINE_SPELLINGS)) {
      const src = spell(INLINE_H);
      expect(namespacesByLine(src.split("\n"))[lineOf(src, "void FlushScores") - 1]).toBe("league::v2");
    }
    expect([...declaredNamespaces(["namespace league::inline v2 {"])]).toEqual(["league", "v2"]);
    // An attribute after the path keeps it whole; an alias opens nothing.
    expect(namespacesByLine(['namespace league __attribute__((visibility("default"))) {', "void FlushScores();", "}"])[1]).toBe("league");
    expect(namespacesByLine(["namespace league {", "namespace fixtures = pitch;", "void FlushScores();", "}"])[2]).toBe("league");
  });

  it("states no inline namespace for a plain one, an alias or a macro body", () => {
    const src = `#pragma once
namespace league {
namespace v2 {
void FlushScores();
}
namespace fixtures = league::v2;
}
#define LEAGUE_VERSION_BEGIN \\
  inline namespace LEAGUE_VERSION {
#define LEAGUE_VERSION_END }
`;
    expect(read(src, "src/plain.h").inlineNamespaces).toBeUndefined();
  });

  it("constructs a class a using-declaration brings into the namespace written", () => {
    const pitchH = `#pragma once
namespace pitch {
class Ground { public: Ground(int n); };
void MarkLines();
}
namespace league {
using pitch::Ground;
using pitch::MarkLines;
}
`;
    const pitchCc = `#include "pitch.h"
namespace pitch {
Ground::Ground(int n) {}
void MarkLines() {}
}
`;
    const referee = `#include "pitch.h"
namespace referee {
void Whistle() {
  league::Ground g = league::Ground(3);
  league::MarkLines();
}
}
`;
    const links = linksOf(read, { "src/pitch.h": pitchH, "src/pitch.cc": pitchCc, "src/referee.cc": referee });
    expect(fromFile(links, "src/referee.cc").map((l) => l.replace(/^\d+ \S+ /, ""))).toEqual([
      "-> src/pitch.cc:3 Ground.Ground",
      "-> src/pitch.cc:4 MarkLines",
    ]);
  });

  it("constructs a class nested in a lowercase class at its constructor's out-of-line definition", () => {
    const garageH = `#pragma once
namespace league {
class match_engine {
 public:
  class Whistle {
   public:
    Whistle(int n);
  };
};
}
`;
    const garageCc = `#include "garage.h"
namespace league {
match_engine::Whistle::Whistle(int n) {}
}
`;
    const referee = `#include "garage.h"
namespace referee {
void Blow() {
  auto w = league::match_engine::Whistle(3);
}
}
namespace league {
void Toot() {
  auto w = match_engine::Whistle(4);
}
}
`;
    const links = linksOf(read, { "src/garage.h": garageH, "src/garage.cc": garageCc, "src/referee.cc": referee });
    expect(fromFile(links, "src/referee.cc").map((l) => l.replace(/^(\d+) \S+ /, "$1 "))).toEqual([
      "4 -> src/garage.cc:3 Whistle.Whistle",
      "9 -> src/garage.cc:3 Whistle.Whistle",
    ]);
  });
});

describe("C++ construction through a namespace, by argument count", () => {
  it("constructs through a constructor whose parameters take the argument count", () => {
    const clubH = `#pragma once
namespace league {
struct Minutes { int n; };
struct Moment { int t; };
class Club {
 public:
  explicit Club(Moment t);
  explicit Club(Minutes d);
  constexpr Club() : rep_(0) {}
 private:
  int rep_;
};
}
`;
    const clubCc = `#include "club.h"
namespace league {
Club::Club(Moment t) : rep_(t.t) {}
Club::Club(Minutes d) : rep_(d.n) {}
}
`;
    const test = `#include "club.h"
namespace referee {
void Use(const league::Club& c);
TEST(ClubTest, Builds) {
  Use(league::Club(league::Minutes{90}));
}
void Kick(league::Minutes m) {
  Use(league::Club(m));
  Use(league::Club(m, 2));
}
}
`;
    // Never `Club()` (club.h:9), which takes no argument, though a member lookup meets it first: a one-argument
    // constructor of the part that defines them (the two tie for an argument of unknown type), and for the two-argument
    // call, which no constructor takes, none.
    const links = linksOf(readers.antlr, { "src/club.h": clubH, "src/club.cc": clubCc, "src/referee_test.cc": test });
    expect(fromFile(links, "src/referee_test.cc").filter((l) => l.includes("Club.Club"))).toEqual([
      "5 league.Club -> src/club.cc:3 Club.Club",
      "8 league.Club -> src/club.cc:4 Club.Club",
    ]);
  });
});

describe("a namespace-relative call from a method", () => {
  it.each(Object.entries(readers))("is looked up from the namespace of the method's class outwards (%s, real-repo FP)", (_, read) => {
    const links = linksOf(read, {
      "league/order.h": `#pragma once
namespace league {
namespace home_order {
inline int Flip(int x) { return x; }
}  // namespace home_order
namespace away_order {
inline int Flip(int x) { return -x; }
}  // namespace away_order
}  // namespace league
`,
      "league/cup/draw.h": `#pragma once
#include "league/order.h"
namespace league {
namespace cup_internal {
class Draw {
 public:
  int seed(int v) { return home_order::Flip(v); }
};
}  // namespace cup_internal
}  // namespace league
`,
    }).filter((l) => l.includes("Flip"));
    expect(links).toEqual(["league/cup/draw.h:7 home_order.Flip -> league/order.h:4 Flip"]);
  });
});
