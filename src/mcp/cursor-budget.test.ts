import { describe, it, expect, afterEach } from "vitest";
import { join } from "path";
import { buildMcpServer } from "./server.js";
import { bindCursors, fitAnswer, parseCursor, revisionOf } from "./paging.js";

describe("page cursors and the answer budget", () => {
  it("reads a cursor, binds footers, and cuts at a line", () => {
    expect(parseCursor("50@3FA2C1")).toEqual({ offset: 50, revision: "3fa2c1" });
    expect(parseCursor(50)).toBeNull();
    expect(parseCursor("50")).toBeNull();
    expect(revisionOf("2026-10-20T10:00:00.000Z")).toMatch(/^[0-9a-f]{6}$/);
    expect(revisionOf("2026-10-20T10:00:00.000Z")).not.toBe(revisionOf("2026-10-20T10:00:01.000Z"));
    expect(bindCursors("next page: `offset=20`, or narrow", "abc123")).toBe('next page: `offset="20@abc123"`, or narrow');

    const text = Array.from({ length: 100 }, (_, i) => `- row ${i}`).join("\n");
    expect(fitAnswer(text, 10_000)).toBe(text);
    const cut = fitAnswer(text, 50);
    expect(cut.length).toBeLessThan(400);
    expect(cut).toMatch(/- row \d+\n\n… answer cut at ~50 tokens \(\d+ more lines left out\)/);
    expect(cut.split("\n").filter((l) => l.startsWith("- row")).every((l) => /^- row \d+$/.test(l))).toBe(true);
  });
});

describe("a cut inside a code fence", () => {
  const body = (lang: string) => ["intro", "```" + lang, ...Array.from({ length: 60 }, (_, i) => `  "k${i}": ${i},`), "```", "after"].join("\n");
  it("closes the fence before the marker", () => {
    const cut = fitAnswer(body("ts"), 40);
    expect((cut.match(/^```/gm) ?? []).length % 2).toBe(0);
    expect(cut).toMatch(/```\n\n… answer cut at ~40 tokens/);
  });
  it("says a cut JSON document is incomplete and how to get it whole", () => {
    const cut = fitAnswer(body("json"), 40);
    expect((cut.match(/^```/gm) ?? []).length % 2).toBe(0);
    expect(cut).toMatch(/```\n\ndocument truncated at ~40 tokens .*incomplete.*`maxTokens`.*`export`/);
  });
  it("closes a tilde fence and a long fence with their own run, and ignores an inner shorter fence", () => {
    const rows = Array.from({ length: 60 }, (_, i) => `row ${i}`);
    expect(fitAnswer(["~~~", ...rows].join("\n"), 20)).toMatch(/\n~~~\n\n… answer cut/);
    const long = fitAnswer(["````md", "```js", "let a;", "```", ...rows].join("\n"), 25);
    expect(long).toMatch(/\n````\n\n… answer cut/);
    // The inner block was closed by its own fence; a closed outer fence needs nothing.
    const closedAll = ["````md", "```js", "x", "```", "````", ...rows].join("\n");
    expect(fitAnswer(closedAll, 25)).not.toMatch(/```\n+(?:````)?\n\n… answer cut|````\n````/);
  });
  it("leaves a closed fence and an answer that fits alone", () => {
    expect(fitAnswer(body("json"), 10_000)).toBe(body("json"));
    expect(fitAnswer("```ts\nlet a;\n```\n" + "x\n".repeat(400), 50)).not.toMatch(/```\n```/);
  });
});

describe("through the server", () => {
  const { server, store } = buildMcpServer({
    projectRoot: join("test-fixtures", "sample-backend"),
    analysisDir: join("test-output", "sample-backend"),
    allowAnalyze: false,
    allowColdStart: false,
  });
  const call = async (args: Record<string, unknown>, name = "clarifydoc_routes") => {
    const res = (await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { content: Array<{ text: string }>; isError?: boolean } };
    return res.result;
  };
  afterEach(() => {
    delete process.env.CLARIFYDOC_MCP_MAX_TOKENS;
  });

  it("sends the next page as a cursor of this analysis, and says when a cursor is from another", async () => {
    const rev = revisionOf((await store.load()).summary.analyzedAt);
    const first = (await call({ limit: 2 })).content[0]!.text;
    expect(first).toContain(`next page: \`offset="2@${rev}"\``);
    expect(first).not.toMatch(/`offset=\d/);

    const second = await call({ limit: 2, offset: `2@${rev}` });
    expect(second.isError).toBeUndefined();
    expect(second.content[0]!.text).toContain("(showing 3–4 of");
    expect(second.content[0]!.text).not.toContain("re-run since that page");

    const moved = (await call({ limit: 2, offset: "2@000000" })).content[0]!.text;
    expect(moved).toMatch(/^The analysis was re-run since that page was listed: offset 2 counts into the new list/);
    expect(moved).toContain("(showing 3–4 of");
  });

  it("says an out-of-range number was clamped, and leaves in-range arguments alone", async () => {
    const high = (await call({ limit: 100000 })).content[0]!.text;
    expect(high).toMatch(/^`limit` 100000 is above the maximum 500; used 500\.\n\n/);
    const low = (await call({ limit: 0 })).content[0]!.text;
    expect(low).toMatch(/^`limit` 0 is below the minimum 1; used 1\./);
    expect((await call({ limit: 5 })).content[0]!.text).not.toMatch(/used \d/);
    const trace = (await call({ symbol: "x", depth: 9 }, "clarifydoc_trace")).content[0]!.text;
    expect(trace).toContain("`depth` 9 is above the maximum 4; used 4.");
    const second = (await call({ limit: 5 })).content[0]!.text;
    expect(second).not.toContain("used 500");
  });

  it("refuses a line below 1 instead of reading line 1", async () => {
    const res = await call({ file: "server.ts", line: 0 }, "clarifydoc_control_flow");
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/`line` is a 1-based line number; 0 is no line/);
  });

  it("cuts an answer over the budget, unless the call set its own maxTokens", async () => {
    process.env.CLARIFYDOC_MCP_MAX_TOKENS = "100";
    const cut = (await call({ limit: 50 })).content[0]!.text;
    expect(cut).toMatch(/… answer cut at ~100 tokens \(\d+ more lines? left out\)\. Ask for less/);

    const own = (await call({ subject: "/api/auth/register", maxTokens: 500 }, "clarifydoc_explain")).content[0]!.text;
    expect(own).not.toContain("answer cut at");
  });
});
