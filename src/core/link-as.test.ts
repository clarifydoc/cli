import { describe, expect, it } from "vitest";
import { stampLinkAs } from "./symbol-linker.js";
import type { SymbolLink } from "../types/analysis.js";

const link = (confidence?: SymbolLink["confidence"]): SymbolLink => ({
  sourceFile: "lib/match.dart",
  sourceSymbol: "Match.kickoff",
  sourceLine: 3,
  callName: "whistle",
  targetFile: "lib/referee.dart",
  targetSymbol: "Referee.whistle",
  targetLine: 9,
  confidence,
  strategy: "direct",
  relation: "calls",
});

describe("CallInfo.linkAs stamped on a link", () => {
  it("replaces the strategy and weakens a sure link", () => {
    const got = stampLinkAs(link("EXTRACTED"), { strategy: "dialog-result", confidence: "INFERRED" });
    expect([got.strategy, got.confidence, got.relation]).toEqual(["dialog-result", "INFERRED", "calls"]);
  });
  it("treats a link without confidence as sure", () => {
    expect(stampLinkAs(link(), { confidence: "INFERRED" }).confidence).toBe("INFERRED");
  });
  it("never upgrades a weaker link", () => {
    expect(stampLinkAs(link("AMBIGUOUS"), { strategy: "dialog-result", confidence: "INFERRED" }).confidence).toBe("AMBIGUOUS");
  });
  it("states a relation only when asked", () => {
    expect(stampLinkAs(link("EXTRACTED"), { relation: "reference" }).relation).toBe("reference");
    expect(stampLinkAs(link("EXTRACTED"), {}).relation).toBe("calls");
  });
});
