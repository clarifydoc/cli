import { describe, it, expect } from "vitest";
import { linkScreenCallers, linkScreenTransfers } from "./screen-callers.js";
import type { ScreenInfo, SymbolLink } from "../types/analysis.js";

const screen = (name: string, filePath: string): ScreenInfo => ({
  name, formType: "Form", caption: null, dimensions: null, components: [], filePath, routePath: null, navigatesTo: [],
});
const link = (over: Partial<SymbolLink>): SymbolLink => ({
  sourceFile: "src/Match.x", sourceSymbol: "kickoff", sourceLine: 4, callName: "Lineup",
  targetFile: "ui/Lineup.x", targetSymbol: "Lineup", targetLine: 1, entry: true, ...over,
});

describe("linkScreenCallers", () => {
  it("lists the callers of the function a screen is declared as, one per symbol and call name, by file and line", () => {
    const lineup = screen("Lineup", "ui/Lineup.x");
    const n = linkScreenCallers([lineup, screen("Bench", "ui/Bench.x")], [
      link({ sourceFile: "src/Zeta.x", sourceLine: 2 }),
      link({}),
      link({ sourceLine: 9 }),
    ]);
    expect(n).toBe(1);
    expect(lineup.invokedBy).toEqual([
      { filePath: "src/Match.x", symbol: "kickoff", line: 4, callName: "Lineup" },
      { filePath: "src/Zeta.x", symbol: "kickoff", line: 2, callName: "Lineup" },
    ]);
  });

  it("leaves a screen alone that only its own file calls, a namesake in another file, and a non-call edge", () => {
    const lineup = screen("Lineup", "ui/Lineup.x");
    const n = linkScreenCallers([lineup], [
      link({ sourceFile: "ui/Lineup.x" }),
      link({ targetFile: "ui/Other.x" }),
      link({ navigational: true }),
      link({ relation: "http" }),
      // A component rendered from another file is a plain call link, not an entry.
      link({ entry: undefined }),
      link({ targetSymbol: "Bench" }),
    ]);
    expect(n).toBe(0);
    expect(lineup.invokedBy).toBeUndefined();
  });
});

describe("linkScreenTransfers", () => {
  const started = (s: ScreenInfo, file: string): ScreenInfo => ({ ...s, invokedBy: [{ filePath: file, symbol: "kickoff", line: 1, callName: s.name }] });
  const hop = (over: Partial<SymbolLink>): SymbolLink =>
    link({ sourceFile: "src/Match.x", targetFile: "src/Bench.x", targetSymbol: "BENCH", callName: "BENCH", sourceLine: 7, ...over });

  it("leads a screen to the screens of the program its file transfers to, never to itself", () => {
    const lineup = started(screen("Lineup", "ui/Lineup.x"), "src/Match.x");
    const bench = started(screen("Bench", "ui/Bench.x"), "src/Bench.x");
    expect(linkScreenTransfers([lineup, bench], [hop({})], () => true)).toBe(1);
    expect(lineup.navigatesTo).toEqual(["Bench"]);
    expect(bench.navigatesTo).toEqual([]);
  });

  it("adds nothing for a call that returns, a program that starts no screen, or a link in the same file", () => {
    const lineup = started(screen("Lineup", "ui/Lineup.x"), "src/Match.x");
    const bench = started(screen("Bench", "ui/Bench.x"), "src/Bench.x");
    expect(linkScreenTransfers([lineup, bench], [hop({})], () => false)).toBe(0);
    expect(linkScreenTransfers([lineup, bench], [hop({ targetFile: "src/Empty.x" })], () => true)).toBe(0);
    expect(linkScreenTransfers([lineup, bench], [hop({ targetFile: "src/Match.x" })], () => true)).toBe(0);
    expect(lineup.navigatesTo).toEqual([]);
  });
});
