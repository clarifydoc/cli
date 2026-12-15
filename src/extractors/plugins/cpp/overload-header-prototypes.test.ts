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
});
