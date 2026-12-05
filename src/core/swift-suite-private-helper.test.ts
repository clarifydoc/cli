import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A Swift Testing `@Suite` struct's cases call its private helper by a bare name that is also a stdlib-noise name
 * (`format`, `print`): the helper is the struct's own member, so the cases link to it. A type that declares none
 * reaches the module's global function of the name.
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

  it("links a bare call of a type that declares no such member to the module's global function of the name", () => {
    expect(linkOf("Referee.report", "format")).toBe("Sources/League/Global.swift format");
  });
});

/**
 * What a held bare noise-named call must NOT do: reach a global function when the enclosing type declares
 * overloads of the name, reach an instance method from a class method, or be taken for a member where C++ writes
 * `::name(…)`; and a bare name an import binds from a library is no function of another file.
 */
const DECOYS: Record<string, string> = {
  "Package.swift": `// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "League", targets: [.target(name: "League")])
`,
  "Sources/League/Global.swift": `func format(_ a: Int, _ b: Int, _ c: Int) -> String { return "global" }
`,
  "Sources/League/Match.swift": `struct Match {
    func format(_ a: Int) -> String { return "one" }
    func format(_ a: Int, _ b: Int) -> String { return "two" }
    func report() -> String { return format(1, 2) }
}
`,
  "app/models/match.rb": `class Match
  def format(x)
    x
  end

  def self.build
    format(3)
  end

  def render
    format(4)
  end
end
`,
  "lib/a.dart": `String format(int x) => 'a';
`,
  "lib/b.dart": `import 'package:intl/intl.dart' show format;
import 'a.dart';

class Report {
  String line() => format(3);
}
`,
  "club/club.go": `package club

type Club struct{}

func (c *Club) delete(i int) {}

func (c *Club) prune(m map[int]int) { delete(m, 1) }
`,
  "src/row.rs": `pub struct Row {}

impl Row {
    pub fn delete(&self) {}

    pub fn save(&self) {
        diesel::delete(rows::table);
    }
}
`,
  "src/club.cpp": `void format(int x) {}
class Club {
public:
  void format(int x, int y) {}
  void run() { ::format(3); }
};
`,
};

describe("a held bare noise-named call", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-held-bare-"));
    for (const [rel, text] of Object.entries(DECOYS)) {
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
    return link ? `${link.targetFile}:${link.targetSymbol}:${link.targetLine}` : null;
  };

  it("resolves among the type's overloads and never takes the global function (Swift)", () => {
    const got = linkOf("Match.report", "format");
    expect(got).toBe("Sources/League/Match.swift:Match.format(Int,Int):3");
  });

  it("links an instance method from an instance method, not from a class method (Ruby)", () => {
    expect(linkOf("Match.render", "format")).toMatch(/^app\/models\/match\.rb:Match\.format/);
    expect(linkOf("Match.build", "format")).toBeNull();
  });

  it("does not link a bare name an import binds from a library to another file's function (Dart)", () => {
    expect(linkOf("Report.line", "format")).toBeNull();
  });

  it("leaves a builtin or path call of a language that spells members with a receiver unlinked (Go, Rust)", () => {
    expect(linkOf("Club.prune", "delete")).toBeNull();
    expect(linkOf("Row.save", "delete")).toBeNull();
  });

  it("keeps `::format(…)` off the class's member (C++)", () => {
    expect(linkOf("Club.run", "format") ?? "").not.toMatch(/Club\.format/);
  });
});
