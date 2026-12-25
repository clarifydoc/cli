import { describe, it, expect } from "vitest";
import { computeImpactDiff, measuredTestsFor, renderImpactMarkdown, renderImpactText } from "./impact-diff.js";
import { parseUnifiedHunks, symbolsInHunks } from "./changed-symbols.js";
import type { BlastRadiusInfo, ProjectAnalysis, TraceImpactInfo } from "../types/analysis.js";

// ─── fixture ────────────────────────────────────────────────────────────────

const impact = (over: Partial<TraceImpactInfo>): TraceImpactInfo => ({
  screens: [],
  screenCount: 0,
  routes: [],
  routeCount: 0,
  entities: [],
  entityCount: 0,
  queues: [],
  queueCount: 0,
  ...over,
});

const blast = (filePath: string, over: Partial<BlastRadiusInfo> = {}): BlastRadiusInfo => ({
  filePath,
  directDependents: 0,
  transitiveDependents: 0,
  impactScore: 0,
  centrality: 0,
  level: "low",
  affectedFiles: [],
  transitiveFiles: [],
  dependsOn: [],
  exportedSymbols: [],
  changeRisk: "safe",
  maxDepth: 0,
  ...over,
});

const carsScreen = { name: "Cars", file: "web/Cars.vue", route: "/cars" };
const carsRoute = { method: "POST", path: "/api/cars", file: "srv/routes.ts", line: 6 };

/** Two import islands, joined only by HTTP: Cars.vue imports the frontend
 *  api client; routes.ts imports service.ts imports util.ts. */
const summary = {
  files: ["web/Cars.vue", "web/api.ts", "srv/routes.ts", "srv/service.ts", "srv/service.test.ts", "srv/util.ts"],
  componentGraph: {
    "web/Cars.vue": ["web/api.ts"],
    "srv/routes.ts": ["srv/service.ts"],
    "srv/service.test.ts": ["srv/service.ts"],
    "srv/service.ts": ["srv/util.ts"],
  },
  screens: [{ name: "Cars", filePath: "web/Cars.vue", routePath: "/cars" }],
  routeMap: [
    { path: "/api/cars", httpMethod: "POST", kind: "api", handler: "createCar", line: 6, filePath: "srv/routes.ts" },
  ],
  blastRadius: [
    blast("srv/service.ts", {
      changeRisk: "moderate",
      affectedFiles: ["srv/routes.ts", "srv/service.test.ts"],
      transitiveFiles: [],
      traceImpact: impact({
        screens: [carsScreen],
        screenCount: 1,
        routes: [carsRoute],
        routeCount: 1,
        entities: ["cars"],
        entityCount: 1,
      }),
    }),
    blast("srv/util.ts", {
      affectedFiles: ["srv/service.ts"],
      traceImpact: impact({
        screens: [carsScreen],
        screenCount: 1,
        entities: ["cars"],
        entityCount: 1,
      }),
    }),
  ],
} as unknown as ProjectAnalysis;

// ─── computeImpactDiff ──────────────────────────────────────────────────────

