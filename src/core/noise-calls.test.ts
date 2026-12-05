import { describe, it, expect } from "vitest";
import { analyzeEach, scanFiles } from "./scan-testkit.js";
import { dropUnseenNoiseCalls } from "./noise-calls.js";
import type { Language } from "../types/analysis.js";

/**
 * A bare call named like stdlib noise (`format`, `open`) is held by every front end and links to the project's own
 * top-level function of the name where the call can see it; a name nothing declares is dropped. (real-repo FP shape:
 * a helper named like a stdlib function, called bare from another type.)
 */
const FILES: Record<string, string> = {
  "Sources/League/Scoreboard.swift": `func format(_ goals: Int) -> String { return "\\(goals)" }
`,
  "Sources/League/Referee.swift": `struct Referee {
    func report() -> String { return format(3) }
    func whistle() { open(1); print("full time") }
}
`,
  "lib/scoreboard.rb": `def format(goals)
  goals.to_s
end
`,
  "lib/referee.rb": `class Referee
  def report
    format(3)
  end

  def whistle
    open(1)
    puts "full time"
  end
end
`,
  "league/club.go": `package league

func format(goals int) string { return "" }

func Report(m map[string]int) string {
	delete(m, "k")
	_ = len(m)
	open(1)
	return format(3)
}
`,
};

