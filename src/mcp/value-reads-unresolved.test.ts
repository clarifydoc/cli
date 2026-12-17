import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../core/analyzer.js";
import { readsLikeValue } from "../core/symbol-dedup.js";
import { buildMcpServer } from "./server.js";

/**
 * `state = transfer.status` on a typed receiver reads a column unless the class declares the method. Unresolved, it was
 * no call: the trace notes count it neither as a call that found no definition nor as a possible call of a namesake.
 */
describe("trace notes over members read without parentheses", () => {
  let dir: string;
  let call: (args: Record<string, unknown>) => Promise<string>;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-value-reads-"));
    const files: Record<string, string> = {
      "Gemfile": `source "https://rubygems.org"\n`,
      "app/models/transfer.rb": "class Transfer < ApplicationRecord\nend\n",
      "app/models/club.rb": "class Club\n  def status\n    1\n  end\n\n  def fee\n    2\n  end\nend\n",
      "app/services/window.rb": "class Window\n  # @param transfer [Transfer]\n  def total(transfer)\n    state = transfer.status\n    fee = transfer.fee\n    finish()\n  end\n\n  def finish\n    1\n  end\nend\n",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const out = join(dir, ".clarifydoc");
    await analyze({ projectRoot: dir, outputDir: out, lsp: false, gitHistory: false });
    const { server } = buildMcpServer({ projectRoot: dir, analysisDir: out, allowAnalyze: false, allowColdStart: false });
    call = async (args) => {
      const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_trace", arguments: args } });
      return (res?.result as { content: Array<{ text: string }> }).content[0]!.text;
    };
  }, 60_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("a callee trace counts no column as a call that did not resolve", async () => {
    const text = await call({ symbol: "Window.total", direction: "callees" });
    expect(text).toContain("Window.finish()");
    expect(text).not.toContain("not resolved");
  });

  it("an uncalled method of the same name is told of no call that may be it", async () => {
    const text = await call({ symbol: "Club.status", direction: "callers" });
    expect(text).toContain("no unresolved call is named like it");
    expect(text).not.toContain("did not resolve to any definition");
  });

  it("an operator, an index and a setter stay calls", () => {
    const row = (name: string) => ({ name, kind: "internal" as const, target: null, line: 1 });
    expect(["club.status", "club.open?", "club.close!"].map((n) => readsLikeValue({ ...row(n), syntax: true }))).toEqual([true, true, true]);
    expect(["club.name=", "club.+", "club.[]", "club.[]=", "club.=="].map((n) => readsLikeValue({ ...row(n), syntax: true }))).toEqual([false, false, false, false, false]);
    expect(readsLikeValue(row("club.status"))).toBe(false);
  });
});
