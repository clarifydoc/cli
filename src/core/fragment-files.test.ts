import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { claimedFragments } from "./fragment-files.js";
import { includedFragmentPaths } from "../extractors/plugins/cpp/fragment-includes.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/** A league's C++ code with an X-macro table, a spliced body and implementation files, beside decoys of the same extensions. */
const FILES: Record<string, string> = {
  "league/include/league/club.hpp": `#pragma once
namespace league {
class Club {
 public:
  Club() {}
  explicit Club(int rank);
  int points() const;
  void promote();
};
}
#include "league/impl/club.ipp"
`,
  "league/include/league/impl/club.ipp": `#include "league/club.hpp"
namespace league {
inline Club::Club(int rank) { }
inline int Club::points() const { return table(3); }
inline void Club::promote() { }
inline int table(int wins) { return wins * 3; }
}
`,
  "league/include/league/squad.hpp": `#pragma once
namespace league {
template <typename T> class Squad {
 public:
  T captain() const;
};
}
#include "league/impl/squad.tpp"
`,
  "league/include/league/impl/squad.tpp": `namespace league {
template <typename T> T pick(T first) { return first; }
template <typename T> T Squad<T>::captain() const { return pick(T()); }
}
`,
  "league/include/league/standings.def": `#ifndef LEAGUE_STANDING
#error "define LEAGUE_STANDING first"
#endif
LEAGUE_STANDING(Rovers, 1902)
LEAGUE_STANDING(United, 1878)
`,
  "league/src/table.cpp": `#include "league/club.hpp"
enum Standing {
#define LEAGUE_STANDING(name, year) name,
#include "league/standings.def"
#undef LEAGUE_STANDING
};
void body() {
  int total = 0;
#include "pitch_body.inc"
}
void run() { league::Club c; c.promote(); }
void sign() { league::Club d(3); }
`,
  "league/src/pitch_body.inc": `  total += 3;
`,
  // Decoys: a Windows module definition, a make fragment and a Pascal switch file nothing in C includes.
  "winlib/garage.def": `LIBRARY garage
EXPORTS
  ParkCar
  StartEngine
`,
  "winlib/Makefile.inc": `CAR_SOURCES = car.c garage.c
`,
  // The same name twice: the C file's own `config.inc` beside it, and a PHP page's `config.inc` elsewhere.
  "native/main.c": `#include "config.inc"
int main(void) { return 0; }
`,
  "native/config.inc": `#define CLUB_NAME "Rovers"
`,
  "web/index.php": `<?php
require 'config.inc';
echo clubName();
`,
  "web/config.inc": `<?php
function clubName() { return "Rovers"; }
`,
  // A global-scope call inside a namespace function of the same name is the global function's.
  "pitch/global.hpp": `#pragma once
inline int kickoff(int n) { return n; }
`,
  "pitch/league.cpp": `#include "global.hpp"
namespace league {
int kickoff(int n) { return ::kickoff(n); }
}
`,
  "delphi/switches.inc": `{$DEFINE LEAGUE_DEBUG}
`,
  "delphi/Match.pas": `unit Match;
interface
{$I switches.inc}
implementation
end.
`,
};

