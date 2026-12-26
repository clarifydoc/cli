/**
 * The linker reads its input as data: a copy of it through JSON, which splits every object two places share, gives the
 * same answers in the same order, and so does a per-file loop that takes the files in another order.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeEach } from "./scan-testkit.js";
import { linkProject } from "./symbol-linker.js";
import type { FileAnalysis, Language, SubProject } from "../types/analysis.js";

/** `value` as text: Maps and Sets by their entries, an object met again as the number of its first place, so what is shared or runs in a circle shows. */
function graphText(value: unknown): string {
  const places = new Map<object, number>();
  const write = (v: unknown): string => {
    if (typeof v !== "object" || v === null) return JSON.stringify(v) ?? String(v);
    const seen = places.get(v);
    if (seen !== undefined) return `#${seen}`;
    places.set(v, places.size);
    if (Array.isArray(v)) return `[${v.map(write).join()}]`;
    if (v instanceof Map) return `Map{${[...v].map(([k, x]) => `${write(k)}:${write(x)}`).join()}}`;
    if (v instanceof Set) return `Set{${[...v].map(write).join()}}`;
    return `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${k}:${write(x)}`).join()}}`;
  };
  return write(value);
}

const LANGUAGES: Record<string, Language> = { ts: "typescript", js: "javascript", rb: "ruby", go: "go", cs: "csharp", h: "cpp", cpp: "cpp", rs: "rust" };

const FILES: Record<string, string> = {
  // Function values handed on, one helper handing its parameter to itself, an interface with two classes, a nested function.
  "web/helper.ts": `export function save(job: () => void) { job(); }
export function wrap(job: () => void) { save(job); }
export function again(job: () => void, left: number) { if (left > 0) again(job, left - 1); job(); }
export { signClub as sign } from "./club";
`,
  "web/club.ts": `export function signClub() { return 1; }
export function sellClub() { return signClub(); }
`,
  "web/ledger.ts": `import { signClub } from "./club";
export interface Ledger { post(job: () => void): void; }
export class PaperLedger implements Ledger { post(job: () => void) { job(); } }
export class QuickLedger implements Ledger { post(job: () => void) { signClub(); job(); } }
`,
  "web/match.ts": `import { sellClub } from "./club";
import { again, save, sign, wrap } from "./helper";
import type { Ledger } from "./ledger";
export class Match {
  constructor(private readonly ledger: Ledger) {}
  kickOff() { const go = () => sellClub(); wrap(go); save(sellClub); save(sign); }
  replay() { again(sellClub, 2); this.ledger.post(sign); }
}
`,
  // A type name that is a package's, although the project declares one.
  "web/squad.ts": `export class Squad { size = 11; }
`,
  "web/roster.ts": `import type { Squad } from "squad-kit";
export function count(squad: Squad): number { return squad.size; }
`,
  "api/clubs.js": `const club = require("./store");
function list(req, res) { club.load(); res.send("ok"); }
module.exports = { list };
`,
  "api/store.js": `exports.load = function load() { return read(); };
function read() { return []; }
`,
  // A route whose calls are its method's own array.
  "api/club.controller.ts": `import { Controller, Get } from "@nestjs/common";
import { sellClub } from "../web/club";
@Controller("clubs")
export class ClubController {
  @Get()
  list() { return this.read(); }
  read() { return sellClub(); }
}
`,
  // An attribute assigned on a typed receiver.
  "jobs/club.rb": `class Club < ApplicationRecord
  def rename(name)
    self.name = name
  end
end
`,
  "jobs/season.rb": `class Season
  def close
    club = Club.new
    club.status = "closed"
    club.rename("open")
  end
end
`,
  // An import two names stand for, and a part written with its namespace: the two facts the linker corrects.
  "garage/club/v2/club.go": "package club\n\ntype Club struct{ Name string }\n\nfunc Sign(name string) *Club { return &Club{Name: name} }\n\nfunc (c *Club) Sell() string { return c.Name }\n",
  "garage/play/play.go": "package play\n\nimport \"example.com/league/garage/club/v2\"\n\nfunc Play() string {\n\tc := club.Sign(\"Kane\")\n\treturn c.Sell()\n}\n",
  "engine/club.h": "#pragma once\nnamespace Away {\nclass Club {\n public:\n  int points();\n  int total();\n};\n}\n",
  "engine/club.cpp": "#include \"club.h\"\nint Away::Club::points() { return total(); }\nint Away::Club::total() { return 3; }\n",
  "engine/main.cpp": "#include \"club.h\"\nint main() {\n  Away::Club c;\n  return c.points();\n}\n",
  "lawn/blade.rs": "pub struct Blade { width: u32 }\n\nimpl Blade {\n    pub fn new() -> Blade { Blade { width: 3 } }\n    pub fn cut(&self) -> u32 { self.width }\n}\n",
  "lawn/mower.rs": "use crate::blade::Blade;\n\npub fn mow() -> u32 { let b = Blade::new(); b.cut() }\n",
  "shop/Shop.cs": `namespace Shop;
