import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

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
 * A capitalized name written through a lowercase namespace (`league::FlushSinks()`) keeps its qualifier: a namesake
 * in a namespace nearer the caller (`league::log_internal::FlushSinks`) is not taken for it, and a class of that
 * namespace (`league::Club(3)`) is still its construction (real-repo FP shape: a public wrapper calling the internal
 * function of its name, and the internal code calling the public one back).
 */
const SINKS_H = `#pragma once
namespace league {
namespace log_internal {
void FlushSinks();
void AddSink(int sink);
}  // namespace log_internal
}  // namespace league
`;
const SINKS_CC = `#include "sinks.h"
namespace league {
namespace log_internal {
void FlushSinks() {}
void AddSink(int sink) {}
void Report(int level) {
  league::FlushSinks();
  league::Club club = league::Club(level);
}
}  // namespace log_internal
}  // namespace league
`;
const REGISTRY_H = `#pragma once
#include "sinks.h"
namespace league {
class Club {
 public:
  explicit Club(int id);
};
inline void FlushSinks() { log_internal::FlushSinks(); }
inline void AddSink(int sink) { log_internal::AddSink(sink); }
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
  league::FlushSinks();
  league::log_internal::FlushSinks();
  auto club = league::Club(7);
  auto other = new league::Club(8);
}
}  // namespace referee
`;

describe.each(Object.entries(readers))("C++ capitalized names behind a namespace (%s)", (reader, read) => {
  it("keeps the namespace of a capitalized call, so the nearer namesake is not its target", () => {
    expect(linksOf(read, { "src/sinks.h": SINKS_H, "src/sinks.cc": SINKS_CC, "src/registry.h": REGISTRY_H, "src/club.cc": CLUB_CC, "src/referee.cc": REFEREE_CC })).toEqual([
      "src/referee.cc:4 league.FlushSinks -> src/registry.h:8 FlushSinks",
      "src/referee.cc:5 log_internal.FlushSinks -> src/sinks.cc:4 FlushSinks",
      "src/referee.cc:6 league.Club -> src/club.cc:3 Club.Club",
      "src/referee.cc:7 Club -> src/club.cc:3 Club.Club",
      "src/registry.h:8 log_internal.FlushSinks -> src/sinks.cc:4 FlushSinks",
      "src/registry.h:9 log_internal.AddSink -> src/sinks.cc:5 AddSink",
      "src/sinks.cc:7 league.FlushSinks -> src/registry.h:8 FlushSinks",
      "src/sinks.cc:8 league.Club -> src/club.cc:3 Club.Club",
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
inline bool ParseFlag(const char* text, T* dst) { return text != nullptr; }
}  // namespace league
`;
    const clock = `namespace league {
struct Minutes { int n; };
bool ParseFlag(const char* text, Minutes* dst) { return text != nullptr; }
}  // namespace league
`;
    const user = `#include "flags.h"
namespace referee {
bool Read(const char* text, int* goals) { return league::ParseFlag(text, goals); }
}  // namespace referee
`;
    expect(linksOf(read, { "src/flags.h": flags, "src/clock.cc": clock, "src/user.cc": user })).toEqual([
      "src/user.cc:3 league.ParseFlag -> src/flags.h:4 ParseFlag",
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

  it("links `league::SectionName(x)` inside a member to the namespace's function, not a namesake member (real-repo FP)", () => {
    const header = `#pragma once
namespace league {
const char* SectionName(int code);
}  // namespace league
`;
    const body = `#include "section.h"
namespace league {
const char* SectionName(int code) { return code ? "custom" : "type"; }
}  // namespace league
`;
    const dump = `#include "section.h"
namespace league {
class DumpBase {
 public:
  const char* SectionName(int index) const;
};
const char* DumpBase::SectionName(int index) const { return "named"; }
class Dump : public DumpBase {
 public:
  void Begin(int index, int code);
};
void Dump::Begin(int index, int code) {
  const char* name = league::SectionName(code);
  const char* match = SectionName(index);
}
}  // namespace league
`;
    const links = linksOf(read, { "src/section.h": header, "src/section.cc": body, "src/dump.cc": dump });
    expect(links.filter((l) => l.startsWith("src/dump.cc:13"))).toEqual(["src/dump.cc:13 league.SectionName -> src/section.cc:3 SectionName"]);
  });

  it("types a chain on the result of a capitalized call through a namespace", () => {
    const header = `#pragma once
namespace league {
class Streamer {
 public:
  explicit Streamer(int line);
  int& stream() { return line_; }
 private:
  int line_;
};
Streamer InfoStreamer(int line);
}  // namespace league
`;
    const body = `#include "streamer.h"
namespace league {
Streamer::Streamer(int line) : line_(line) {}
Streamer InfoStreamer(int line) { return Streamer(line); }
}  // namespace league
`;
    const test = `#include "streamer.h"
void Write(int* out) {}
void Check() {
  Write(&league::InfoStreamer(1234).stream());
}
`;
    const links = linksOf(read, { "src/streamer.h": header, "src/streamer.cc": body, "src/streamer_test.cc": test });
    expect(links.filter((l) => l.startsWith("src/streamer_test.cc:4"))).toEqual([
      "src/streamer_test.cc:4 InfoStreamer().stream -> src/streamer.h:6 Streamer.stream",
      "src/streamer_test.cc:4 Write -> src/streamer_test.cc:2 Write",
      "src/streamer_test.cc:4 league.InfoStreamer -> src/streamer.cc:4 InfoStreamer",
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
