import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { loadReportSummary } from "./report-payload.js";

/**
 * `analyze` never refreshes or removes `lsp-enhancement.json`, so a plain
 * re-run leaves an older delta beside a newer summary. Merging it by presence
 * replaced the fresh graphs with ones describing code that had since changed —
 * and because `analyze --html` renders through `loadReportSummary`, the stale
 * graph reached the very report.html that run had just written.
 */
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarifydoc-lsp-stale-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const BASE_LINK = {
  sourceFile: "a.ts", sourceSymbol: "a", sourceLine: 1,
  callName: "fresh", targetFile: "b.ts", targetSymbol: "b", targetLine: 1,
};
const LSP_LINK = { ...BASE_LINK, callName: "fromLsp" };

function writeAnalysis(analyzedAt: string, enhancedAt: string | undefined): void {
  writeFileSync(join(dir, "project-summary.json"), JSON.stringify({
    projectRoot: "/x", detectedFrameworks: [], subProjects: [], fileProjects: {},
    files: ["a.ts", "b.ts"], componentGraph: { "a.ts": ["b.ts"] }, linkGraph: [],
    interactiveElements: [], events: [], routeMap: [], apiCalls: [], screens: [],
    symbolLinks: [BASE_LINK], analyzedAt,
  }));
  writeFileSync(join(dir, "lsp-enhancement.json"), JSON.stringify({
    symbolLinks: [LSP_LINK],
    componentGraph: { "a.ts": ["b.ts", "c.ts"] },
    linkGraph: [],
    blastRadius: [],
    lspStats: { serversUsed: ["tsserver"], lspResolvedCount: 7, referenceLinksCount: 2, enhancementTimeMs: 10 },
    ...(enhancedAt ? { enhancedAt } : {}),
  }));
}

describe("loadReportSummary — LSP delta age guard", () => {
  it("refuses a delta older than the analysis and says so", async () => {
    writeAnalysis("2026-05-02T00:00:00.000Z", "2026-05-01T00:00:00.000Z");
    const s = await loadReportSummary(dir);
    expect(s.symbolLinks.map((l) => l.callName)).toEqual(["fresh"]);
    expect(s.componentGraph["a.ts"]).toEqual(["b.ts"]);
    expect(s.lspStats?.stale).toBe(true);
    expect(s.lspStats?.enhancedAt).toBe("2026-05-01T00:00:00.000Z");
  });

  it("merges a delta newer than the analysis and records when it was made", async () => {
    writeAnalysis("2026-05-01T00:00:00.000Z", "2026-05-02T00:00:00.000Z");
    const s = await loadReportSummary(dir);
    expect(s.symbolLinks.map((l) => l.callName)).toEqual(["fromLsp"]);
    expect(s.componentGraph["a.ts"]).toEqual(["b.ts", "c.ts"]);
    expect(s.lspStats?.stale).toBeUndefined();
    expect(s.lspStats?.enhancedAt).toBe("2026-05-02T00:00:00.000Z");
  });

  it("merges a delta with no timestamp, as before — absence is not evidence of staleness", async () => {
    writeAnalysis("2026-05-01T00:00:00.000Z", undefined);
    const s = await loadReportSummary(dir);
    expect(s.symbolLinks.map((l) => l.callName)).toEqual(["fromLsp"]);
    expect(s.lspStats?.stale).toBeUndefined();
  });
});

describe("loadReportSummary — infra rows survive an LSP delta", () => {
  it("keeps kind infra, safe, low and no verdict on a row the delta rated", async () => {
    writeAnalysis("2026-05-01T00:00:00.000Z", "2026-05-02T00:00:00.000Z");
    const row = { directDependents: 9, transitiveDependents: 0, impactScore: 9, centrality: 9, affectedFiles: [], transitiveFiles: [], dependsOn: [], exportedSymbols: [], maxDepth: 1 };
    const sp = join(dir, "project-summary.json");
    const summary = JSON.parse(readFileSync(sp, "utf-8"));
    summary.blastRadius = [{ ...row, filePath: "deploy/pit.yml", kind: "infra", level: "low", changeRisk: "safe" }];
    writeFileSync(sp, JSON.stringify(summary));
    const lp = join(dir, "lsp-enhancement.json");
    const delta = JSON.parse(readFileSync(lp, "utf-8"));
    delta.blastRadius = [{ ...row, filePath: "deploy/pit.yml", level: "critical", changeRisk: "dangerous", verdict: { category: "shared", level: "high", summary: "x", levelBasis: "x", behaviourAtRisk: [], reasons: [], confidence: 1 } }];
    writeFileSync(lp, JSON.stringify(delta));
    const b = (await loadReportSummary(dir)).blastRadius![0]!;
    expect(b).toMatchObject({ kind: "infra", level: "low", changeRisk: "safe" });
    expect(b.verdict).toBeUndefined();
  });
});

describe("loadReportSummary — one bad record never aborts the merge", () => {
  it("carries the valid added links past a malformed one, and still marks the delta stale", async () => {
    writeAnalysis("2026-05-02T00:00:00.000Z", "2026-05-01T00:00:00.000Z");
    const lspPath = join(dir, "lsp-enhancement.json");
    const delta = JSON.parse(readFileSync(lspPath, "utf-8"));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({
      version: 1, entries: { "a.ts": { sha256: "h1" }, "b.ts": { sha256: "h2" } },
    }));
    delta.added = { links: [null, { callName: "broken" }, LSP_LINK], files: { "a.ts": "h1", "b.ts": "h2" } };
    writeFileSync(lspPath, JSON.stringify(delta));
    const s = await loadReportSummary(dir);
    expect(s.symbolLinks.map((l) => l.callName)).toEqual(["fresh", "fromLsp"]);
    expect(s.lspStats?.stale).toBe(true);
    expect(s.lspStats?.carried).toBe(1);
  });

  it("merges a fresh delta's graphs past a malformed blast row", async () => {
    writeAnalysis("2026-05-01T00:00:00.000Z", "2026-05-02T00:00:00.000Z");
    const lspPath = join(dir, "lsp-enhancement.json");
    const delta = JSON.parse(readFileSync(lspPath, "utf-8"));
    delta.blastRadius = [null, { filePath: "a.ts" }];
    writeFileSync(lspPath, JSON.stringify(delta));
    const s = await loadReportSummary(dir);
    expect(s.symbolLinks.map((l) => l.callName)).toEqual(["fromLsp"]);
    expect(s.lspStats?.enhancedAt).toBe("2026-05-02T00:00:00.000Z");
    expect((s.blastRadius as { filePath: string }[]).map((b) => b.filePath)).toEqual(["a.ts"]);
  });
});
