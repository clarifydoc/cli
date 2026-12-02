import { describe, it, expect } from "vitest";
import { linkScreenCallers } from "./screen-callers.js";
import type { ScreenInfo, SymbolLink } from "../types/analysis.js";

const screen = (name: string, filePath: string): ScreenInfo => ({
  name, formType: "Form", caption: null, dimensions: null, components: [], filePath, routePath: null, navigatesTo: [],
});
const link = (over: Partial<SymbolLink>): SymbolLink => ({
  sourceFile: "src/Match.x", sourceSymbol: "kickoff", sourceLine: 4, callName: "Lineup",
  targetFile: "ui/Lineup.x", targetSymbol: "Lineup", targetLine: 1, ...over,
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
      link({ targetSymbol: "Bench" }),
    ]);
    expect(n).toBe(0);
    expect(lineup.invokedBy).toBeUndefined();
  });
});
