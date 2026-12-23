import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { execFileSync } from "child_process";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import { buildMcpServer } from "../mcp/server.js";
import { scanHistorySecrets } from "./history-secrets.js";

/** A key committed, then deleted: gone from the tree, still in history. */
describe("credentials in git history", () => {
  let root: string;
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "ignore" });
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "clarifydoc-hist-"));
    await mkdir(join(root, "src"), { recursive: true });
    git("init", "-q");
    await writeFile(join(root, "src", "config.ts"), 'export const key = "AKIA4Q2W7XZPLM3NB6RT";\n');
    git("add", ".");
    git("commit", "-qm", "add config");
    await writeFile(join(root, "src", "config.ts"), "export const key = process.env.AWS_KEY;\n");
    await writeFile(join(root, "src", "db.ts"), 'export const url = "postgres://app:s3cr3tpw@db:5432/app";\n');
    git("add", ".");
    git("commit", "-qm", "read the key from env; add db");
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("finds both, says which the tree no longer holds, and never stores the secret", async () => {
    const r = (await scanHistorySecrets(root))!;
    expect(r.commits).toBe(2);
    expect(r.truncated).toBe(false);
    expect(r).not.toHaveProperty("incomplete");
    expect(r.findings.map((f) => `${f.format} ${f.file}:${f.line} inTree=${f.inTree}`)).toEqual([
      "AWS access key src/config.ts:1 inTree=false",
      "database password in a connection URL src/db.ts:1 inTree=true",
    ]);
    expect(JSON.stringify(r)).not.toContain("AKIA4Q2W7XZPLM3NB6RT");
    expect(JSON.stringify(r)).not.toContain("s3cr3tpw");
  });

  it("a history it could not read to the end is never reported as read", async () => {
    const r = (await scanHistorySecrets(root, { timeoutMs: 0 }))!;
    expect(r).toMatchObject({ truncated: true, incomplete: expect.stringMatching(/took longer/) });
    expect(r.commits).toBeLessThan(2);
  });

  it("a partial clone says how far it was read, and what completes it", async () => {
    git("config", "uploadpack.allowFilter", "true");
    const clone = `${root}-clone`;
    execFileSync("git", ["clone", "-q", "--filter=blob:none", `file://${root}`, clone], { stdio: "ignore" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const run = async () => {
        warn.mockClear();
        await analyze({ projectRoot: clone, outputDir: `${root}-out`, lsp: false, historySecrets: true });
        const summary = await loadReportSummary(`${root}-out`);
        return { summary, said: warn.mock.calls.flat().join("\n") };
      };
      const partial = await run();
      expect(partial.summary.historySecrets).toMatchObject({ truncated: true, findings: [], incomplete: expect.stringMatching(/partial clone/) });
      expect(partial.said).toMatch(/History secrets: only the newest \d commit.*partial clone/);
      expect(partial.said).toMatch(/Git history \(file changes, hotspots\) left out.*partial clone/);
      const { server } = buildMcpServer({ projectRoot: clone, analysisDir: `${root}-out`, allowAnalyze: false, allowColdStart: false });
      const health = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_health", arguments: { category: "security" } } });
      expect(JSON.stringify(health?.result)).toMatch(/Git history was not read to its end/);
      // What the message advises.
      execFileSync("git", ["-C", clone, "fetch", "-q", "--refetch", "--no-filter"], { stdio: "ignore" });
      const whole = await run();
      expect(whole.said).toBe("");
      expect(whole.summary.historySecrets).toMatchObject({ commits: 2, truncated: false });
      expect(whole.summary.fileChurn?.length).toBeGreaterThan(0);
    } finally {
      warn.mockRestore();
      await rm(clone, { recursive: true, force: true });
      await rm(`${root}-out`, { recursive: true, force: true });
    }
  }, 60_000);
});