describe("fragment files (.ipp, .tpp, .inc, .def)", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  let files: string[];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-frag-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
    files = (summary as unknown as { files: string[] }).files;
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads an .ipp as C++: its functions are in the map and its calls are linked", () => {
    expect(files).toContain("league/include/league/impl/club.ipp");
    const link = (summary.symbolLinks ?? []).find((l) => l.sourceFile.endsWith("impl/club.ipp") && l.targetSymbol === "table");
    expect(link?.targetFile).toBe("league/include/league/impl/club.ipp");
  });

  it("reads a .tpp the same way", () => {
    expect(files).toContain("league/include/league/impl/squad.tpp");
    const link = (summary.symbolLinks ?? []).find((l) => l.sourceFile.endsWith("impl/squad.tpp") && l.targetSymbol === "pick");
    expect(link?.targetFile).toBe("league/include/league/impl/squad.tpp");
  });

  it("links a construction to the constructor the header declares and an .ipp defines, never a type of the .ipp", () => {
    const links = (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "league/src/table.cpp" && l.callName === "Club");
    expect(links.length).toBeGreaterThan(0);
    // `Club d(3)` takes the one-argument constructor: its prototype is in the header, its body in the .ipp.
    expect(links.every((l) => l.targetFile === "league/include/league/impl/club.ipp" && l.targetSymbol === "Club.Club")).toBe(true);
  });

  it("reads a .def and an .inc that C++ includes", () => {
    expect(files).toContain("league/include/league/standings.def");
    expect(files).toContain("league/src/pitch_body.inc");
  });

  it("resolves an #include of each fragment to its file", () => {
    const graph = (summary as unknown as { linkGraph?: unknown }).linkGraph;
    expect(graph).toBeDefined();
    const imports = (summary.componentGraph ?? {}) as Record<string, string[]>;
    const edge = (from: string, to: string): boolean => (imports[from] ?? []).includes(to);
    expect(edge("league/src/table.cpp", "league/include/league/standings.def")).toBe(true);
    expect(edge("league/src/table.cpp", "league/src/pitch_body.inc")).toBe(true);
    expect(edge("league/include/league/club.hpp", "league/include/league/impl/club.ipp")).toBe(true);
  });

  it("makes no function or call out of an X-macro table", () => {
    const out = (summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("standings.def"));
    expect(out).toEqual([]);
  });

  it("keeps an .inc its owner reads (PHP) with the owner, though a C file includes an .inc of the same name", () => {
    expect(files).toContain("native/config.inc");
    expect(files).toContain("web/config.inc");
    const link = (summary.symbolLinks ?? []).find((l) => l.sourceFile === "web/index.php" && l.targetSymbol === "clubName");
    expect(link?.targetFile).toBe("web/config.inc");
  });

  it("reads `::kickoff(n)` as the global function, never the namespace function it stands in", () => {
    const links = (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "pitch/league.cpp" && l.callName === "kickoff");
    expect(links.every((l) => l.targetFile !== "pitch/league.cpp")).toBe(true);
  });

  it("leaves files nothing in C includes unread: a module definition, a make fragment, a Pascal switch file", () => {
    expect(files).not.toContain("winlib/garage.def");
    expect(files).not.toContain("winlib/Makefile.inc");
    expect(files).not.toContain("delphi/switches.inc");
  });
});

describe("claimedFragments", () => {
  const includers = [{ relativePath: "a/main.cpp", absolutePath: "/r/a/main.cpp", language: "cpp" as const }];
  const reads: Record<string, string> = {
    "/r/a/main.cpp": `#include "tables/one.def"\n  #  include <vendor/two.inc>\n// #include "three.def"\n`,
    "/r/a/tables/one.def": `#include "inner.def"\n`,
  };
  const read = (p: string): string | null => reads[p] ?? null;

  it("claims what an includer names, through the include directory or beside it, and what a claimed fragment includes", () => {
    const claimed = claimedFragments("/r", ["a/tables/one.def", "a/tables/inner.def", "vendor/two.inc", "b/three.def", "a/other.def"], includers, read);
    expect([...claimed.keys()].sort()).toEqual(["a/tables/inner.def", "a/tables/one.def", "vendor/two.inc"]);
  });

  it("takes the file beside the includer before an include-directory match, and none of two that end alike", () => {
    const here = [{ relativePath: "native/main.c", absolutePath: "/r/native/main.c", language: "c" as const }];
    const r = (p: string): string | null => (p === "/r/native/main.c" ? `#include "config.inc"\n` : null);
    expect([...claimedFragments("/r", ["native/config.inc", "web/config.inc"], here, r).keys()]).toEqual(["native/config.inc"]);
    expect(claimedFragments("/r", ["web/config.inc", "ops/config.inc"], here, r).size).toBe(0);
    expect([...claimedFragments("/r", ["web/config.inc"], here, r).keys()]).toEqual(["web/config.inc"]);
  });

  it("claims nothing when nothing of the family includes a candidate", () => {
    expect(claimedFragments("/r", ["a/tables/one.def"], [], read).size).toBe(0);
    expect(claimedFragments("/r", [], includers, read).size).toBe(0);
  });

  it("reads the written spellings once per extension and never a long whitespace run twice", () => {
    expect(includedFragmentPaths(`#include "a/x.def"\n#include "y.inc"\n`, ".def")).toEqual(["a/x.def"]);
    const started = Date.now();
    includedFragmentPaths(`${" ".repeat(200_000)}#include "x.def"\n${"\t".repeat(200_000)}.def`, ".def");
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