describe("computeImpactDiff", () => {
  it("unions cross-tier reach over the changed set and dedupes", () => {
    const r = computeImpactDiff(summary, ["srv/service.ts", "srv/util.ts"]);
    expect(r.changedFiles).toEqual(["srv/service.ts", "srv/util.ts"]);
    expect(r.screens).toEqual([carsScreen]); // same screen from both files → one entry
    expect(r.screenCount).toBe(1);
    expect(r.routes).toEqual([carsRoute]);
    expect(r.entities).toEqual(["cars"]);
    expect(r.truncated).toBe(false);
  });

  it("normalizes separators, ./ prefixes and case when matching changed paths", () => {
    const r = computeImpactDiff(summary, ["srv\\service.ts", "./SRV/UTIL.TS", "docs/readme.md"]);
    expect(r.changedFiles).toEqual(["srv/service.ts", "srv/util.ts"]);
    expect(r.unknownFiles).toEqual(["docs/readme.md"]);
  });

  it("collects dependents (minus the changed set) and the tests to run", () => {
    const r = computeImpactDiff(summary, ["srv/service.ts"]);
    expect(r.dependents).toEqual(["srv/routes.ts", "srv/service.test.ts"]);
    expect(r.tests).toEqual(["srv/service.test.ts"]);
  });

  it("chains end at the NEAREST anchor — a route file on the backend island", () => {
    const r = computeImpactDiff(summary, ["srv/service.ts"]);
    expect(r.chains).toEqual([{ path: ["srv/service.ts", "srv/routes.ts"], endsAt: "route" }]);
  });

  it("chains end at a screen file on the frontend island", () => {
    const r = computeImpactDiff(summary, ["web/api.ts"]);
    expect(r.chains).toEqual([{ path: ["web/api.ts", "web/Cars.vue"], endsAt: "screen" }]);
  });

  it("rolls risk up from blast changeRisk and cross-tier reach", () => {
    const r = computeImpactDiff(summary, ["srv/service.ts"]);
    expect(r.risk.level).toBe("moderate");
    expect(r.risk.reasons.join(" ")).toContain("moderate to change");

    const dangerousSummary = {
      ...(summary as object),
      blastRadius: [
        blast("srv/service.ts", { changeRisk: "dangerous", traceImpact: impact({}) }),
      ],
    } as unknown as ProjectAnalysis;
    expect(computeImpactDiff(dangerousSummary, ["srv/service.ts"]).risk.level).toBe("high");
  });

  it("is low-risk and empty for changed files with no blast presence", () => {
    const r = computeImpactDiff(summary, ["srv/service.test.ts"]);
    expect(r.risk.level).toBe("low");
    expect(r.screenCount).toBe(0);
    expect(r.tests).toEqual(["srv/service.test.ts"]); // the changed test itself
  });

  it("flags truncation when a contributing capped list overflowed", () => {
    const truncSummary = {
      ...(summary as object),
      blastRadius: [
        blast("srv/service.ts", {
          traceImpact: impact({ screens: [carsScreen], screenCount: 20 }), // capped upstream
        }),
      ],
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(truncSummary, ["srv/service.ts"]);
    expect(r.truncated).toBe(true);
  });

  it("carries removed files and the base label through", () => {
    const r = computeImpactDiff(summary, [], { removedFiles: ["old\\gone.ts"], baseLabel: "HEAD~3" });
    expect(r.removedFiles).toEqual(["old/gone.ts"]);
    expect(r.baseLabel).toBe("HEAD~3");
  });
});

// ─── renderers ──────────────────────────────────────────────────────────────

describe("an infra blast row in impact", () => {
  it("rates a changed shared local action by its dependents, without a verdict", () => {
    const s = {
      files: [".github/actions/pit/action.yml"], componentGraph: {}, symbolLinks: [],
      blastRadius: [{ filePath: ".github/actions/pit/action.yml", kind: "infra", directDependents: 10, transitiveDependents: 0, impactScore: 10, centrality: 10, level: "low", affectedFiles: [], transitiveFiles: [], dependsOn: [], exportedSymbols: [], changeRisk: "safe", maxDepth: 1 }],
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(s, [".github/actions/pit/action.yml"]);
    expect(r.risk.level).toBe("high");
    expect(r.risk.reasons.join(" ")).toContain("is an infra file with 10 dependent(s)");
  });
});

describe("impact renderers", () => {
  const r = computeImpactDiff(summary, ["srv/service.ts"], { baseLabel: "HEAD" });

  it("text output leads with risk and lists each tier", () => {
    const text = renderImpactText(r);
    expect(text).toContain("Risk: MODERATE");
    expect(text).toContain("Screens reached (1):");
    expect(text).toContain("Cars  /cars  (web/Cars.vue)");
    expect(text).toContain("POST /api/cars  (srv/routes.ts:6)");
    expect(text).toContain("Tests to run (1):");
    expect(text).toContain("srv/routes.ts → srv/service.ts  [route]");
  });

  it("markdown output is a valid table with backticked values", () => {
    const md = renderImpactMarkdown(r);
    expect(md).toContain("### ClarifyDoc impact — **MODERATE** risk");
    expect(md).toContain("|---|---|");
    expect(md).toContain("`srv/service.ts`");
    expect(md).toContain("`POST /api/cars`");
  });
});

describe("computeImpactDiff — usually changed with", () => {
  it("lists the co-change partners a diff leaves out, strongest first", () => {
    const withHistory = {
      ...summary,
      coChange: [
        { a: "srv/service.ts", b: "web/api.ts", count: 6, score: 0.8, hidden: true },
        { a: "srv/routes.ts", b: "srv/service.ts", count: 3, score: 0.4 },
        { a: "srv/util.ts", b: "web/Cars.vue", count: 3, score: 0.5 },
      ],
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(withHistory, ["srv/service.ts"]);
    expect(r.missingCoChanges).toEqual([
      { file: "web/api.ts", with: "srv/service.ts", count: 6, score: 0.8, hidden: true },
      { file: "srv/routes.ts", with: "srv/service.ts", count: 3, score: 0.4 },
    ]);
    expect(r.risk.reasons.some((x) => x.includes("usually changed with it (web/api.ts)"))).toBe(true);
    expect(renderImpactMarkdown(r)).toContain("Usually changed with");
  });

  it("drops a pair whose other half is a changed file the analysis does not hold, and opens none from such a file", () => {
    const withHistory = {
      ...summary,
      coChange: [
        { a: "i18n/cars_en.ts", b: "srv/service.ts", count: 5, score: 1, hidden: true },
        // A hub file scores high beside every file that rarely changes: alone it says nothing about them.
        { a: "i18n/cars_en.ts", b: "web/api.ts", count: 3, score: 1, hidden: true },
        { a: "srv/routes.ts", b: "srv/service.ts", count: 3, score: 0.4 },
      ],
    } as unknown as ProjectAnalysis;
    const both = computeImpactDiff(withHistory, ["srv/service.ts", "i18n/cars_en.ts"]);
    expect(both.unknownFiles).toEqual(["i18n/cars_en.ts"]);
    expect(both.missingCoChanges).toEqual([{ file: "srv/routes.ts", with: "srv/service.ts", count: 3, score: 0.4 }]);
    expect(both.risk.reasons.join()).not.toContain("leaves out");
    const alone = computeImpactDiff(withHistory, ["i18n/cars_en.ts"]);
    expect(alone.missingCoChanges ?? []).toEqual([]);
    expect(alone.risk.reasons.join()).not.toContain("leaves out");
    // Left out of the change, it is still named.
    expect(computeImpactDiff(withHistory, ["srv/service.ts"]).missingCoChanges?.map((m) => m.file)).toEqual(["i18n/cars_en.ts", "srv/routes.ts"]);
  });
});

describe("computeImpactDiff — owners and reviewers", () => {
  it("names the owner and the authors of a changed file the analysis does not hold", () => {
    const s = {
      ...summary,
      codeOwners: { file: "CODEOWNERS", rules: [{ pattern: "/i18n/", owners: ["@texts"] }] },
      fileChurn: [{ file: "i18n/cars_en.ts", commits: 4, additions: 0, deletions: 0, lastTouched: "", authors: [], authorCount: 1, authorShares: [{ name: "Ana", commits: 4 }] }],
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(s, ["i18n/cars_en.ts", "./i18n/cars_en.ts"]);
    expect(r.changedFiles).toEqual([]);
    expect(r.owners).toEqual([{ owner: "@texts", files: 1 }]);
    expect(r.reviewers).toEqual([{ name: "Ana", files: 1, commits: 4 }]);
  });

  it("counts a move once for an owner of both its paths, whichever of them the analysis holds", () => {
    const s = {
      ...summary,
      codeOwners: { file: "CODEOWNERS", rules: [{ pattern: "/srv/", owners: ["@backend"] }, { pattern: "/web/", owners: ["@screens"] }] },
    } as unknown as ProjectAnalysis;
    const ownersOfMove = (from: string, to: string) => computeImpactDiff(s, [from, to], { renamedFiles: [{ from: `./${from}`, to, similarity: 100 }] }).owners;
    expect(ownersOfMove("srv/util.ts", "srv/tools.ts")).toEqual([{ owner: "@backend", files: 1 }]);
    expect(ownersOfMove("srv/old.ts", "srv/util.ts")).toEqual([{ owner: "@backend", files: 1 }]);
    expect(ownersOfMove("srv/UTIL.ts", "srv/tools.ts")).toEqual([{ owner: "@backend", files: 1 }]);
    // Out of one owner's folder and into the other's: a change to both.
    expect(ownersOfMove("srv/util.ts", "web/util.ts")).toEqual([{ owner: "@backend", files: 1 }, { owner: "@screens", files: 1 }]);
  });

  it("names CODEOWNERS owners and the changed files' authors, the author left out", () => {
    const s = {
      ...summary,
      codeOwners: { file: "CODEOWNERS", rules: [{ pattern: "/srv/", owners: ["@backend"] }] },
      fileChurn: [
        { file: "srv/service.ts", commits: 9, additions: 0, deletions: 0, lastTouched: "", authors: [], authorCount: 3, authorShares: [{ name: "Me", commits: 5 }, { name: "Ana", commits: 3 }, { name: "Bo", commits: 1 }] },
        { file: "srv/util.ts", commits: 2, additions: 0, deletions: 0, lastTouched: "", authors: [], authorCount: 1, authorShares: [{ name: "Bo", commits: 2 }] },
      ],
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(s, ["srv/service.ts", "srv/util.ts"], { author: "me" });
    expect(r.owners).toEqual([{ owner: "@backend", files: 2 }]);
    // Equal commits: the one who knows more of the changed files first.
    expect(r.reviewers).toEqual([{ name: "Bo", files: 2, commits: 3 }, { name: "Ana", files: 1, commits: 3 }]);
  });
});

describe("consumer standing", () => {
  const link = (sf: string, ss: string, tf: string, ts: string, line = 1) =>
    ({ sourceFile: sf, sourceSymbol: ss, sourceLine: line, callName: ts, targetFile: tf, targetSymbol: ts, targetLine: 1, confidence: "EXTRACTED" });
  const withLinks = {
    ...summary,
    files: [...(summary as { files: string[] }).files, "srv/jobs.ts", "srv/report.ts"],
    symbolLinks: [
      link("srv/routes.ts", "createCar", "srv/service.ts", "place", 7),
      link("srv/jobs.ts", "nightly", "srv/service.ts", "place", 3),
      link("srv/report.ts", "monthly", "srv/service.ts", "place", 12),
      link("srv/service.ts", "retry", "srv/service.ts", "place", 40),
      link("srv/service.test.ts", "test_place", "srv/service.ts", "place", 5),
      link("srv/service.test.ts", "test_create", "srv/routes.ts", "createCar", 9),
    ],
    testCoverage: {
      files: [{ file: "srv/report.ts", total: 10, covered: 4, functions: [{ name: "monthly", line: 10, endLine: 20, total: 10, covered: 4 }] }],
    },
  } as unknown as ProjectAnalysis;

  it("says, for each caller of a changed function, whether it was updated, is covered, is a test, or is unverified", () => {
    const r = computeImpactDiff(withLinks, ["srv/service.ts"], {
      symbols: {
        changed: [
          { file: "srv/service.ts", symbol: "place", line: 1, endLine: 30 },
          { file: "srv/service.ts", symbol: "retry", line: 35, endLine: 50 },
        ],
        moduleLevel: [],
      },
    });
    const standing = Object.fromEntries(r.symbolImpact!.direct.map((c) => [c.symbol, [c.standing, c.coveredBy?.symbol]]));
    expect(standing).toEqual({
      createCar: ["covered", "test_create"],
      nightly: ["unverified", undefined],
      monthly: ["covered", undefined],
      retry: ["updated", undefined],
      test_place: ["test", undefined],
    });
    const text = renderImpactText(r);
    expect(text).toContain("1 updated, 2 covered, 1 tests, 1 unverified");
    // The ones to read come first.
    expect(text.indexOf("nightly")).toBeLessThan(text.indexOf("createCar"));
    expect(renderImpactMarkdown(r)).toContain("check: `nightly`");
  });
});

describe("patch coverage", () => {
  it("lists the changed lines the coverage report says no test ran", () => {
    const withCoverage = {
      ...summary,
      testCoverage: { sources: [], total: 20, covered: 12, unmatched: [], files: [{ file: "srv/service.ts", total: 20, covered: 12, uncovered: "4-6,15-18" }] },
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(withCoverage, ["srv/service.ts"], {
      symbols: { changed: [], moduleLevel: ["srv/service.ts"], hunks: new Map([["srv/service.ts", [[3, 5], [16, 16], [30, 31]] as const]]) },
    });
    expect(r.patchCoverage).toEqual({ uncoveredLines: 3, files: [{ file: "srv/service.ts", changedLines: 6, uncovered: "4-5,16" }] });
    expect(renderImpactText(r)).toContain("Changed lines no test runs: 3");
    expect(renderImpactMarkdown(r)).toContain("`srv/service.ts:4-5,16`");
  });
});

describe("changed symbols below a deletion (E-222)", () => {
  const analysis = {
    functions: [
      { name: "a", line: 1, endLine: 10 },
      { name: "b", line: 12, endLine: 20 },
    ],
    classes: [],
  } as never;

  it("keeps b when a deletion above shifts its new-side line into a's old span", () => {
    // Delete old 3–6 of a; edit old 13 of b (new-side line 9 after the shift).
    const diff = ["--- a/club.ts", "+++ b/club.ts", "@@ -3,4 +3,0 @@", "@@ -13 +9 @@"].join("\n");
    const hunks = parseUnifiedHunks(diff);
    // New-side alone would charge a for the edit at line 9 and miss b.
    expect([...hunks]).toEqual([["club.ts", [[9, 9]]]]);
    const found = symbolsInHunks(new Map([["club.ts", analysis]]), hunks);
    expect(found.symbols.map((s) => s.symbol).sort()).toEqual(["a", "b"]);
    const r = computeImpactDiff(summary, ["club.ts"], {
      symbols: { changed: found.symbols, moduleLevel: found.moduleLevel, hunks },
    });
    expect(r.symbolImpact!.changed.map((s) => s.symbol).sort()).toEqual(["a", "b"]);
  });

  it("does not mark b when only a is edited (decoy)", () => {
    const diff = ["--- a/club.ts", "+++ b/club.ts", "@@ -9 +9 @@"].join("\n");
    const found = symbolsInHunks(new Map([["club.ts", analysis]]), parseUnifiedHunks(diff));
    expect(found.symbols.map((s) => s.symbol)).toEqual(["a"]);
    expect(found.symbols.some((s) => s.symbol === "b")).toBe(false);
  });
});


describe("computeImpactDiff — docs to update", () => {
  it("lists the documents that name a changed file, and renders them", () => {
    const withDocs = {
      ...summary,
      docDrift: {
        docs: 2,
        references: 3,
        findings: [],
        links: [
          { doc: "docs/api.md", line: 12, kind: "route", text: "POST /api/cars", file: "srv/routes.ts" },
          { doc: "README.md", line: 4, kind: "path", text: "srv/service.ts", file: "srv/service.ts" },
          { doc: "README.md", line: 9, kind: "path", text: "web/api.ts", file: "web/api.ts" },
        ],
      },
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(withDocs, ["srv/routes.ts", "srv/service.ts"]);
    expect(r.docs).toEqual([
      { doc: "README.md", line: 4, text: "srv/service.ts", file: "srv/service.ts" },
      { doc: "docs/api.md", line: 12, text: "POST /api/cars", file: "srv/routes.ts" },
    ]);
    expect(r.docCount).toBe(2);
    expect(renderImpactText(r)).toContain("Docs to update — they name a changed file (2):");
    expect(renderImpactMarkdown(r)).toContain("| Docs to update (2) | `README.md:4`, `docs/api.md:12` |");
    expect(computeImpactDiff(summary, ["srv/util.ts"]).docs).toBeUndefined();
  });
});

describe("measured tests — per-test coverage contexts", () => {
  const link = (sf: string, ss: string, tf: string, ts: string, line = 1) =>
    ({ sourceFile: sf, sourceSymbol: ss, sourceLine: line, callName: ts, targetFile: tf, targetSymbol: ts, targetLine: 1, confidence: "EXTRACTED" });
  const league = {
    files: ["app/club.py", "tests/test_club.py"],
    componentGraph: { "tests/test_club.py": ["app/club.py"] },
    symbolLinks: [link("tests/test_club.py", "TestClub.test_release", "app/club.py", "Club.sign", 11)],
    testFunctions: {
      "tests/test_club.py": [
        { symbol: "TestClub.test_sign", line: 5, kind: "case", title: "test_sign", path: ["TestClub"] },
        { symbol: "TestClub.test_release", line: 9, kind: "case", title: "test_release", path: ["TestClub"] },
      ],
    },
    testCoverage: {
      sources: [{ file: "coverage.json", format: "coveragepy-json", files: 1, matched: 1, stale: false, tests: 3 }],
      total: 10, covered: 8, unmatched: [],
      files: [{ file: "app/club.py", total: 10, covered: 8, uncovered: "14,15", functions: [
        { name: "sign", line: 6, endLine: 8, total: 2, covered: 2, tests: [0, 1], testCount: 3 },
        { name: "release", line: 10, endLine: 15, total: 5, covered: 3, tests: [0], testCount: 1 },
      ] }],
      tests: [
        { id: "tests/test_club.py::TestClub::test_sign", file: "tests/test_club.py", symbol: "TestClub.test_sign", line: 5 },
        { id: "e2e/test_cup.py::test_final" },
      ],
    },
  } as unknown as ProjectAnalysis;
  const changedSign = { symbols: { changed: [{ file: "app/club.py", symbol: "Club.sign", line: 6, endLine: 8 }], moduleLevel: [] } };

  it("names the measured tests of given functions for a reader that has no diff (explain)", () => {
    const m = measuredTestsFor(league, [{ file: "app/club.py", symbol: "Club.sign" }, { file: "app/club.py", symbol: "Club.nowhere" }]);
    expect(m?.tests.map((t) => t.id)).toEqual(["tests/test_club.py::TestClub::test_sign", "e2e/test_cup.py::test_final"]);
    expect(m?.more).toBe(1);
    expect(measuredTestsFor(league, [{ file: "app/other.py", symbol: "x" }])).toBeUndefined();
  });

  it("lists the tests the coverage run saw execute a changed function first, labelled measured, and runs them", () => {
    const r = computeImpactDiff(league, ["app/club.py"], changedSign);
    expect(r.measuredTests).toEqual({
      tests: [
        { id: "tests/test_club.py::TestClub::test_sign", file: "tests/test_club.py", symbol: "TestClub.test_sign", line: 5, ran: ["Club.sign"] },
        { id: "e2e/test_cup.py::test_final", ran: ["Club.sign"] },
      ],
      more: 1,
      from: ["coverage.json"],
    });
    // The call graph's test stays, after the measured ones.
    expect(r.testCallers?.map((t) => t.symbol)).toEqual(["TestClub.test_release"]);
    expect(r.testCommands).toEqual([{ language: "python", command: "pytest e2e/test_cup.py::test_final tests/test_club.py::TestClub::test_sign tests/test_club.py::TestClub::test_release" }]);
    const text = renderImpactText(r);
    expect(text).toContain("Tests the coverage run saw execute the changed functions — measured, per-test contexts from coverage.json (2 of 3):");
    expect(text).toContain("  TestClub.test_sign (tests/test_club.py:5) — ran Club.sign");
    expect(text).toContain("  e2e/test_cup.py::test_final — ran Club.sign");
    expect(text.indexOf("measured")).toBeLessThan(text.indexOf("Tests that call the changed functions"));
    expect(renderImpactMarkdown(r)).toContain("| Measured — tests that ran the change (coverage.json) | `TestClub.test_sign`, `e2e/test_cup.py::test_final` … +1 more |");
  });

  it("without the diff's lines, takes the tests that ran any function of a changed file", () => {
    const r = computeImpactDiff(league, ["app/club.py"]);
    expect(r.measuredTests?.tests.map((t) => [t.id, t.ran])).toEqual([
      ["tests/test_club.py::TestClub::test_sign", ["sign", "release"]],
      ["e2e/test_cup.py::test_final", ["sign"]],
    ]);
  });

  it("says per-test evidence is unavailable when every report is aggregate-only", () => {
    const aggregate = {
      ...league,
      testCoverage: { ...league.testCoverage!, tests: undefined, sources: [{ file: "coverage.xml", format: "cobertura", files: 1, matched: 1, stale: false, tests: 0 }],
        files: [{ file: "app/club.py", total: 10, covered: 8, uncovered: "", functions: [{ name: "sign", line: 6, endLine: 8, total: 2, covered: 2 }] }] },
    } as unknown as ProjectAnalysis;
    const r = computeImpactDiff(aggregate, ["app/club.py"], changedSign);
    expect(r.measuredTests).toBeUndefined();
    expect(r.coverageNote).toBe("coverage.xml records no test contexts (aggregate-only): it says a line ran, never which test ran it");
    expect(renderImpactText(r)).toContain("Per-test evidence unavailable: coverage.xml records no test contexts");
    expect(renderImpactMarkdown(r)).toContain("| Per-test evidence | unavailable — coverage.xml records no test contexts");
  });
});
