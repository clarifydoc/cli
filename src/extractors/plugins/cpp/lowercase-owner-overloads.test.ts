/**
 * The overloads of a lowercase class whose bodies stand partly in the header and partly in a source file
 * (`int match_clock::at(const kickoff& k) const {…}`): the source file alone reads that qualifier as a namespace, the header
 * declares it as the class's member, so a call chooses among all of them, never the header's one body whatever it passes.
 * (real-repo FP)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanFiles } from "../../../core/scan-testkit.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";
import { collectHeaderPairs } from "./header-pairs.js";

const HEADER = `#pragma once
namespace league {
template <typename D> struct moment { D since; };
struct seconds {};
struct kickoff { explicit kickoff(int slot); };
struct whistle { int tone; };
class match_clock {
 public:
  match_clock() = default;
  int at(const moment<seconds>& m) const;
  template <typename D>
  int at(const moment<D>& m) const { return at(split(m).first); }
  int at(const kickoff& k) const;
  int pass(int n, int m = 2) { return n; }
  int pass(const kickoff& k, int m = 3);
  int peek(int n) { return n; }
  int peek(int n) const;
  int run(const kickoff& k) { return 1; }
  int run(const whistle& w);
  int stop(const kickoff& k) { return 1; }
  int stop(const whistle& w);
  int wind(const kickoff& k) const;
  template <typename D> int wind(const D* d) const { return 1; }
};
class big_clock : public match_clock {
 public:
  int size() const { return 1; }
};
}  // namespace league
`;
const BODY = `#include "clock.h"
namespace league {
int match_clock::at(const moment<seconds>& m) const { return 1; }
int match_clock::at(const kickoff& k) const { return 2; }
int match_clock::pass(const kickoff& k, int m) { return m; }
int match_clock::peek(int n) const { return 3; }
int match_clock::wind(const kickoff& k) const { return 4; }
}  // namespace league
`;
const PLATFORM = (n: number) => `#include "clock.h"
int league::match_clock::run(const whistle& w) { return ${n}; }
`;
const NAMESPACE = `#include "clock.h"
namespace rally {
namespace match_clock {
int stop(const league::whistle& w) { return 9; }
}
}  // namespace rally
`;
const SEASON = `#include "clock.h"
namespace league {
class Season {
 public:
  void Direct(int day);
  void Braced(int day);
  void Exact();
  void Unknown(int day);
  void Inherited(int day);
  void Defaults(int day);
  void Binding(const match_clock& fixed);
  void Platforms(const whistle& w);
  void Namesake(const whistle& w);
  void Pointer(const kickoff* p);
 private:
  match_clock clock_;
  big_clock big_;
};
void Season::Direct(int day) {
  const league::kickoff first(day);
  clock_.at(first);
}
void Season::Braced(int day) {
  const kickoff second{day};
  clock_.at(second);
}
void Season::Exact() {
  moment<seconds> tick;
  clock_.at(tick);
}
void Season::Unknown(int day) {
  const auto now = epoch() + day;
  clock_.at(now);
}
void Season::Inherited(int day) {
  kickoff third(day);
  big_.at(third);
}
void Season::Defaults(int day) {
  kickoff fourth(day);
  clock_.pass(fourth);
  clock_.pass(1);
}
void Season::Binding(const match_clock& fixed) {
  clock_.peek(1);
  fixed.peek(1);
}
void Season::Platforms(const whistle& w) {
  clock_.run(w);
}
void Season::Pointer(const kickoff* p) {
  clock_.wind(p);
}
void Season::Namesake(const whistle& w) {
  clock_.stop(w);
}
}  // namespace league
`;
const FILES: Record<string, string> = {
  "CMakeLists.txt": "project(league)\n",
  "clock.h": HEADER,
  "clock_lookup.cc": BODY,
  "clock_posix.cc": PLATFORM(1),
  "clock_win.cc": PLATFORM(2),
  "rally.cc": NAMESPACE,
  "season.cc": SEASON,
};

describe("overloads of a lowercase class defined out of line", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => { scan = await scanFiles(FILES); });
  afterAll(() => scan.done());

  /** What the call on the line holding `marker` links: the target's text, the tie's size in front. */
  const linksAt = (file: string, marker: string): string[] => {
    const line = FILES[file]!.split("\n").findIndex((l) => l.includes(marker)) + 1;
    expect(line, marker).toBeGreaterThan(0);
    return (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.sourceLine === line && l.strategy !== "header-pair")
      .map((l) => `${l.confidence === "AMBIGUOUS" ? `${l.overloadsFit}: ` : ""}${l.targetFile}: ${FILES[l.targetFile]!.split("\n")[l.targetLine - 1]!.trim()}`);
  };

  it.each([
    ["clock_.at(first)", "a local built with parentheses"],
    ["clock_.at(second)", "a local built with braces"],
    ["big_.at(third)", "an inherited member"],
  ])("takes %s to the overload of the argument's class: %s", (marker) => {
    expect(linksAt("season.cc", marker)).toEqual(["clock_lookup.cc: int match_clock::at(const kickoff& k) const { return 2; }"]);
  });

  it("prefers the overload of exactly the argument's type over the template", () => {
    expect(linksAt("season.cc", "clock_.at(tick)")).toEqual(["clock_lookup.cc: int match_clock::at(const moment<seconds>& m) const { return 1; }"]);
  });

  it("ties all of them for an argument of an unknown type", () => {
    expect(linksAt("season.cc", "clock_.at(now)")).toEqual(["3: clock.h: int at(const moment<D>& m) const { return at(split(m).first); }"]);
    expect(linksAt("clock.h", "at(split(m).first)")).toEqual(["3: clock.h: int at(const moment<D>& m) const { return at(split(m).first); }"]);
  });

  it("counts the defaults the class declares", () => {
    expect(linksAt("season.cc", "clock_.pass(fourth)")).toEqual(["clock_lookup.cc: int match_clock::pass(const kickoff& k, int m) { return m; }"]);
    expect(linksAt("season.cc", "clock_.pass(1)")).toEqual(["clock.h: int pass(int n, int m = 2) { return n; }"]);
  });

  it("tells a const object's overload by the declaration", () => {
    expect(linksAt("season.cc", "clock_.peek(1)")).toEqual(["clock.h: int peek(int n) { return n; }"]);
    expect(linksAt("season.cc", "fixed.peek(1)")).toEqual(["clock_lookup.cc: int match_clock::peek(int n) const { return 3; }"]);
  });

  it("ties the bodies two platform files give one declaration", () => {
    expect(linksAt("season.cc", "clock_.run(w)")).toEqual(["2: clock_posix.cc: int league::match_clock::run(const whistle& w) { return 1; }"]);
  });

  it("keeps a pointer on the header's template, which the source file's overload of the class cannot take", () => {
    expect(linksAt("season.cc", "clock_.wind(p)")).toEqual(["clock.h: template <typename D> int wind(const D* d) const { return 1; }"]);
  });

  it("joins the class's member and the function that defines it, for a reader asking by either name", () => {
    const pairs = (scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "header-pair" && l.sourceSymbol.includes("pass"));
    expect(pairs.map((l) => `${l.callName}: ${l.sourceFile} ${l.sourceSymbol} -> ${l.targetFile} ${l.targetSymbol}${l.navigational ? "" : " counted"}`).sort()).toEqual([
      "declaration: clock_lookup.cc pass -> clock.h match_clock.pass(const kickoff&,int)",
      "definition: clock.h match_clock.pass(const kickoff&,int) -> clock_lookup.cc pass",
    ]);
  });

  it("takes no function of a real namespace of the class's name", () => {
    expect(linksAt("season.cc", "clock_.stop(w)").filter((l) => l.startsWith("rally.cc"))).toEqual([]);
  });
});

