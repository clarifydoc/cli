import { describe, it, expect } from "vitest";
import { attachTestReach, testReachWalker } from "./test-functions.js";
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

  it("in a file with no marked cases, a function another test function calls is a hop, not a test", () => {
    const sum = {
      fileLayerMap: {},
      testFunctions: {},
      symbolLinks: [
        link("tests/test_score.py::test_score", "tests/test_score.py::helper"),
        link("tests/test_score.py::helper", "src/score.py::grade"),
        link("tests/test_other.py::test_other", "src/score.py::bonus"),
      ],
    };
    const rows = [row("src/score.py", [])];
    attachTestReach(rows, sum as never, [file("src/score.py", "grade", "bonus")]);
    // The union over both functions: each test once, nearest first.
    expect(rows[0]!.tests).toEqual({
      reaching: 2,
      sample: [{ file: "tests/test_other.py", symbol: "test_other", depth: 1 }, { file: "tests/test_score.py", symbol: "test_score", depth: 2 }],
    });
  });

  it("a hook the walk reaches names the cases it runs before, never itself", () => {
    const rows = (kind: "case" | "hook", symbol: string, path: string[], line: number) => ({ symbol, line, kind, title: symbol, path });
    const sum = {
      fileLayerMap: {},
      testFunctions: {
        "t/ClubTest.java": [rows("hook", "ClubTest.setUp", ["ClubTest"], 3), rows("case", "ClubTest.ranks", ["ClubTest"], 6), rows("case", "ClubTest.names", ["ClubTest"], 9)],
        "t/Other.java": [rows("case", "Other.runs", ["Other"], 4)],
        "tests/PlayerTests.cs": [rows("case", "PlayerTest.scores", ["PlayerTest"], 6)],
      },
      // setUp builds the club; the cases only assert on a field. A constructor is the same setup. Another class's case is not named.
      symbolLinks: [link("t/ClubTest.java::ClubTest.setUp", "src/Club.java::Club.build"), link("tests/PlayerTests.cs::PlayerTest.PlayerTest", "src/Player.cs::Player.make")],
    };
    const rs = [row("src/Club.java", []), row("src/Player.cs", [])];
    attachTestReach(rs, sum as never, [file("src/Club.java", "Club.build"), file("src/Player.cs", "Player.make")]);
    expect(rs[0]!.tests!.sample.map((t) => t.symbol)).toEqual(["ClubTest.names", "ClubTest.ranks"]);
    expect(rs[1]!.tests!.sample.map((t) => t.symbol)).toEqual(["PlayerTest.scores"]);
  });

  it("a base class's hook, in another file, names the cases of every class below it and of no other", () => {
    const r = (kind: "case" | "hook", symbol: string, path: string[]) => ({ symbol, line: 3, kind, title: symbol, path });
    const node = (id: string) => ({ id, name: id.split("::")[1]!, filePath: id.split("::")[0]!, isInterface: false, isExternal: false, isFile: false, inboundCount: 0, outboundCount: 0 });
    const edge = (source: string, target: string) => ({ source, target, byKind: { extends: 1 }, total: 1, category: "inheritance" as const });
    const ids = ["t/LeagueTestBase.java::LeagueTestBase", "t/MiddleTestBase.java::MiddleTestBase", "t/ClubTest.java::ClubTest", "t/Nested.java::Outer.Inner", "t/Other.java::OtherTest"];
    const sum = {
      fileLayerMap: {},
      testFunctions: {
        "t/LeagueTestBase.java": [r("hook", "LeagueTestBase.setUp", ["LeagueTestBase"])],
        "t/ClubTest.java": [r("case", "ClubTest.ranks", ["ClubTest"])],
        "t/Nested.java": [r("case", "Outer.Inner.scores", ["Outer", "Inner"]), r("case", "Outer.Other.skips", ["Outer", "Other"])],
        "t/Other.java": [r("case", "OtherTest.runs", ["OtherTest"])],
      },
      symbolLinks: [link("t/LeagueTestBase.java::LeagueTestBase.setUp", "src/League.java::League.build")],
      // ClubTest extends MiddleTestBase extends LeagueTestBase; Outer.Inner extends LeagueTestBase; OtherTest extends nothing.
      classGraph: {
        nodes: ids.map(node),
        edges: [edge(ids[1]!, ids[0]!), edge(ids[2]!, ids[1]!), edge(ids[3]!, ids[0]!)],
      },
    };
    const rs = [row("src/League.java", [])];
    attachTestReach(rs, sum as never, [file("src/League.java", "League.build")]);
    expect(rs[0]!.tests!.sample.map((t) => t.symbol).sort()).toEqual(["ClubTest.ranks", "Outer.Inner.scores"]);
  });

  it("a file with only hooks names nothing: its helper is no test, its suite-less hook stands for no case", () => {
    const sum = {
      fileLayerMap: {},
      testFunctions: { "tests/conftest.py": [{ symbol: "club_fixture", line: 1, kind: "hook", title: "club_fixture", path: [] }] },
      symbolLinks: [link("tests/conftest.py::seed_club", "src/club.py::build"), link("tests/conftest.py::club_fixture", "src/club.py::build")],
    };
    const rs = [row("src/club.py", [])];
    attachTestReach(rs, sum as never, [file("src/club.py", "build")]);
    expect(rs[0]!.tests).toBeUndefined();
  });

  it("a folder-wide hook names the cases of every test file of its directory; a big suite lists a few and counts all", () => {
    const mk = (kind: "case" | "hook", symbol: string, extra = {}) => ({ symbol, line: 1, kind, title: symbol, path: [] as string[], ...extra });
    const many = Array.from({ length: 500 }, (_, i) => mk("case", `case${i}`, { path: ["Big"] }));
    const sum = {
      fileLayerMap: {},
      testFunctions: { "pkg/main_test.go": [mk("hook", "TestMain", { scope: "folder" })], "pkg/a_test.go": [mk("case", "TestA")], "pkg/sub/b_test.go": [mk("case", "TestB")], "big/b_test.py": [mk("hook", "Big.setUp", { path: ["Big"] }), ...many] },
      symbolLinks: [link("pkg/main_test.go::TestMain", "pkg/club.go::Build"), link("big/b_test.py::Big.setUp", "src/big.py::run")],
    };
    const rs = [row("pkg/club.go", []), row("src/big.py", [])];
    attachTestReach(rs, sum as never, [file("pkg/club.go", "Build"), file("src/big.py", "run")]);
    expect(rs[0]!.tests!.sample.map((t) => t.symbol)).toEqual(["TestA"]);
    expect(rs[1]!.tests!.sample).toHaveLength(10);
    expect(rs[1]!.tests!.reaching).toBe(200);
  });

  it("testReachWalker's countsAsTest turns a rejected test caller into a hop", () => {
    const sum = { fileLayerMap: {}, testFunctions: {}, symbolLinks: [link("a.test.ts::case one", "a.test.ts::setup"), link("a.test.ts::setup", "src/x.ts::f")] };
    const all = testReachWalker(sum as never)([{ file: "src/x.ts", symbol: "f" }]).get("src/x.ts::f");
    expect(all?.test.symbol).toBe("setup");
    const cases = testReachWalker(sum as never, 6, undefined, (_f, symbol) => symbol !== "setup")([{ file: "src/x.ts", symbol: "f" }]).get("src/x.ts::f");
    expect(cases).toMatchObject({ test: { symbol: "case one" }, depth: 2, via: ["setup"], tests: 1 });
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
