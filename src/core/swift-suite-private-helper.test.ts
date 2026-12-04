import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A Swift Testing `@Suite` struct's cases call its private helper by a bare name that is also a stdlib-noise name
 * (`format`, `print`): the helper is the struct's own member, so the cases link to it. A global function of the
 * same name in another file stays unlinked from a type that declares none.
 */
const FILES: Record<string, string> = {
  "Package.swift": `// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "League", targets: [.target(name: "League"), .testTarget(name: "LeagueTests", dependencies: ["League"])])
`,
  "Sources/League/Global.swift": `func format(secondsAgo: Int) -> String { return "global" }
`,
  "Sources/League/Referee.swift": `struct Referee {
    func report() -> String { return format(secondsAgo: 3) }
}
`,
  "Tests/LeagueTests/MatchTests.swift": `import Testing
@testable import League

@Suite struct MatchTests {
    private func format(secondsAgo: Int) -> String { return "1-0" }

    @Test func kickoff() {
        #expect(format(secondsAgo: 5) == "1-0")
    }

    @Test func fullTime() {
        let line = format(secondsAgo: 90)
        #expect(line == "1-0")
    }
}
`,
};

describe("Swift suite helper called bare", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-swift-suite-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const linkOf = (symbol: string, callName: string) => {
    const link = summary.symbolLinks.find((l) => l.sourceSymbol.endsWith(symbol) && l.callName === callName);
    return link ? `${link.targetFile} ${link.targetSymbol}` : null;
  };

  it("links a case's bare call to the suite's own private helper", () => {
    expect(linkOf("MatchTests.kickoff", "format")).toBe("Tests/LeagueTests/MatchTests.swift MatchTests.format");
    expect(linkOf("MatchTests.fullTime", "format")).toBe("Tests/LeagueTests/MatchTests.swift MatchTests.format");
  });

  it("leaves a bare call of a type that declares no such member unlinked from the global namesake", () => {
    expect(linkOf("Referee.report", "format")).toBeNull();
  });
});
