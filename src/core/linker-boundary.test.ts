/**
 * What crosses the boundary of the linker, in shapes the sample projects do not have: the two facts it corrects on its
 * input, the names of the declared packages, the test folders of a project, and the needs of a function handed over.
 */
import { afterEach, describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "./scan-testkit.js";
import { buildSymbolLinks, linkProject } from "./symbol-linker.js";
import { getProjectTestDirectories, setProjectTestDirectories } from "./test-file-detector.js";
import type { SymbolLink } from "../types/analysis.js";

const drawn = (links: readonly SymbolLink[]): string[] =>
  links.filter((l) => l.relation === "calls").map((l) => `${l.sourceFile} ${l.sourceSymbol} ${l.callName} -> ${l.targetFile} ${l.targetSymbol}`).sort();

describe("what the linker corrects on its input reaches the passes after it", () => {
  it("a Go import is known by the name its package clause says, also when request factories are read", async () => {
    // `club/v2` is package `club`: `v2` is the garage's name alone, so its factory is the one called here.
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "club/v2/club.go": `package club

func Sign(name string) string { return name }
`,
      "garage/v2/garage.go": `package v2

import "net/http"

type Request struct {
	url string
	req *http.Request
}

func NewRequest(method, url string) *Request {
	return &Request{
		url: url,
		req: &http.Request{Method: method, Header: make(http.Header)},
	}
}
`,
      "match/play.go": `package match

import (
	"example.com/league/club/v2"
	"example.com/league/garage/v2"
)

func Play() {
	club.Sign("Kane")
	v2.NewRequest("GET", "/api/bays")
}
`,
    });
    try {
      expect((scan.summary.apiCalls ?? []).filter((c) => c.filePath === "match/play.go").map((c) => `${c.name} ${c.target} ${c.line} ${c.via ?? ""}`)).toEqual(["GET /api/bays 10 NewRequest"]);
    } finally {
      await scan.done();
    }
  }, 60_000);

  it("a C++ part written with its namespace is a part of its class, for the linker and for its caller", async () => {
    const analyses = await analyzeEach({
      "src/club.h": "#pragma once\nnamespace Away {\nclass Club {\n public:\n  int points();\n  int total();\n};\n}\n",
      "src/club.cpp": "#include \"club.h\"\nint Away::Club::points() { return total(); }\nint Away::Club::total() { return 3; }\n",
      "src/main.cpp": "#include \"club.h\"\nint main() {\n  Away::Club c;\n  return c.points();\n}\n",
    }, { language: "cpp" });
    const part = analyses.find((a) => a.filePath === "src/club.cpp")!.classes[0]!;
    expect([part.name, part.namespace]).toEqual(["Away::Club", undefined]);
    const links = drawn(buildSymbolLinks(analyses));
    expect(links).toContain("src/main.cpp main c.points -> src/club.cpp Club.points");
    expect(links).toContain("src/club.cpp Club.points total -> src/club.cpp Club.total");
    expect([part.name, part.namespace]).toEqual(["Club", "Away"]);
  });
});

