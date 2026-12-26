import type { FileAnalysis, Language, SubProject } from "../types/analysis.js";
import type { LinkerInput } from "./linker-boundary.js";
import { analyzeEach } from "./scan-testkit.js";

/**
 * Vitest helper: one small project in many languages that holds a case of everything the symbol linker reads and gives,
 * for the tests about its input and output as data. Not imported by the product.
 */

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

const GARAGE: SubProject = { id: "garage", name: "garage", root: "garage", kind: "go", markers: ["go.mod"], packageName: "example.com/league/garage", packageEcosystem: "go" };

/** The analyses of the project, in path order. */
export const leagueAnalyses = async (): Promise<FileAnalysis[]> =>
  (await analyzeEach(FILES, { language: (rel) => LANGUAGES[rel.split(".").pop()!]! })).sort((a, b) => (a.filePath < b.filePath ? -1 : 1));

/** What the linker takes for it, with everything asked for that a run can give. */
export const leagueInput = (analyses: readonly FileAnalysis[]): LinkerInput => ({
  analyses,
  subProjects: [GARAGE],
  testDirectories: [],
  packages: { declared: [{ ecosystem: "npm", name: "squad-kit" }], workspaceNames: [] },
  wants: { attributeWrites: true, libraryTypes: true },
});
