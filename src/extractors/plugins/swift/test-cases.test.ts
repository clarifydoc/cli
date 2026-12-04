import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

const FILES: Record<string, string> = {
  "Package.swift": `// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "League", targets: [.target(name: "League"), .testTarget(name: "LeagueTests", dependencies: ["League"])])
`,
  "Sources/League/Match.swift": `public struct Match {
    public init() {}
    public func kickoff() -> Int { 1 }
    func testimony() -> Int { 2 }
}
`,
  "Tests/LeagueTests/MatchTests.swift": `import XCTest
@testable import League

final class MatchTests: XCTestCase {
    var match: Match!

    override func setUp() {
        super.setUp()
        match = Match()
    }

    override func tearDownWithError() throws {
        match = nil
    }

    func testKickoff() {
        XCTAssertEqual(match.kickoff(), 1)
        makeReferee()
    }

    func testAsyncKickoff() async throws {
        _ = match.kickoff()
    }

    func testWithArgument(_ x: Int) {}

    private func testPrivateHelper() {}

    func makeReferee() {}
}

extension MatchTests {
    func testFromExtension() {}

    func extensionHelper() {}
}

final class RefereeHelper {
    func testNotACase() {}
}
`,
  "Tests/LeagueTests/ClubTests.swift": `import Testing
@testable import League

@Suite struct ClubTests {
    @Test func scores() {
        #expect(Match().kickoff() == 1)
    }

    @Test("rank", .tags(.fast))
    func ranks() {}

    @Test(arguments: [
        ("home", 1),
        ("away", 2)
    ])
    func venues(_ name: String, _ seats: Int) {}

    /// Not a test.
    func documented() {}

    func helper() {}
}

@Test func freeCase() {}

func freeHelper() {}

@Test func oneLiner() {}
func afterOneLiner() {}

@Test func aboveSuite() {}
@Suite struct LaterSuite {
    func notACase() {}
}
`,
  "Tests/LeagueTests/Support/SharedBase.swift": `import XCTest

class SharedBase: XCTestCase {
    override func setUp() {}
}
`,
  "Tests/LeagueTests/AcrossFilesTests.swift": `import XCTest

final class AcrossFilesTests: SharedBase {
    func testAcross() {}
    func helperAcross() {}
}
`,
  "Tests/LeagueTests/ChainTests.swift": `import XCTest

class BaseTests: XCTestCase {
    func helperInBase() {}
}

final class ChainTests: BaseTests {
    func testThroughChain() {}
    override func setUp() {}
}

final class UnseenTests: SomeProjectBase {
    func testGuessed() {}
}

extension String {
    func testFoo() {}
}

struct Outer {
    final class InnerTests: XCTestCase {
        func testNested() {}
    }
}
`,
};

describe("Swift test cases are marked", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "swift-tests-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const rows = (file: string): Record<string, string> =>
    Object.fromEntries((summary.testFunctions?.[file] ?? []).map((r) => [r.symbol, r.kind]));

  it("marks an XCTestCase's test methods as cases and its set-up and tear-down as hooks", () => {
    expect(rows("Tests/LeagueTests/MatchTests.swift")).toEqual({
      "MatchTests.setUp": "hook",
      "MatchTests.tearDownWithError": "hook",
      "MatchTests.testKickoff": "case",
      "MatchTests.testAsyncKickoff": "case",
      "MatchTests.testFromExtension": "case",
    });
  });
  it("marks Swift Testing's @Test functions and leaves helpers alone", () => {
    expect(rows("Tests/LeagueTests/ClubTests.swift")).toMatchObject({
      "ClubTests.scores": "case",
      "ClubTests.ranks": "case",
      "ClubTests.venues": "case",
      freeCase: "case",
    });
    expect(rows("Tests/LeagueTests/ClubTests.swift")).not.toHaveProperty("ClubTests.helper");
  });
  it("reads a one-line declaration as no attribute for the function after it", () => {
    expect(rows("Tests/LeagueTests/ClubTests.swift")).toMatchObject({ oneLiner: "case", aboveSuite: "case" });
    expect(rows("Tests/LeagueTests/ClubTests.swift")).not.toHaveProperty("afterOneLiner");
    expect(rows("Tests/LeagueTests/ClubTests.swift")).not.toHaveProperty(["LaterSuite.notACase"]);
  });
  it("follows a subclass chain, guesses for an unseen base and for an undeclared extension, and nests the path", () => {
    const marks = (summary.testFunctions?.["Tests/LeagueTests/ChainTests.swift"] ?? []).map((r) => `${r.symbol}:${r.kind}:${(r.path ?? []).join(".")}`).sort();
    // `String.testFoo` (an extension of a type no test class names) and `UnseenTests.testGuessed` (a base of no file) are guesses core drops.
    expect(marks).toEqual(["ChainTests.setUp:hook:ChainTests", "ChainTests.testThroughChain:case:ChainTests", "Outer.InnerTests.testNested:case:Outer::InnerTests"]);
  });
  it("keeps the guessed cases of a class whose base sits in another test file", () => {
    expect(rows("Tests/LeagueTests/AcrossFilesTests.swift")).toEqual({ "AcrossFilesTests.testAcross": "case" });
  });
  it("marks nothing in a production file", () => {
    expect(rows("Sources/League/Match.swift")).toEqual({});
  });
});
