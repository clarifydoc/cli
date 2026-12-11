/**
 * Each overload of a caller that reaches one overload of a callee keeps its own link: the overload pass chose the callee
 * per call site, so a later call of a sibling overload never folds an earlier one into its row. Constructors, and members
 * a language writes apart from their class, stay one caller there; the overloads of a member written apart from its
 * class are told apart as the functions of the file are (last block). Through the per-file pipeline, then both dedupes.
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

describe("overloads of one member written apart from its class", () => {
  it("C++: each out-of-line constructor overload keeps its call of a member (real-repo FP)", async () => {
    const r = await rows({
      "garage/whistle.hpp": [
        "namespace garage {",
        "class whistle {",
        "public:",
        "  whistle();",
        "  whistle(const char* tune);",
        "  whistle(int length);",
        "  void tune(const char* t);",
        "  void tune(int length);",
        "private:",
        "  void init(const char* t, int n);",
        "};",
        "}",
      ].join("\n"),
      "garage/whistle.cpp": [
        "#include \"whistle.hpp\"",
        "namespace garage {",
        "whistle::whistle() { init(\"\", 0); }",
        "whistle::whistle(const char* tune) { init(tune, 1); }",
        "whistle::whistle(int length) { init(\"\", length); }",
        "void whistle::tune(const char* t) { init(t, 1); }",
        "void whistle::tune(int length) { init(\"\", length); }",
        "void whistle::init(const char* t, int n) { }",
        "}",
      ].join("\n"),
    }, "cpp", /^init$/);
    expect(r).toEqual([
      "whistle.tune(const char*)@6 -> whistle.init@8",
      "whistle.tune(int)@7 -> whistle.init@8",
      "whistle.whistle()@3 -> whistle.init@8",
      "whistle.whistle(const char*)@4 -> whistle.init@8",
      "whistle.whistle(int)@5 -> whistle.init@8",
    ]);
  });
});
