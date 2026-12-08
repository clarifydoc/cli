/**
 * Each overload of a caller that reaches one overload of a callee keeps its own link: the overload pass chose the callee
 * per call site, so a later call of a sibling overload never folds an earlier one into its row. Constructors, and members
 * a language writes apart from their class, stay one caller. Through the per-file pipeline, then both dedupes.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { dedupSymbolLinks } from "./symbol-dedup.js";
import { qualifyNestedSymbols } from "./owner-paths.js";
import type { Language, ProjectAnalysis } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function rows(files: Record<string, string>, language: Language, callName: RegExp): Promise<string[]> {
  const analyses = await analyzeEach(files, { language });
  const symbolLinks = dedupSymbolLinks(buildSymbolLinks(analyses)).filter((l) => l.relation !== "reference" && callName.test(l.callName));
  qualifyNestedSymbols({ symbolLinks } as unknown as ProjectAnalysis, analyses);
  return symbolLinks.map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}@${l.targetLine}`).sort();
}

describe("overloads of one caller reaching one callee overload", () => {
  it("Java: a later sibling overload's call keeps the earlier overload's link (real-repo FP)", async () => {
    const r = await rows({
      "league/Ticket.java": [
        "package league;",
        "import java.io.InputStream;",
        "class Ticket {",
        "  int findSeat(String name) { return 1; }",
        "  void sell(int seat, InputStream x, int price) { }",
        "  void sell(String name, InputStream x, int price) { sell(findSeat(name), x, price); }",
        "  void sell(int seat, InputStream x, long price) { sell(seat, x, (int) price); }",
        "}",
      ].join("\n"),
    }, "java", /^sell$/);
    expect(r).toEqual([
      "Ticket.sell(String,InputStream,int)@6 -> Ticket.sell(int,InputStream,int)@5",
      "Ticket.sell(int,InputStream,long)@7 -> Ticket.sell(int,InputStream,int)@5",
    ]);
  });

  it("Java: two calls of one overload's body stay one link", async () => {
    const r = await rows({
      "league/Ticket.java": [
        "package league;",
        "class Ticket {",
        "  void sell(int seat) { }",
        "  void sell(String name) { sell(1); sell(2); }",
        "}",
      ].join("\n"),
    }, "java", /^sell$/);
    expect(r).toEqual(["Ticket.sell(String)@4 -> Ticket.sell(int)@3"]);
  });

  it("Kotlin: secondary constructors delegating to one overload stay one caller", async () => {
    const r = await rows({
      "league/Club.kt": [
        "package league",
        "class Club(val name: String) {",
        "  fun rename(n: String) { }",
        "  fun rename(n: Int) { }",
        "  constructor(id: Int) : this(\"x\") { rename(\"a\") }",
        "  constructor(id: Long) : this(\"y\") { rename(\"b\") }",
        "}",
      ].join("\n"),
    }, "kotlin", /^rename$/);
    expect(r.length).toBe(1);
  });
});