describe("what the project declares", () => {
  it("a path into a declared package written without an import is no type of the project", async () => {
    const files = (declared: string): Record<string, string> => ({
      "Cargo.toml": `[package]\nname = "stadium"\nversion = "0.1.0"\nedition = "2021"\n${declared}`,
      "src/lawn.rs": "pub struct Blade { width: u32 }\n\nimpl Blade {\n    pub fn new() -> Blade { Blade { width: 3 } }\n    pub fn cut(&self) -> u32 { self.width }\n}\n",
      "src/pitch.rs": "struct Blade { length: u32 }\n\nimpl Blade {\n    fn new() -> Blade { Blade { length: 3 } }\n    fn cut(&self) -> u32 { self.length }\n}\n\npub fn mow() -> u32 { Blade::new().cut() }\n",
      "src/main.rs": "mod lawn;\nmod pitch;\n\nfn trim(b: turf_kit::Blade) -> u32 { b.cut() }\n\nfn main() {\n    let b = turf_kit::Blade::new();\n    b.cut();\n    pitch::mow();\n}\n",
    });
    const scan = await scanFiles(files(`\n[dependencies]\nturf_kit = "1"\n`));
    try {
      const links = drawn(scan.summary.symbolLinks ?? []);
      expect(links.filter((l) => l.startsWith("src/main.rs") && l.endsWith(" Blade.cut"))).toEqual([]);
      expect(links).toContain("src/main.rs main pitch::mow -> src/pitch.rs mow");
      expect(links).toContain("src/pitch.rs mow Blade.new().cut -> src/pitch.rs Blade.cut");
    } finally {
      await scan.done();
    }
  }, 60_000);

  describe("a folder a manifest makes test code", () => {
    const before = getProjectTestDirectories();
    afterEach(() => setProjectTestDirectories(before));

    it("binds no service for the project's own code", async () => {
      const analyses = await analyzeEach({
        "League/INotifier.cs": "namespace League;\npublic interface INotifier { void Send(string text); }\n",
        "League/MailNotifier.cs": "namespace League;\npublic class MailNotifier : INotifier { public void Send(string text) { } }\n",
        "League/Startup.cs": "namespace League;\npublic class Startup { public void Configure(IServiceCollection services) { services.AddScoped<INotifier, MailNotifier>(); } }\n",
        "League/MatchService.cs": "namespace League;\npublic class MatchService {\n  private readonly INotifier _notifier;\n  public MatchService(INotifier notifier) { _notifier = notifier; }\n  public void Play() { _notifier.Send(\"goal\"); }\n}\n",
        "pitchside/QuietNotifier.cs": "using League;\nnamespace Pitchside;\npublic class QuietNotifier : INotifier { public void Send(string text) { } }\n",
        "pitchside/Startup.cs": "using League;\nnamespace Pitchside;\npublic class Startup { public void Configure(IServiceCollection services) { services.AddScoped<INotifier, QuietNotifier>(); } }\n",
      }, { language: "csharp" });
      const toInterface = ["League/MatchService.cs MatchService.Play _notifier.Send -> League/INotifier.cs INotifier.Send"];
      const toMail = ["League/MatchService.cs MatchService.Play _notifier.Send -> League/MailNotifier.cs MailNotifier.Send"];
      const ofMatch = (links: SymbolLink[]): string[] => drawn(links).filter((l) => l.startsWith("League/MatchService.cs"));
      const sent = (testDirectories: string[]): string[] => ofMatch(linkProject({ analyses, packageKeys: [], testDirectories }).links);
      // The folders the input names, whatever is declared, and what is declared stays so.
      setProjectTestDirectories([]);
      expect(sent(["pitchside"])).toEqual(toMail);
      expect(getProjectTestDirectories()).toEqual([]);
      setProjectTestDirectories(["pitchside"]);
      expect(sent([])).toEqual(toInterface);
      expect(getProjectTestDirectories()).toEqual(["pitchside"]);
      // A caller without folders of its own hands over the declared ones.
      expect(ofMatch(buildSymbolLinks(analyses))).toEqual(toMail);
      setProjectTestDirectories([]);
      expect(ofMatch(buildSymbolLinks(analyses))).toEqual(toInterface);
    });
  });
});

