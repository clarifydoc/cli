/**
 * A call written through the file's own namespace (`league::query(ex, prop)` inside `namespace league`) is read back to
 * its bare name, but a namespace lookup finds no class member: a method `steward::query` of the same file is never its
 * target, while a class of that name is still constructed (`league::card(x)`). Inside a class the call keeps its
 * written path (`league.card`); at namespace scope it is read back to `card`. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const STEWARD = `#pragma once
namespace league {
class steward_base {
 public:
  template <typename Ex>
  static int ask(const Ex& ex, int prop) {
    return league::query(ex, prop);
  }
  static int send(int x) { return league::card(x); }
  int count(int x) const { return tally(x); }
  int tally(int x) const { return x; }
};
class steward : public steward_base {
 public:
  int query(int prop) const { return prop; }
};
class card {
 public:
  card(int x) {}
};
inline int whistle(int p) { return league::query(p, p) + league::card(p).x; }
}  // namespace league
`;

describe("C++ call through the file's own namespace", () => {
  it("links no class member of the name, and still constructs a class", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "steward.h": STEWARD });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "steward.h");
      expect(links.map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol}`).sort()).toEqual([
        "steward_base.count tally -> steward_base.tally",
        "steward_base.send league.card -> card.card",
        "whistle card -> card.card",
      ]);
    } finally {
      await scan.done();
    }
  });
});
