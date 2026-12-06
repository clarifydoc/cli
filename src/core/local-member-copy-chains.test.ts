import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Locals copied from a typed property through more than one step: Go `r := s.deps.repo`, TypeScript `this.repo!`,
 * `ports.repo?.inner`, a nested inline type, a conditional with both arms of one type. Decoy `Shed` declares the same
 * members and is never a target; a copy that is rewritten, or one arm of another type, stays untyped.
 */
const FILES: Record<string, string> = {
  "ts/club.ts": `export interface Deps { repo: ClubRepo }
export class ClubRepo { save(): number { return 1; } inspect(): number { return 2; } }
export class Shed { save(): number { return 3; } inspect(): number { return 4; } }
export class ClubService {
  repo?: ClubRepo;
  backup: ClubRepo;
  constructor(private deps: Deps) {}
  bang() { const r = this.repo!; return r.save(); }
  bangDeps() { const r = this.deps.repo!; return r.inspect(); }
  cond(flag: boolean) { const r = flag ? this.repo : this.backup; return r.inspect(); }
  negCond(flag: boolean, o: Shed) { const r = flag ? this.repo : o; return r.save(); }
  twoTyped(flag: boolean, o: { held: Shed }) { const r = flag ? o.held : this.repo; return r.save(); }
  negBang(o: Shed) { let r = this.repo!; r = o; return r.save(); }
}
export const nested = (ports: { repo: { inner: ClubRepo } }) => ports.repo.inner.save();
export const nestedCopy = (ports: { repo: { inner: ClubRepo } }) => { const r = ports.repo.inner; return r.inspect(); };
export function optCopy(ports: { repo?: ClubRepo }) { const r = ports.repo!; return r.save(); }
export const negNestedFn = (ports: { repo: { inner: () => ClubRepo } }) => ports.repo.inner().save();
export const negNestedRewritten = (ports: { repo: { inner: ClubRepo } }, o: Shed) => { ports = { repo: { inner: o } }; return ports.repo.inner.save(); };
export function negGlobal() { const r = Kit.repo!; return r.save(); }
`,
  "go/club.go": `package club

type ClubRepo struct{}
func (c *ClubRepo) Save() int { return 1 }
type Shed struct{}
func (c *Shed) Save() int { return 2 }
type Deps struct{ repo *ClubRepo; loose interface{} }
type ClubService struct{ deps Deps; loose interface{} }
func (s *ClubService) Hop() int { r := s.deps.repo; return r.Save() }
func (s *ClubService) NegHop(o *Shed) int { r := s.deps.repo; r = nil; _ = o; return r.Save() }
func (s *ClubService) NegLoose() int { r := s.loose; return r.Save() }
func (s *ClubService) NegPackage() int { r := kit.deps.repo; return r.Save() }
func (s *ClubService) NegHopLoose() int { r := s.deps.loose; return r.Save() }
`,
};

describe("a local copied through a chain, a non-null mark or a conditional", () => {
  let scan: Scan;
  let links: string[];
  beforeAll(async () => {
    scan = await scanFiles(FILES, { rootName: "app" });
    links = scan.summary.symbolLinks
      .filter((l) => /save|inspect/i.test(l.callName))
      .map((l) => `${l.sourceSymbol} -> ${l.targetFile.split("/")[0]}::${l.targetSymbol}`);
  }, 120_000);
  afterAll(async () => { await scan.done(); });

  it.each([
    ["ts", "ClubService.bang", "ClubRepo.save"],
    ["ts", "ClubService.bangDeps", "ClubRepo.inspect"],
    ["ts", "ClubService.cond", "ClubRepo.inspect"],
    ["ts", "nested", "ClubRepo.save"],
    ["ts", "nestedCopy", "ClubRepo.inspect"],
    ["ts", "optCopy", "ClubRepo.save"],
    ["go", "ClubService.Hop", "ClubRepo.Save"],
  ])("%s: %s links %s", (lang, caller, target) => {
    expect(links).toContain(`${caller} -> ${lang}::${target}`);
  });

  it("two typed member arms of different classes link ambiguously to both, never to one alone", () => {
    const two = links.filter((l) => l.startsWith("ClubService.twoTyped -> ts::"));
    expect(two.sort()).toEqual(["ClubService.twoTyped -> ts::ClubRepo.save", "ClubService.twoTyped -> ts::Shed.save"]);
    const rows = scan.summary.symbolLinks.filter((l) => l.sourceSymbol === "ClubService.twoTyped");
    expect(rows.every((l) => l.confidence === "AMBIGUOUS")).toBe(true);
  });

  it("a rewritten copy, a mixed conditional, an untyped property and a global's member stay untyped; Shed is never a target", () => {
    expect(links.filter((l) => /neg/i.test(l))).toEqual([]);
    expect(links.filter((l) => l.includes("Shed.") && !l.startsWith("ClubService.twoTyped"))).toEqual([]);
  });
});
