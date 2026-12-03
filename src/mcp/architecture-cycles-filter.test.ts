/**
 * `clarifydoc_architecture view=cycles file=…`: the `file` filter picks which cycles are shown; it must not decide which
 * static-only groups count as overlapping a cycle that fails at load.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { cp, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { buildMcpServer } from "./server.js";

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "clarifydoc-arch-cycles-"));
  await cp(resolve("test-output/sample-backend"), dir, { recursive: true, dereference: true });
  const p = join(dir, "project-summary.json");
  const s = JSON.parse(await readFile(p, "utf-8"));
  // {squad, match} fails at load; {club, squad, match} is static-only only because club's edges are load-safe.
  s.componentGraph = { "club.ts": ["squad.ts"], "squad.ts": ["club.ts", "match.ts"], "match.ts": ["squad.ts"] };
  s.loadSafeEdges = { "club.ts": ["squad.ts"], "squad.ts": ["club.ts"] };
  await rm(join(dir, "lsp-enhancement.json"), { force: true });
  delete s.lateReadEdges;
  delete s.typeOnlyEdges;
  delete s.dynamicImportEdges;
  await writeFile(p, JSON.stringify(s));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const cycles = async (args: Record<string, unknown>) => {
  const { server } = buildMcpServer({ projectRoot: resolve("test-fixtures/sample-backend"), analysisDir: dir, allowAnalyze: false, allowColdStart: false, log: () => {} });
  const res = (await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_architecture", arguments: { view: "cycles", ...args } } })) as {
    result: { content: Array<{ text: string }> };
  };
  return res.result.content[0]!.text;
};

describe("architecture cycles with a file filter", () => {
  it("lists no static-only group that overlaps a failing cycle the filter hides", async () => {
    const text = await cycles({ file: "club.ts" });
    expect(text).not.toContain("Static-only");
  });
  it("gives the same answer without the filter for the failing cycle", async () => {
    const text = await cycles({});
    expect(text).toContain("Import cycles (1)");
    expect(text).not.toContain("Static-only");
  });
});
