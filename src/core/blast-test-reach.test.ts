import { describe, it, expect } from "vitest";
import { attachTestReach } from "./test-functions.js";
import { buildReportPayload } from "./report-payload.js";
import type { BlastRadiusInfo, SymbolLink } from "../types/analysis.js";

const link = (from: string, to: string): SymbolLink => {
  const [sourceFile, sourceSymbol] = from.split("::") as [string, string];
  const [targetFile, targetSymbol] = to.split("::") as [string, string];
  return { sourceFile, sourceSymbol, sourceLine: 1, callName: targetSymbol, targetFile, targetSymbol, targetLine: 1, confidence: "EXTRACTED" };
};
const fn = (name: string) => ({ name, line: 1, params: [], isAsync: false, isExported: true });
const file = (filePath: string, ...names: string[]) => ({ filePath, functions: names.map(fn), classes: [] }) as never;
const row = (filePath: string, affectedFiles: string[]): BlastRadiusInfo => ({
  filePath, directDependents: affectedFiles.length, transitiveDependents: affectedFiles.length, impactScore: 1, centrality: 0, level: "low",
  affectedFiles, transitiveFiles: affectedFiles, dependsOn: [], exportedSymbols: [], changeRisk: "safe", maxDepth: 1,
});

describe("attachTestReach", () => {
  const summary = {
    fileLayerMap: {},
    testFunctions: {},
    // A test reaches the table through one helper; a decoy test mocks the module and calls it directly.
    symbolLinks: [
      link("src/league.test.ts::ranks clubs", "src/helpers.ts::seed"),
      link("src/helpers.ts::seed", "src/table.ts::rank"),
      link("src/decoy.test.ts::fakes the table", "src/table.ts::rank"),
    ],
    mockedModules: { "src/decoy.test.ts": ["src/table.ts"] },
  };
  const analyses = [file("src/table.ts", "rank"), file("src/helpers.ts", "seed"), file("src/season.ts", "play"), file("src/league.test.ts", "ranks clubs")];

  it("names the test that reaches a file through a helper, never the one that mocks it", () => {
    const rows = [row("src/table.ts", ["src/season.ts", "src/helpers.ts"]), row("src/season.ts", [])];
    expect(attachTestReach(rows, summary, analyses)).toBe(1);
    expect(rows[0]!.tests).toEqual({ reaching: 1, sample: [{ file: "src/league.test.ts", symbol: "ranks clubs", depth: 2 }] });
    // the helper is reached, the season file is not
    expect(rows[0]!.untestedDependents).toBe(1);
    expect(rows[1]!.tests).toBeUndefined();
  });

  it("names the test case, never a helper in the test file that calls the function", () => {
    const sum = {
      fileLayerMap: {},
      testFunctions: { "src/table.test.ts": [{ symbol: "ranks clubs", line: 1, kind: "case", title: "ranks clubs" }] },
      symbolLinks: [
        link("src/table.test.ts::ranks clubs", "src/table.test.ts::seedClubs"),
        link("src/table.test.ts::seedClubs", "src/table.ts::rank"),
      ],
    };
    const rows = [row("src/table.ts", [])];
    attachTestReach(rows, sum as never, [file("src/table.ts", "rank")]);
    expect(rows[0]!.tests).toEqual({ reaching: 1, sample: [{ file: "src/table.test.ts", symbol: "ranks clubs", depth: 2 }] });
  });

  it("writes the sample's paths as payload indexes", () => {
    const rows = [row("src/table.ts", ["src/helpers.ts"])];
    attachTestReach(rows, summary, analyses);
    const p = buildReportPayload({
      projectRoot: "/p", analyzedAt: "t", detectedFrameworks: [], subProjects: [], fileProjects: {}, files: ["src/table.ts", "src/league.test.ts"],
      componentGraph: {}, complexity: [], linkGraph: [], routeMap: [], apiCalls: [], screens: [], interactiveElements: [], componentUsage: [], events: [],
      symbolLinks: [], blastRadius: rows, fileChurn: [], hotspots: [],
    } as never) as unknown as { blastRadius: Array<{ tests: { sample: Array<{ file: unknown }> }; untestedDependents: number }> };
    expect(p.blastRadius[0]!.tests.sample[0]!.file).toBe(1);
    expect(p.blastRadius[0]!.untestedDependents).toBe(0);
  });
});