describe("noise-named bare calls resolved, not dropped", () => {
  it("links a bare call to the project's top-level function of the name, per language", async () => {
    const scan = await scanFiles(FILES);
    try {
      const link = (symbol: string, callName: string): string | null => {
        const l = scan.summary.symbolLinks.find((x) => x.sourceSymbol === symbol && x.callName === callName);
        return l ? `${l.targetFile} ${l.targetSymbol}` : null;
      };
      expect(link("Referee.report", "format")).toBe("Sources/League/Scoreboard.swift format");
      expect(link("Referee.report", "format")).not.toBeNull();
      expect(link("Report", "format")).toBe("league/club.go format");
      // A name nothing declares is a library's: no link.
      expect(link("Referee.whistle", "open")).toBeNull();
      expect(link("Referee.whistle", "print")).toBeNull();
      // A Go builtin stays a builtin, whatever else the package declares.
      expect(link("Report", "delete")).toBeNull();
      expect(link("Report", "len")).toBeNull();
      expect(link("Report", "open")).toBeNull();
    } finally {
      await scan.done();
    }
  }, 120_000);

  it("reads a Go package as its directory: the package's own function, not a type of the name elsewhere (real-repo FP)", async () => {
    const scan = await scanFiles({
      "pkg/clean/flag.go": "package clean\n\nfunc Bool(s string) bool { return s == \"yes\" }\n\nfunc Check(s string) bool { return Bool(s) }\n",
      "internal/batch/values.go": "package batch\n\ntype Bool struct {\n\tValue bool\n}\n",
      "pkg/other/fmt.go": "package other\n\nfunc format(n int) string { return \"\" }\n",
      "pkg/clean/report.go": "package clean\n\nfunc Report(n int) string { return format(n) }\n",
    });
    try {
      const links = scan.summary.symbolLinks.filter((l) => l.callName === "Bool" || l.callName === "format");
      expect(links.map((l) => `${l.callName} ${l.targetFile} ${l.targetSymbol}`)).toEqual(["Bool pkg/clean/flag.go Bool"]);
    } finally {
      await scan.done();
    }
  }, 120_000);

  it("takes the own package's function for any name, and keeps a type for a conversion through the import or inside its package (E-586)", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.21\n",
      "league/flags.go": "package league\n\nfunc Kickoff(s string) bool { return s == \"t\" }\n\nfunc Parse() bool { return Kickoff(\"t\") }\n",
      "txt/types.go": "package txt\n\ntype Kickoff struct{ On bool }\n\nfunc Make(s string) Kickoff { return Kickoff(s == \"t\") }\n",
      "txt/other.go": "package txt\n\nfunc Again(s string) Kickoff { return Kickoff(s == \"t\") }\n",
      "app/main.go": "package app\n\nimport \"example.com/league/txt\"\n\nfunc Run(s string) txt.Kickoff { return txt.Kickoff(s == \"t\") }\n",
    });
    try {
      const link = (symbol: string): string | null => {
        const l = scan.summary.symbolLinks.find((x) => x.sourceSymbol === symbol && x.callName.endsWith("Kickoff"));
        return l ? `${l.targetFile} ${l.targetSymbol}` : null;
      };
      expect(link("Parse")).toBe("league/flags.go Kickoff");
      expect(link("Make")).toBe("txt/types.go Kickoff");
      expect(link("Again")).toBe("txt/types.go Kickoff");
      expect(link("Run")).toBe("txt/types.go Kickoff");
    } finally {
      await scan.done();
    }
  }, 120_000);

  it("takes no bare call from a noise-named leaf of a path through a type (Rust, real-repo FP)", async () => {
    const scan = await scanFiles({
      "src/gauge.rs": `pub trait Gauge {
    fn len(self) -> usize;
}

impl Gauge for &[u8] {
    fn len(self) -> usize {
        <[u8]>::len(self)
    }
}

impl Gauge for &[u16] {
    fn len(self) -> usize {
        <[u16]>::len(self)
    }
}
`,
    });
    try {
      expect(scan.summary.symbolLinks.filter((l) => l.callName === "len")).toEqual([]);
    } finally {
      await scan.done();
    }
  }, 120_000);

  const languageOf = (rel: string): Language => (rel.endsWith(".swift") ? "swift" : rel.endsWith(".rb") ? "ruby" : "go");

  it("holds a bare noise name for the project pass, never a predeclared one", async () => {
    const analyses = await analyzeEach(FILES, { language: languageOf });
    const rows = (path: string, fn: string): Array<[string, boolean]> => {
      const a = analyses.find((x) => x.filePath === path)!;
      const f = [...a.functions, ...a.classes.flatMap((c) => c.methods)].find((x) => x.name === fn)!;
      return f.calls.map((c) => [c.name, c.noiseNamed === true]);
    };
    expect(rows("Sources/League/Referee.swift", "whistle")).toEqual([["open", true]]);
    expect(rows("league/club.go", "Report")).toEqual([["open", true], ["format", true]]);

    expect(dropUnseenNoiseCalls(analyses)).toEqual({ kept: 3, dropped: 3 });
    expect(rows("Sources/League/Referee.swift", "whistle")).toEqual([]);
    expect(rows("league/club.go", "Report")).toEqual([["format", false]]);
    expect(rows("Sources/League/Referee.swift", "report")).toEqual([["format", false]]);
  }, 120_000);

  it("keeps a noise-named bare call a top-level function of the sub-project declares", async () => {
    const analyses = await analyzeEach({
      "Sources/League/Open.swift": "func open(_ n: Int) {}\n",
      "Sources/League/Gate.swift": "struct Gate {\n    func run() { open(1) }\n}\n",
    }, { language: "swift" });
    expect(dropUnseenNoiseCalls(analyses)).toEqual({ kept: 1, dropped: 0 });
    const gate = analyses.find((a) => a.filePath.endsWith("Gate.swift"))!;
    expect(gate.classes[0]!.methods[0]!.calls.map((c) => [c.name, c.noiseNamed])).toEqual([["open", undefined]]);
  }, 120_000);

  it("takes a rspec helper's own `def` line for no call (real-repo FP)", async () => {
    const scan = await scanFiles({
      "spec/club_spec.rb": 'describe "Club" do\n  def format(goals)\n    goals.to_s\n  end\n\n  it "prints" do\n    format(3)\n  end\nend\n',
    });
    try {
      const lines = scan.summary.symbolLinks.filter((l) => l.callName === "format").map((l) => l.sourceLine);
      expect(lines).not.toContain(2);
    } finally {
      await scan.done();
    }
  }, 120_000);
});