public interface INotifier { void Send(string text); }
public class MailNotifier : INotifier { public void Send(string text) { } }
public class Till {
  private readonly INotifier _notifier;
  public Till(INotifier notifier) { _notifier = notifier; }
  public void Close() { _notifier.Send("closed"); }
}
`,
};

/** The objects of `value` two places hold. */
function sharedIn(value: unknown): number {
  const seen = new Set<object>();
  let shared = 0;
  const visit = (v: unknown): void => {
    if (typeof v !== "object" || v === null) return;
    if (seen.has(v)) { shared++; return; }
    seen.add(v);
    Object.values(v).forEach(visit);
  };
  visit(value);
  return shared;
}

/** A copy without any object two places share. */
const isolated = (analyses: FileAnalysis[]): FileAnalysis[] => JSON.parse(JSON.stringify(analyses)) as FileAnalysis[];

const GARAGE: SubProject = { id: "garage", name: "garage", root: "garage", kind: "go", markers: ["go.mod"], packageName: "example.com/league/garage", packageEcosystem: "go" };

/** Everything one run of the linker gives. */
function run(analyses: FileAnalysis[], loopOrder?: readonly number[]) {
  return linkProject({ analyses, subProjects: [GARAGE], packages: { declared: [{ ecosystem: "npm", name: "squad-kit" }], workspaceNames: [] }, wants: { attributeWrites: true, libraryTypes: true }, loopOrder });
}

/** `value` with every object in it closed for writing: a write throws. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(frozen);
  return value;
}

describe("the linker's input is data", () => {
  let analyses: FileAnalysis[];
  let expected: ReturnType<typeof run>;
  beforeAll(async () => {
    analyses = (await analyzeEach(FILES, { language: (rel) => LANGUAGES[rel.split(".").pop()!]! })).sort((a, b) => (a.filePath < b.filePath ? -1 : 1));
    // `structuredClone` keeps what is shared shared.
    expected = run(structuredClone(analyses));
  }, 60_000);

  it("holds every shape the two tests below are about", () => {
    expect(sharedIn(analyses)).toBeGreaterThan(0);
    expect(sharedIn(isolated(analyses))).toBe(0);
    expect(expected.links.filter((l) => l.handed).length).toBeGreaterThan(3);
    expect(expected.attributeWrites!.map((w) => w.member)).toEqual(["name", "status"]);
    expect(expected.links.some((l) => l.targetFile === "garage/club/v2/club.go" && l.callName === "c.Sell")).toBe(true);
    expect(expected.libraryTypes).toEqual([{ file: "web/roster.ts", names: [["Squad", "declared"]] }]);
    expect(expected.patches).toEqual([
      { file: "garage/play/play.go", import: 0, specifiers: ["club"] },
      { file: "engine/club.cpp", class: 0, name: "Club", namespace: "Away" },
    ]);
    expect(new Set(expected.links.map((l) => l.sourceFile.split("/")[0]))).toEqual(new Set(["web", "api", "jobs", "garage", "engine", "lawn", "shop"]));
  });

  it("is read and never written", () => {
    expect(graphText(run(frozen(structuredClone(analyses))))).toBe(graphText(expected));
  });

  it("gives the same answers from a copy that shares nothing", () => {
    expect(graphText(run(isolated(analyses)))).toBe(graphText(expected));
  });

  it("gives the same answers in the same order whatever order the per-file loop takes the files in", () => {
    const positions = analyses.map((_, i) => i);
    const orders = [[...positions].reverse(), [...positions.slice(5), ...positions.slice(0, 5)], [...positions].sort((a, b) => ((a * 7) % 17) - ((b * 7) % 17))];
    for (const order of orders) expect(graphText(run(isolated(analyses), order))).toBe(graphText(expected));
  });
});
