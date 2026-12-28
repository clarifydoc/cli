import { describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A call on a local that holds a member of a record of stores, where the callee is written over several lines (the key of
 * an index stands on a line of its own): what it says of the member then holds a line end, and it is no record call.
 */
const garage = (name: string): string => `export function ${name}() {\n  const wash = () => { console.log("wash"); };\n  const by: any = {};\n  return { actions: { wash, by } };\n}\n`;
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "garage", version: "1.0.0" }),
  "src/home.ts": garage("useHome"),
  "src/away.ts": garage("useAway"),
  "src/run.ts": [
    'import { useHome } from "./home";',
    'import { useAway } from "./away";',
    'export function listed(kind: "home" | "away", list: string) {',
    "  const stores = { home: useHome(), away: useAway() };",
    "  const actions = stores[kind].actions;",
    "  actions.by[",
    "    list",
    "  ].wash();",
    "}",
    'export function plain(kind: "home" | "away") {',
    "  const stores = { home: useHome(), away: useAway() };",
    "  const actions = stores[kind].actions;",
    "  actions.wash();",
    "}",
    'export function direct(kind: "home" | "away") {',
    "  const stores = { home: useHome(), away: useAway() };",
    "  stores[kind].actions.wash();",
    "}",
  ].join("\n"),
};

describe("a call on a member of a record, written over several lines", () => {
  it("ends no analysis and draws no link, and the calls on one line keep theirs", async () => {
    const scan = await scanFiles(FILES);
    await scan.done();
    const washes = (symbol: string) =>
      (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === symbol && l.targetSymbol.endsWith("wash")).map((l) => l.targetSymbol).sort();
    expect(washes("listed")).toEqual([]);
    expect(washes("plain")).toEqual(["useAway.wash", "useHome.wash"]);
    expect(washes("direct")).toEqual(["useAway.wash", "useHome.wash"]);
  }, 60_000);
});
