import { describe, it, expect } from "vitest";
import { attachTestReach } from "./test-functions.js";
import type { BlastRadiusInfo, SymbolLink } from "../types/analysis.js";

const link = (from: string, to: string): SymbolLink => {
  const [sourceFile, sourceSymbol] = from.split("::") as [string, string];
  const [targetFile, targetSymbol] = to.split("::") as [string, string];
  return { sourceFile, sourceSymbol, sourceLine: 1, callName: targetSymbol, targetFile, targetSymbol, targetLine: 1, confidence: "EXTRACTED" };
};
const file = (filePath: string, ...names: string[]) => ({ filePath, functions: names.map((name) => ({ name, line: 1, params: [], isAsync: false, isExported: true })), classes: [] }) as never;
const row = (filePath: string): BlastRadiusInfo => ({
  filePath, directDependents: 0, transitiveDependents: 0, impactScore: 1, centrality: 0, level: "low",
  affectedFiles: [], transitiveFiles: [], dependsOn: [], exportedSymbols: [], changeRisk: "safe", maxDepth: 1,
});
const mk = (kind: "case" | "hook", symbol: string, extra = {}) => ({ symbol, line: 1, kind, title: symbol, path: [] as string[], ...extra });

describe("hooks bound to a file or to folders", () => {
  const sum = {
    fileLayerMap: {},
    testFunctions: {
      "tests/Pest.php": [mk("hook", "uses LeagueCase in Feature", { scope: "folder", under: ["Feature", "./Integration/"] }), mk("hook", "uses hooks in .", { scope: "folder", under: ["."] })],
      "tests/Feature/ClubTest.php": [mk("hook", "beforeEach", { scope: "file" }), mk("case", "it plays"), mk("case", "it scores")],
      "tests/Feature/Deep/MatchTest.php": [mk("case", "it kicks off")],
      "tests/Integration/GarageTest.php": [mk("case", "it parks")],
      "tests/Unit/RefereeTest.php": [mk("hook", "beforeEach", { scope: "file" }), mk("case", "it whistles")],
    },
    symbolLinks: [
      link("tests/Pest.php::uses LeagueCase in Feature", "src/stadium.php::open"),
      link("tests/Pest.php::uses hooks in .", "src/league.php::boot"),
      link("tests/Feature/ClubTest.php::beforeEach", "src/club.php::seed"),
      link("tests/Unit/RefereeTest.php::beforeEach", "src/referee.php::brief"),
    ],
  };
  const analyses = [file("src/stadium.php", "open"), file("src/league.php", "boot"), file("src/club.php", "seed"), file("src/referee.php", "brief")];
  const names = (path: string) => {
    const rows = [row(path)];
    attachTestReach(rows, sum as never, analyses);
    return rows[0]!.tests?.sample.map((t) => `${t.file.split("/").slice(1).join("/")}:${t.symbol}`).sort() ?? [];
  };

  it("a hook bound by ->in() names the cases below those folders at any depth, and none beside them", () => {
    expect(names("src/stadium.php")).toEqual(["Feature/ClubTest.php:it plays", "Feature/ClubTest.php:it scores", "Feature/Deep/MatchTest.php:it kicks off", "Integration/GarageTest.php:it parks"]);
  });

  it("a binding on the folder itself names every case below it", () => {
    expect(names("src/league.php")).toHaveLength(5);
  });

  it("a file-wide hook names the cases of its own file only", () => {
    expect(names("src/club.php")).toEqual(["Feature/ClubTest.php:it plays", "Feature/ClubTest.php:it scores"]);
    expect(names("src/referee.php")).toEqual(["Unit/RefereeTest.php:it whistles"]);
  });
});
