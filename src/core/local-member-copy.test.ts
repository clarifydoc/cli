import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * A local copied in one step from a property with a declared type (`const r = this.repo`, `this.deps.repo`,
 * `ports.repo`; Python `r = self.repo`; Go `r := s.repo`) takes that type, and a TypeScript parameter typed by an
 * inline object type states its members' types. A local written again, or a property with no declared type, stays
 * untyped, and so does a copy of a global's member chain (`var Dom = Kit.util.Dom`); the decoy `Shed` declares the
 * same members and is never a target.
 */
const FILES: Record<string, string> = {
  "ts/club.ts": `export interface Deps { repo: ClubRepo }
export class ClubRepo { save(): number { return 1; } inspect(): number { return 2; } }
export class Shed { save(): number { return 3; } inspect(): number { return 4; } }
export class ClubService {
  loose;
  constructor(private repo: ClubRepo, private deps: Deps) {}
  copyOwn() { const r = this.repo; return r.save(); }
  copyNested() { const r = this.deps.repo; return r.inspect(); }
  negReassigned(other: Shed) { let r = this.repo; r = other; return r.save(); }
  negUntypedProperty() { const r = this.loose; return r.inspect(); }
}
export function viaLocal(ports: Deps) { const a = ports.repo; return a.inspect(); }
export const viaInline = (ports: { repo: ClubRepo }) => ports.repo.save();
export const viaInlineOptional = (ports: { repo?: ClubRepo }) => ports.repo?.save();
export const viaInlineCopy = (ports: { repo: ClubRepo }) => { const q = ports.repo; return q.inspect(); };
export function viaPassed(ports: { repo: ClubRepo }) { audit(ports); return ports.repo.save(); }
export function negInlineRewritten(ports: { repo: ClubRepo }, other: Shed) { ports = { repo: other } as never; return ports.repo.save(); }
export function negInlineFunction(ports: { repo: () => ClubRepo }) { return ports.repo().save(); }
`,
  "js/gauge.js": `(function(){ var Gauge = function(el){ this.el = el; }; Gauge.prototype = { setStyle: function(p, v){ this.el.style[p] = v; } }; Kit.Gauge = Gauge; }());
`,
  "js/fade.js": `(function(){ var B = Kit.util.Dom; Kit.Fade = function(){ var h = {}; h.negStart = function(el){ B.setStyle(el, "opacity", 0); }; return h; }; }());
function negGlobalChain() { var Dom = Kit.util.Dom; return Dom.setStyle("a", "width", 1); }
`,
  "py/club.py": `class ClubRepo:
    def save(self): return 1
class Shed:
    def save(self): return 2
class ClubService:
    def __init__(self, repo: ClubRepo):
        self.repo = repo
        self.loose = None
    def copy_own(self):
        r = self.repo
        return r.save()
    def neg_reassigned(self, other: Shed):
        r = self.repo
        r = other
        return r.save()
    def neg_untyped(self):
        r = self.loose
        return r.save()
`,
  "go/club.go": `package club

type ClubRepo struct{}
func (c *ClubRepo) Save() int { return 1 }
type Shed struct{}
func (c *Shed) Save() int { return 2 }
type ClubService struct{ repo *ClubRepo; loose interface{} }
func (s *ClubService) CopyOwn() int { r := s.repo; return r.Save() }
func (s *ClubService) NegReassigned(other *Shed) int { r := s.repo; r = nil; _ = other; return r.Save() }
func (s *ClubService) NegUntyped() int { r := s.loose; return r.Save() }
`,
};

describe("a local copied from a typed property", () => {
  let dir: string;
  let links: string[];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-member-copy-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    links = summary.symbolLinks.filter((l) => /save|inspect|setStyle/i.test(l.callName)).map((l) => `${l.sourceSymbol} -> ${l.targetFile.split("/")[0]}::${l.targetSymbol}`);
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([
    ["ts", "ClubService.copyOwn", "ClubRepo.save"],
    ["ts", "ClubService.copyNested", "ClubRepo.inspect"],
    ["ts", "viaLocal", "ClubRepo.inspect"],
    ["ts", "viaInline", "ClubRepo.save"],
    ["ts", "viaInlineOptional", "ClubRepo.save"],
    ["ts", "viaInlineCopy", "ClubRepo.inspect"],
    ["ts", "viaPassed", "ClubRepo.save"],
    ["py", "ClubService.copy_own", "ClubRepo.save"],
    ["go", "ClubService.CopyOwn", "ClubRepo.Save"],
  ])("%s: %s links %s", (lang, caller, target) => {
    expect(links).toContain(`${caller} -> ${lang}::${target}`);
  });

  it("a local copied from a global's member chain stays untyped and links no namesake (real-repo FP)", () => {
    expect(links.filter((l) => /neg(GlobalChain|Start)/.test(l))).toEqual([]);
  });

  it("a rewritten local, an untyped property and a function member link nothing, and Shed is never a target", () => {
    expect(links.filter((l) => /^(neg|ClubService\.(neg|Neg))/.test(l))).toEqual([]);
    expect(links.filter((l) => l.includes("Shed."))).toEqual([]);
  });
});
