/**
 * A member defined out of line under a lowercase class name (`whistle whistle::blow(int) {`) is the class's member when
 * the file also defines a constructor or destructor of it (`whistle::whistle() {}`), never a free function of a
 * namespace `whistle`; without that sign in its file it stays the free function the linker pairs with the class.
 * (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
namespace league {
class whistle {
 public:
  whistle();
  whistle blow(int times);
  int query(int prop) const;
};
}  // namespace league
`;
const BODY = `#include "whistle.h"
namespace league {
whistle::whistle() {}
whistle whistle::blow(int times) { return *this; }
int whistle::query(int prop) const { return prop; }
}  // namespace league
`;
const CALLER = `#include "whistle.h"
namespace league {
int referee(whistle& w) {
  w.blow(2);
  return w.query(1);
}
}  // namespace league
`;
const TOOLS = `namespace garage {
int pump(int psi) { return psi; }
void tyre::inflate(int psi) { pump(psi); }
}
`;

describe("C++ out-of-line members of a lowercase class", () => {
  it("reads them as members when the file defines the class's constructor", async () => {
    const [body] = await analyzeEach({ "whistle.cpp": BODY }, { language: "cpp" });
    expect(body!.functions.map((f) => f.name)).toEqual([]);
    expect(body!.classes.map((c) => [c.name, c.methods.map((m) => m.name)])).toEqual([["whistle", ["whistle", "blow", "query"]]]);
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "whistle.h": HEADER, "whistle.cpp": BODY, "referee.cpp": CALLER });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "referee.cpp" && l.callName.startsWith("w."));
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort()).toEqual([
        "w.blow -> whistle.cpp:whistle.blow",
        "w.query -> whistle.cpp:whistle.query",
      ]);
    } finally {
      await scan.done();
    }
  });

  it("keeps a lowercase owner with no constructor in the file a namespace", async () => {
    const [tools] = await analyzeEach({ "tools.cpp": TOOLS }, { language: "cpp" });
    expect(tools!.functions.map((f) => [f.name, f.namespace])).toEqual([["pump", "garage"], ["inflate", "garage::tyre"]]);
    expect(tools!.classes).toEqual([]);
  });

  it("keeps a namespace whose function bears its name a namespace: that definition has a return type", async () => {
    const parse = `#include "tally.h"
int tally::tally(const char* s) { return 0; }
void tally::reset() {}
`;
    const [body] = await analyzeEach({ "tally.cpp": parse }, { language: "cpp" });
    expect(body!.functions.map((f) => [f.name, f.namespace])).toEqual([["reset", "tally"]]);
    expect(body!.classes.map((c) => [c.name, c.methods.map((m) => m.name)])).toEqual([["tally", ["tally"]]]);
  });
});
