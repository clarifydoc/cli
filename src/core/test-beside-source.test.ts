/**
 * A test file that sits beside its source (`club_test.c`, `club_test.cc`, `club_spec.lua`, a Fortran `test_club.f90`)
 * is read as a test file, so the code it calls reads tested. A name at the repository's top (`tree_test.c`) is a program
 * of the library, not a test, and `test_*.c` names production code too: neither is a test file.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { fileTestVerdict, testVerdictContext } from "./test-functions.js";
import { isTestFile } from "./test-file-detector.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

describe("test files beside their source: the name rule", () => {
  it.each([
    ["garage/car_test.c", "c"],
    ["garage/car_unittest.c", "c"],
    ["garage/club_test.cc", "cpp"],
    ["garage/club_unittest.cpp", "cpp"],
    ["league/club_test.cxx", "cpp"],
    ["lua/cmp/matcher_spec.lua", "lua"],
    ["matcher_spec.lua", "lua"],
  ] as const)("flags %s", (path, language) => {
    expect(isTestFile(path, language)).toBe(true);
  });

  it.each([
    ["tree_test.c", "c"], // at the repository's top: a production program
    ["unit_test.c", "c"],
    ["club_test.cc", "cpp"],
    ["garage/test_car.c", "c"], // `test_*.c` is production code in the corpus
    ["garage/car_tests.c", "c"],
    ["garage/latest.c", "c"],
    ["garage/car_test.h", "c"],
    ["lua/cmp/matcher.lua", "lua"],
  ] as const)("does not flag %s", (path, language) => {
    expect(isTestFile(path, language)).toBe(false);
  });
});

let dir = "";
const files: Record<string, string> = {
  "garage/car.h": "int car_park(int bay);\nint car_scrap(int bay);\n",
  "garage/car.c": '#include "car.h"\nint car_park(int bay) { return bay + 1; }\nint car_scrap(int bay) { return 0; }\n',
  "garage/car_test.c": [
    "#include <assert.h>",
    '#include "car.h"',
    "static void park_test(void) { assert(car_park(2) == 3); }",
    "int main(void) { park_test(); return 0; }",
    "",
  ].join("\n"),
  // The decoy: a program of the library at its top, with a header and a twin of its own.
  "tree.h": "int tree_grow(int rings);\n",
  "tree.c": '#include "tree.h"\nint tree_grow(int rings) { return rings + 1; }\n',
  "tree_test.c": '#include "tree.h"\nint main(void) { return tree_grow(3) == 4 ? 0 : 1; }\n',
  // A production function that happens to share a macro's name and shape is no test.
  "league/queue.cc": "int TEST(Suite one, Name two) { return 1; }\n",
  "league/club.h": "class Club { public: int park(int bay); int scrap(int bay); };\n",
  "league/club.cc": '#include "club.h"\nint Club::park(int bay) { return bay + 1; }\nint Club::scrap(int bay) { return 0; }\n',
  "league/club_test.cc": [
    '#include "gtest/gtest.h"',
    '#include "club.h"',
    "TEST(ClubTest, Parks) { Club club; EXPECT_EQ(club.park(2), 3); }",
    "TEST_F(ClubFixture, ParksAgain) { Club club; EXPECT_EQ(club.park(3), 4); }",
    "",
  ].join("\n"),
  "pitch/club.f90": [
    "module club",
    "  implicit none",
    "  integer :: slots(3)",
    "contains",
    "  function park(n) result(r)",
    "    integer, intent(in) :: n",
    "    integer :: r",
    "    r = n + 1",
    "  end function park",
    "  subroutine scrap(n)",
    "    integer, intent(inout) :: n",
    "    n = 0",
    "  end subroutine scrap",
    "end module club",
    "",
  ].join("\n"),
  "pitch/test_club.f90": [
    "program test_club",
    "  use club, only: park, slots",
    "  implicit none",
    "  integer :: n",
    "  n = park(2)",
    "  if (slots(1) /= 0) error stop",
    "  if (n /= 3) error stop",
    "end program test_club",
    "",
  ].join("\n"),
  // A header's definition lives only in a test body under `tests/`: production code must not link into it.
  "include/kick.h": "int kick(int x);\n",
  "src/main.c": '#include "../include/kick.h"\nint main(void) { return kick(2); }\n',
  "tests/kick.c": '#include "../include/kick.h"\nint kick(int x) { return x + 1; }\n',
  "lua/club.lua": "local M = {}\nfunction M.park(bay) return bay + 1 end\nfunction M.scrap(bay) return 0 end\nreturn M\n",
  "lua/club_spec.lua": [
    "local club = require('club')",
    "describe('club', function()",
    "  it('parks', function()",
    "    assert.are.equal(3, club.park(2))",
    "  end)",
    "end)",
    "",
  ].join("\n"),
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "clarifydoc-test-beside-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
}, 180_000);
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function verdicts(): Promise<{ summary: ProjectAnalysis; by: Record<string, { state: string; basis: string[] }> }> {
  const summary: ProjectAnalysis = await loadReportSummary(join(dir, "out"));
  const ctx = testVerdictContext(summary);
  const by: Record<string, { state: string; basis: string[] }> = {};
  for (const path of Object.keys(files).filter((p) => /\.(c|cc|lua|f90)$/.test(p))) {
    const file = JSON.parse(await readFile(join(dir, "out", `${path}.json`), "utf-8")) as FileAnalysis;
    const v = fileTestVerdict(summary, path, file, ctx);
    by[path] = { state: v.state, basis: v.basis };
  }
  return { summary, by };
}

describe("test files beside their source: the verdicts", () => {
  it("reads the three files as test files and the code they call as tested", async () => {
    const { by } = await verdicts();
    expect(by["garage/car_test.c"]!.state).toBe("test_file");
    expect(by["league/club_test.cc"]!.state).toBe("test_file");
    expect(by["lua/club_spec.lua"]!.state).toBe("test_file");
    expect(by["garage/car.c"]!.state).toBe("tested");
    expect(by["league/club.cc"]!.state).toBe("tested");
    expect(by["lua/club.lua"]!.state).toBe("tested");
  });

  it("leaves a production program named like a test, at the top of the repository, untested", async () => {
    const { by } = await verdicts();
    expect(by["tree_test.c"]!.state).toBe("untested");
    expect(by["tree.c"]!.state).toBe("untested");
  });

  it("marks each googletest macro a case of its suite, and the test names reach the blast radius", async () => {
    const { summary } = await verdicts();
    const rows = summary.testFunctions?.["league/club_test.cc"] ?? [];
    expect(rows.map((r) => [r.kind, r.title, r.path])).toEqual([
      ["case", "Parks", ["ClubTest"]],
      ["case", "ParksAgain", ["ClubFixture"]],
    ]);
    const club = summary.blastRadius?.find((b) => b.filePath === "league/club.cc");
    expect(club?.tests?.sample.map((t) => t.file)).toContain("league/club_test.cc");
  });
});

describe("a Fortran test program that `use`s a module", () => {
  it("calls the module's function by the name it imports, and never an array of the module", async () => {
    const { summary, by } = await verdicts();
    expect(by["pitch/test_club.f90"]!.state).toBe("test_file");
    expect(by["pitch/club.f90"]!.state).toBe("tested");
    const links = (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "pitch/test_club.f90" && l.relation === "calls");
    expect(links.map((l) => `${l.targetFile}::${l.targetSymbol}`)).toEqual(["pitch/club.f90::park"]);
    const club = summary.blastRadius?.find((b) => b.filePath === "pitch/club.f90");
    expect(club?.tests?.sample.map((t) => t.file)).toContain("pitch/test_club.f90");
  });
});

describe("a plugin's test file names do not replace the test folders", () => {
  it("never links production code into a body under tests/", async () => {
    const { summary } = await verdicts();
    const links = (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "src/main.c" && l.targetFile === "tests/kick.c");
    expect(links).toEqual([]);
  });

  it("marks a test macro only in a test file", async () => {
    const { summary } = await verdicts();
    expect(Object.keys(summary.testFunctions ?? {}).filter((f) => f.endsWith(".cc"))).toEqual(["league/club_test.cc"]);
  });
});
