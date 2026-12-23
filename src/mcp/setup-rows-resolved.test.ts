import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "../core/analyzer.js";
import { denormalizeProject } from "../core/element-registry.js";
import { planDefinitionQueries } from "../lsp/lsp-enhancer.js";
import { buildMcpServer } from "./server.js";
import { resolvedCallRows } from "../core/symbol-dedup.js";
import type { CallInfo, FileAnalysis } from "../types/analysis.js";

/**
 * A module run top to bottom keeps a `<setup>` row per line a name is called on, while the linker keeps one link
 * per caller and name, at the earliest line. A later row of a linked name is the same call: the MCP notes and the
 * layer-2 definition queries count it as resolved, not as a call that found no definition.
 */
describe("module-level rows of a linked name on later lines", () => {
  let dir: string;
  let out: string;
  let call: (tool: string, args: Record<string, unknown>) => Promise<string>;
  const file = async (path: string, text: string) => {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-setup-rows-"));
    out = join(dir, ".clarifydoc");
    await file("league/__init__.py", "");
    await file("league/officials.py", "def referee():\n    return 1\n\n\ndef linesman():\n    return 2\n");
    await file("league/stadium.py", "class Stadium:\n    def referee(self):\n        return 3\n");
    await file(
      "league/fixtures.py",
      [
        "from league.officials import referee",
        "from league import officials",
        "",
        "referee()",
        "referee()",
        "officials.linesman()",
        "officials.linesman()",
        "whistles = list(map(lambda referee: referee(), [1]))",
        "referee()",
        "",
      ].join("\n"),
    );
    await analyze({ projectRoot: dir, outputDir: out, lsp: false, gitHistory: false });
    const { server } = buildMcpServer({ projectRoot: dir, analysisDir: out, allowAnalyze: false, allowColdStart: false });
    call = async (name, args) => {
      const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      return (res?.result as { content: Array<{ text: string }> }).content[0]!.text;
    };
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("the namesake's callers bound names only the lambda parameter as unresolved", async () => {
    const text = await call("clarifydoc_trace", { symbol: "Stadium.referee", direction: "callers" });
    expect(text).toContain("1 call named `referee` elsewhere did not resolve");
    expect(text).toContain("league/fixtures.py:8");
    expect(text).not.toMatch(/league\/fixtures\.py:(4|5|9)\b/);
  });

  it("the setup's callee note counts a linked name's later lines as resolved", async () => {
    const text = await call("clarifydoc_trace", { symbol: "<setup>", file: "league/fixtures.py", direction: "callees", depth: 1 });
    // `list` and the lambda parameter's `referee` on line 8 are the two calls that found no definition.
    expect(text).toContain("2 of 7 calls not resolved");
  });

  it("layer 2 asks no definition for a linked name's later lines", async () => {
    const summary = denormalizeProject(JSON.parse(await readFile(join(out, "project-summary.json"), "utf8")));
    const fixtures = JSON.parse(await readFile(join(out, "league", "fixtures.py.json"), "utf8")) as FileAnalysis;
    const queries = await planDefinitionQueries(dir, [fixtures], summary.symbolLinks ?? []);
    expect(queries.map((q) => `${q.line}:${q.callName}`)).toEqual(["8:list", "8:referee"]);
  });
});

describe("resolvedCallRows", () => {
  const row = (name: string, line: number, extra: Partial<CallInfo> = {}): CallInfo => ({ name, kind: "internal", target: null, line, ...extra });

  it("takes a row written the same way on another line, never one claiming otherwise", () => {
    const calls = [
      row("referee", 4, { target: "league.officials" }),
      row("referee", 9, { target: "league.officials" }),
      row("referee", 8, { boundLocally: true, callbackParam: true }),
      row("view", 2, { key: "clubs/edit" }),
      row("view", 3, { key: "clubs/list" }),
      row("whistle", 5),
    ];
    const linked = resolvedCallRows(calls, (line, name) => (line === 4 && name === "referee") || (line === 2 && name === "view"));
    expect([...linked].map((c) => `${c.line}:${c.name}`).sort()).toEqual(["2:view", "4:referee", "9:referee"]);
  });

  it("tells a member of another object's With block from the caller's own", () => {
    const calls = [row("goals", 4), row("goals", 9, { withMember: true, withSubjects: ["club"] }), row("goals", 12)];
    expect([...resolvedCallRows(calls, (line) => line === 4)].map((c) => c.line).sort()).toEqual([12, 4]);
    // Two objects of one procedure: the one linked says nothing of the other.
    const two = [row("goals", 4, { withMember: true, withSubjects: ["club"] }), row("goals", 9, { withMember: true, withSubjects: ["fan"] })];
    expect([...resolvedCallRows(two, (line) => line === 4)].map((c) => c.line)).toEqual([4]);
  });

  it("resolves nothing where no row of the caller is linked", () => {
    expect(resolvedCallRows([row("referee", 4), row("referee", 9)], () => false).size).toBe(0);
  });
});