describe("a function of a namespace paired with the lowercase class it belongs to", () => {
  /** The pass over files read apart, each after `mark`: the analyses by path. */
  const paired = async (files: Record<string, string>, mark?: (a: FileAnalysis) => void): Promise<Record<string, FileAnalysis>> => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-cpp-member-"));
    try {
      const read: Record<string, FileAnalysis> = {};
      for (const [name, text] of Object.entries(files)) {
        await writeFile(join(dir, name), text);
        read[name] = extractWithRegex(text, name, "cpp", undefined, readCpp(text));
        mark?.(read[name]!);
      }
      await collectHeaderPairs(Object.values(read), { projectRoot: dir, subProjectRoots: [""] });
      return read;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const BAY = `namespace league {
class bay {
 public:
  int park(int slot);
  int park(const char* name);
};
}
`;
  const PARK = `#include "bay.h"
namespace league {
int bay::park(int slot) { return slot; }
}
`;

  it("names the member, and states the class's other overload as one without a body", async () => {
    const read = await paired({ "bay.h": BAY, "bay.cc": PARK });
    expect(read["bay.cc"]!.functions[0]!.pairedWith).toMatchObject({ file: "bay.h", line: 4, member: "bay.park" });
    expect(read["bay.h"]!.classes[0]!.declaredMembers?.map((m) => m.line)).toEqual([5]);
  });

  it("clears a pair an earlier run left where the header no longer declares the member", async () => {
    const read = await paired({ "bay.h": BAY.replace("int park(int slot);", ""), "bay.cc": PARK }, (a) => {
      for (const fn of a.functions) fn.pairedWith = { file: "bay.h", line: 4, member: "bay.park" };
    });
    expect(read["bay.cc"]!.functions[0]!.pairedWith).toBeUndefined();
  });

  it("pairs with neither class of a header declaring it once per condition", async () => {
    const read = await paired({ "bay.h": `#ifdef INDOOR\n${BAY}#else\n${BAY}#endif\n`, "bay.cc": PARK });
    expect(read["bay.h"]!.classes.map((c) => c.name)).toEqual(["bay", "bay"]);
    expect(read["bay.cc"]!.functions[0]!.pairedWith).toBeUndefined();
  });

  it("pairs with neither of two classes of the name in two namespaces of one header", async () => {
    const read = await paired({ "bay.h": `${BAY}${BAY.replace("league", "rally")}`, "bay.cc": PARK });
    expect(read["bay.cc"]!.functions[0]!.pairedWith).toBeUndefined();
  });

  it("pairs with no class of the name in another namespace", async () => {
    const read = await paired({ "bay.h": BAY.replace("league", "rally"), "home.h": BAY, "bay.cc": PARK });
    expect(read["bay.cc"]!.functions[0]!.pairedWith).toBeUndefined();
  });
});