describe("a function handed to a helper, where the links come from more than one solve", () => {
  // `boot` hands a helper more functions than a parameter is followed for: only the solve without its later calls names one.
  const names = Array.from({ length: 34 }, (_, i) => `train${i}`);
  const project = (files: Record<string, string>, trains = "trainings"): ReturnType<typeof scanFiles> => scanFiles({
    "package.json": `{ "name": "league", "dependencies": { "pg": "8.0.0" } }`,
    "src/store.js": `import { Pool } from "pg";
const pool = new Pool();
${["Club", "Player", "Bay", "Referee"].map((n) => `export async function write${n}() { await pool.query("INSERT INTO ${n.toLowerCase()}s (name) VALUES ($1)", ["a"]); }`).join("\n")}
export async function train0() { await pool.query("INSERT INTO ${trains} (name) VALUES ($1)", ["a"]); }
${names.slice(1).map((n) => `export function ${n}() { return "${n}"; }`).join("\n")}
`,
    ...files,
  });
  const effectsIn = (scan: Awaited<ReturnType<typeof scanFiles>>) => (symbol: string): string[] =>
    (scan.summary.symbolReach ?? []).filter((r) => r.symbol === symbol).flatMap((r) => r.effects.map((e) => `${e.resource} ${e.confidence}`)).sort();

  it("stays with the caller that hands it over", async () => {
    // `both` hands `save` two, which only the solve with the later calls sees.
    const scan = await project({
      "src/helper.js": `export function run(step) { step(); }
export function save(job) { job(); }
`,
      "src/match.js": `import { writeClub, writePlayer, writeBay, writeReferee, ${names.join(", ")} } from "./store";
import { run, save } from "./helper";
export function boot() {
${names.map((n) => `  run(${n});`).join("\n")}
}
export function evening() { run(writeBay); }
export function both() {
  save(writeClub);
  save(writeReferee);
}
export function playerSave() { save(writePlayer); }
`,
    });
    try {
      const effects = effectsIn(scan);
      expect(effects("run").map((e) => e.split(" ")[0])).toEqual(["bays", "trainings"]);
      expect(effects("evening")).toEqual(["bays INFERRED"]);
      expect(effects("both")).toEqual(["clubs INFERRED", "referees INFERRED"]);
      expect(effects("playerSave")).toEqual(["players INFERRED"]);
    } finally {
      await scan.done();
    }
  }, 60_000);

  it("stays with its caller where the first need of the table is the last solve's", async () => {
    // Nothing but `run` takes a function, and the solve with its later calls follows none of them: it states no need.
    const scan = await project({
      "src/helper.js": "export function run(step) { step(); }\n",
      "src/match.js": `import { writeBay, ${names.join(", ")} } from "./store";
import { run } from "./helper";
export function boot() {
${names.map((n) => `  run(${n});`).join("\n")}
}
export function evening() { run(writeBay); }
`,
    });
    try {
      const effects = effectsIn(scan);
      expect(effects("run").map((e) => e.split(" ")[0])).toEqual(["bays", "trainings"]);
      expect(effects("evening")).toEqual(["bays INFERRED"]);
    } finally {
      await scan.done();
    }
  }, 60_000);

  it("is told from another need by its number in its own solve", async () => {
    // What `job` runs is told by the solve with the later calls, what `step` runs by the plain one, and `train0` and `writeClub`
    // both write clubs. Each is the first need of its solve, so the walk back from clubs takes the one for the other and
    // leaves out that `evening` writes them too.
    const scan = await project({
      "src/helper.js": "export function both(step, job) { step(); job(); }\n",
      "src/jobs.js": `import { writeClub, train0 } from "./store";
export const jobs = { write: writeClub, train: train0 };
`,
      "src/match.js": `import { ${names.join(", ")} } from "./store";
import { both } from "./helper";
import { jobs } from "./jobs";
export function boot() {
${names.map((n) => `  both(${n}, jobs.write);`).join("\n")}
}
export function rest() { return 1; }
export function evening() { both(rest, jobs.write); }
export function noon() { both(jobs.train, rest); }
`,
    }, "clubs");
    try {
      const effects = effectsIn(scan);
      expect(["both", "boot", "evening", "noon"].map((s) => `${s}: ${effects(s).join(", ")}`)).toEqual(["both: clubs INFERRED", "boot: clubs INFERRED", "evening: ", "noon: clubs INFERRED"]);
    } finally {
      await scan.done();
    }
  }, 60_000);
});
