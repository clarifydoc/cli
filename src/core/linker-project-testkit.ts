import { readdirSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { FileAnalysis, Language, SubProject, SymbolLink } from "../types/analysis.js";
import { tempTree } from "./files-testkit.js";
import { linkChain } from "./link-chain.js";
import type { ChainInput, ChainOutput, LinkerInput } from "./linker-boundary.js";
import { recorded, RECORDINGS } from "./linker-recording.js";
import { byOrdinalKey } from "./ordinal.js";
import { packageKeysOf } from "./plugin-facts.js";
import { analyzeEach } from "./scan-testkit.js";

/**
 * Vitest helper: one small project in many languages that holds a case of everything the symbol linker reads and gives,
 * for the tests about its input and output as data, and what records a run of the linker. Not imported by the product.
 */

const LANGUAGES: Record<string, Language> = { ts: "typescript", js: "javascript", rb: "ruby", go: "go", cs: "csharp", h: "cpp", cpp: "cpp", rs: "rust", java: "java", scala: "scala", dfm: "dfm", pas: "pascal" };

/** The files of the project. */
export const LEAGUE_FILES: Record<string, string> = {
  // Function values handed on, one helper handing its parameter to itself, an interface with two classes and other names for them, a nested function.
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
export type Book = PaperLedger;
export type EitherLedger = PaperLedger | QuickLedger;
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
  "garage/club/v2/club.go": "package club\n\ntype Club struct{ Name string }\n\ntype Clubs []*Club\n\nfunc Sign(name string) *Club { return &Club{Name: name} }\n\nfunc (c *Club) Sell() string { return c.Name }\n",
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

/** What the steps after the linker are for: a route that nothing registers, and a request handed to a mediator, whose handler only the resolver of that pattern knows. */
export const CHAIN_FILES: Record<string, string> = {
  "old/routes.js": `const express = require("express");
const { sell } = require("./shop");
const app = express();
app.get("/clubs", (req, res) => { res.send(sell()); });
function registerOld(router) {
  router.get("/old-clubs", (req, res) => { res.send(sell()); });
}
`,
  "old/shop.js": `function sell() { return 1; }
module.exports = { sell };
`,
  "league/ClubsController.cs": `namespace League;
public class ClubsController {
  private readonly IMediator _mediator;
  public object All() { return _mediator.Send(new GetClubsQuery()); }
}
`,
  "handlers/GetClubs.cs": `namespace League;
public class GetClubsQuery : IRequest<string> { }
public class GetClubsHandler : IRequestHandler<GetClubsQuery, string> {
  public string Handle(GetClubsQuery request) { return "clubs"; }
}
`,
};

const GARAGE: SubProject = { id: "garage", name: "garage", root: "garage", kind: "go", markers: ["go.mod"], packageName: "example.com/league/garage", packageEcosystem: "go" };

/** The analyses of `files` in path order, each read in the language of its ending. */
export const analysesOf = async (files: Record<string, string>): Promise<FileAnalysis[]> =>
  (await analyzeEach(files, { language: (rel) => LANGUAGES[rel.split(".").pop()!]! })).sort(byOrdinalKey((a) => a.filePath));

/** The analyses of the project, in path order. */
export const leagueAnalyses = (): Promise<FileAnalysis[]> => analysesOf(LEAGUE_FILES);

/** The packages it uses. */
const PACKAGES = { declared: [{ ecosystem: "npm", name: "squad-kit" }], workspaceNames: [] } as const;

/** What the linker takes for it, with everything asked for that a run can give. */
export const leagueInput = (analyses: readonly FileAnalysis[]): LinkerInput => ({
  analyses,
  subProjects: [GARAGE],
  testDirectories: [],
  packages: PACKAGES,
  packageKeys: packageKeysOf([GARAGE], PACKAGES.declared),
  wants: { attributeWrites: true, libraryTypes: true },
});

/** What turns recording on. */
export const RECORDING = "CLARIFYDOC_RECORD_SEAM";

export const recordingsIn = (folder: string): string[] => readdirSync(join(folder, RECORDINGS)).map((name) => join(folder, RECORDINGS, name));

/** The linker and the steps after it, called as the analyzer calls them. On a copy: they write into what they are given. */
export function linkAsAnalyzer(input: LinkerInput, pendingLinks: readonly SymbolLink[] = []): ChainOutput {
  const own: ChainInput = { ...input, analyses: structuredClone([...input.analyses]), pendingLinks: structuredClone(pendingLinks) };
  return recorded(own, (watch) => linkChain(own, watch));
}

/** The same with recording on, for this one run. Names the recording, which is removed when the running test is over. */
export function recordRun(input: LinkerInput, pendingLinks?: readonly SymbolLink[]): string {
  const folder = tempTree("clarifydoc-linker-recording-", {});
  vi.stubEnv(RECORDING, folder);
  try {
    linkAsAnalyzer(input, pendingLinks);
  } finally {
    vi.unstubAllEnvs();
  }
  const [recording, ...others] = recordingsIn(folder);
  if (!recording || others.length > 0) throw new Error(`${others.length + (recording ? 1 : 0)} recordings of one run`);
  return recording;
}
