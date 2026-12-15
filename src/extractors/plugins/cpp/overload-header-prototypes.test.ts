/**
 * A header's prototype is an overload candidate of the header's own calls where the source file including the header
 * defines it: `static_cast<uint64_t>(v)` in an inline wrapper reaches the `uint64_t` overload defined in the `.cc`, a free
 * function or an out-of-line member alike, never the wrapper itself nor a namesake of another namespace.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
#include <cstdint>
namespace league {
bool Record(uint64_t tag, uint64_t value, char* buf);
inline bool Record(uint64_t tag, int64_t value, char* buf) {
  return Record(tag, static_cast<uint64_t>(value), buf);
}
inline bool Record(uint64_t tag, int32_t value, char* buf) {
  return Record(tag, static_cast<uint64_t>(value), buf);
}
bool Stamp(uint64_t tag, uint32_t value, char* buf);
inline bool Stamp(uint64_t tag, int32_t value, char* buf) {
  return Stamp(tag, static_cast<uint32_t>(value), buf);
}
inline bool Score(uint64_t tag, int32_t value, char* buf) { return buf != nullptr; }
inline bool Score(uint64_t tag, uint32_t value, char* buf) {
  return Score(tag, static_cast<uint64_t>(value), buf);
}
struct Garage {
  void park(uint64_t slot);
  void park(int32_t slot) { park(static_cast<uint64_t>(slot)); }
  void park(const char* name) { park(static_cast<uint64_t>(0)); }
};
}  // namespace league
`;

const SOURCE = `#include "ledger.h"
namespace league {
bool Record(uint64_t tag, uint64_t value, char* buf) { return buf != nullptr; }
bool Stamp(uint64_t tag, uint32_t value, char* buf) { return tag > value; }
void Garage::park(uint64_t slot) { slots_ = slot; }
}  // namespace league
namespace referee {
bool Record(uint64_t tag, uint64_t value, char* buf) { return false; }
bool Score(uint64_t tag, uint64_t value, char* buf) { return false; }
}  // namespace referee
`;

describe("C++ header prototypes are overload candidates of the header's calls", () => {
  it("moves a cast's pick onto the definition the prototype declares", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "ledger.h": HEADER, "ledger.cc": SOURCE });
    try {
      const text: Record<string, string[]> = { "ledger.h": HEADER.split("\n"), "ledger.cc": SOURCE.split("\n") };
      const by = (line: number, name: string) => (scan.summary.symbolLinks ?? [])
        .filter((x) => x.sourceFile === "ledger.h" && x.sourceLine === line && x.callName === name && x.relation === "calls")
        .map((x) => `${x.confidence === "AMBIGUOUS" ? "ambiguous: " : ""}${x.targetFile}: ${text[x.targetFile]![x.targetLine - 1]!.trim()}`);
      const record = "ledger.cc: bool Record(uint64_t tag, uint64_t value, char* buf) { return buf != nullptr; }";
      expect(by(6, "Record")).toEqual([record]);
      expect(by(9, "Record")).toEqual([record]);
      // A wrapper of one overload beside the prototype was a link onto itself.
      expect(by(13, "Stamp")).toEqual(["ledger.cc: bool Stamp(uint64_t tag, uint32_t value, char* buf) { return tag > value; }"]);
      // Decoy: the cast names a key the header neither defines nor declares; another namespace's namesake is no candidate.
      expect(by(17, "Score")).toEqual([expect.stringMatching(/^ambiguous: ledger\.h: inline bool Score/)]);
      // An out-of-line member is the class's prototype the same way.
      expect(by(21, "park")).toEqual(["ledger.cc: void Garage::park(uint64_t slot) { slots_ = slot; }"]);
      expect(by(22, "park")).toEqual(["ledger.cc: void Garage::park(uint64_t slot) { slots_ = slot; }"]);
    } finally {
      await scan.done();
    }
  });

  it("leaves a prototype two definitions pair with out of the overloads", async () => {
    const header = `#pragma once
namespace league {
class Table {
 public:
  static Table* Check(Table* table, bool deep = true);
  static const Table* Check(const Table* table,
                            bool deep = true);
};
#ifdef NDEBUG
inline Table* Table::Check(Table* table, bool) { return table; }
inline const Table* Table::Check(const Table* table, bool) { return table; }
#endif
}  // namespace league
`;
    const source = `#include "table.h"
namespace league {
Table* Table::Check(Table* table, bool deep) { return table; }
const Table* Table::Check(const Table* table, bool deep) { return table; }
}  // namespace league
`;
    const test = `#include "table.h"
namespace league {
void standings(Table* table) {
  Table::Check(table);
}
}  // namespace league
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "table.h": header, "table.cc": source, "standings.cc": test });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((x) => x.sourceFile === "standings.cc" && x.callName.endsWith("Check"));
      // A mutable table never reaches the const overload's body through the one prototype line both definitions pair with.
      expect(links.map((x) => `${x.targetFile}:${x.targetLine}`)).not.toContain("table.cc:4");
    } finally {
      await scan.done();
    }
  });

  it("pairs no prototype of another namespace than the definition's, nor one whose header holds the name in two", async () => {
    // The prototype is the other namespace's; the source file defines the referee's namesake.
    const ledger = `#pragma once
#include <cstdint>
namespace league {
bool Record(uint64_t tag, uint64_t value);
inline bool Record(uint64_t tag, int32_t value) {
  return Record(tag, static_cast<uint64_t>(value));
}
}  // namespace league
namespace referee {
inline bool Record(char flag) { return flag != 0; }
}  // namespace referee
`;
    // The prototype is the definition's namespace, the wrapper calling it another one's: unqualified, it sees its own.
    const whistle = `#pragma once
#include <cstdint>
#include <cstring>
namespace league {
inline bool Blow(int32_t v) { return v > 0; }
inline bool Blow(const char* s) {
  return Blow(static_cast<uint64_t>(strlen(s)));
}
}  // namespace league
namespace referee {
bool Blow(uint64_t v);
inline bool Blow(double d) { return d > 1.0; }
}  // namespace referee
`;
    // Every body of the name is the definition's namespace; the prototype alone is another's.
    const card = `#pragma once
#include <cstdint>
namespace league {
bool Mark(uint64_t v);
}  // namespace league
namespace referee {
inline bool Mark(int32_t v) {
  return Mark(static_cast<uint64_t>(v));
}
}  // namespace referee
`;
    const source = `#include "ledger.h"
#include "whistle.h"
#include "card.h"
namespace referee {
bool Mark(uint64_t v) { return v > 2; }
bool Record(uint64_t tag, uint64_t value) { return tag == value; }
bool Blow(uint64_t v) { return v == 7; }
}  // namespace referee
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "ledger.h": ledger, "whistle.h": whistle, "card.h": card, "referee.cc": source });
    try {
      const into = (file: string, line: number, name: string) => (scan.summary.symbolLinks ?? [])
        .filter((x) => x.sourceFile === file && x.sourceLine === line && x.callName === name && x.relation === "calls")
        .map((x) => x.targetFile);
      expect(into("ledger.h", 6, "Record")).not.toContain("referee.cc");
      expect(into("whistle.h", 7, "Blow")).not.toContain("referee.cc");
      expect(into("card.h", 8, "Mark")).not.toContain("referee.cc");
    } finally {
      await scan.done();
    }
  });

  it("makes a header's call onto its own source file's definition no dependency edge", async () => {
    const header = `#pragma once
#include <cstdint>
namespace league {
bool Wash(uint64_t shirt);
inline bool Wash(int32_t shirt) {
  return Wash(static_cast<uint64_t>(shirt));
}
}  // namespace league
`;
    const source = `#include "kit.h"
namespace league {
bool Wash(uint64_t shirt) { return shirt > 3; }
}  // namespace league
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "kit.h": header, "kit.cc": source });
    try {
      const wash = (scan.summary.symbolLinks ?? []).filter((x) => x.sourceFile === "kit.h" && x.sourceLine === 6 && x.callName === "Wash");
      expect(wash.map((x) => `${x.targetFile}:${x.targetLine}`)).toEqual(["kit.cc:3"]);
      // The header ↔ definition join: a trace follows it, the file graph does not (no kit.cc → kit.h → kit.cc cycle).
      expect(wash[0]!.navigational).toBe(true);
      expect(scan.summary.componentGraph["kit.h"] ?? []).not.toContain("kit.cc");
      expect((scan.summary.suggestions ?? []).map((s) => s.message)).not.toContainEqual(expect.stringMatching(/Circular/));
    } finally {
      await scan.done();
    }
  });
});
