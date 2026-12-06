/**
 * E-658: a call whose argument count no overload of the receiver's own class accepts continues into the supertypes
 * (superclass chain, then interfaces) before it links nothing. Only a call on a receiver of a known type climbs; a language
 * whose name lookup stops at the declaring class (C++) never does.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function analyzeAll(files: Record<string, string>, language: Language): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language });
}

function callsFrom(analyses: FileAnalysis[], from: string, name: string): string[] {
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === from && l.callName.endsWith(name))
    .map((l) => `${l.sourceLine} ${l.targetSymbol}@${l.targetLine} [${l.strategy}${l.overloadsFit ? ` fit=${l.overloadsFit}` : ""}]`)
    .sort();
}

describe("an arity no own overload accepts continues into the supertypes", () => {
  it("Java: the inherited overload is linked, the own one stays, a namesake decoy and an unknown receiver stay unlinked", async () => {
    const a = await analyzeAll({
      "league/Base.java": [
        "package league;",
        "class Kickoff {}",
        "class Whistle {}",
        "class Base {",
        "    void handle(Kickoff k) {}",
        "    void handle(Kickoff k, Whistle w) {}",
        "}",
      ].join("\n"),
      "league/Mid.java": [
        "package league;",
        "class Mid extends Base {",
        "    void handle(Kickoff k, int a, int b, int c) {}",
        "    void handle(Kickoff k, String s, int a, int b, int c) {}",
        "}",
      ].join("\n"),
      "league/Child.java": [
        "package league;",
        "class Child extends Mid {",
        "    void handle(Kickoff k, int a, int b) {}",
        "    void handle(Kickoff k, int a, int b, int c, int d, int e) {}",
        "    void own(Kickoff k) {",
        "        handle(k);",
        "        this.handle(k, 1, 2);",
        "    }",
        "}",
      ].join("\n"),
      "league/Decoy.java": [
        "package league;",
        "class Decoy {",
        "    void handle(Kickoff k, Whistle w, int a, int b, int c, int d) {}",
        "    void handle(Kickoff k, Whistle w, int a, int b, int c) {}",
        "}",
      ].join("\n"),
      "league/Use.java": [
        "package league;",
        "class Use {",
        "    void run(Child c, Kickoff k, Object unknown) {",
        "        c.handle(k);",
        "        c.handle(k, new Whistle());",
        "        c.handle(k, 1, 2);",
        "        c.handle(k, 1, 2, 3);",
        "        unknown.handle(k);",
        "    }",
        "}",
      ].join("\n"),
    }, "java");
    const calls = callsFrom(a, "league/Use.java", "handle");
    expect(calls).toContain("4 Base.handle@5 [inheritance]");
    expect(calls).toContain("5 Base.handle@6 [inheritance]");
    expect(calls).toContain("6 Child.handle@3 [injection]");
    expect(calls).toContain("7 Mid.handle@3 [inheritance]");
    // The receiver of unknown type is nobody's: no link, the decoy's handle included.
    expect(calls.some((c) => c.startsWith("8 "))).toBe(false);
    const own = callsFrom(a, "league/Child.java", "handle");
    expect(own).toContain("6 Base.handle@5 [inheritance]");
    expect(own).toContain("7 Child.handle@3 [direct]");
  });

  it("Java: an interface's overload of that arity is the call's when no class declares it", async () => {
    const a = await analyzeAll({
      "league/Referee.java": [
        "package league;",
        "interface Referee {",
        "    void warn(String name);",
        "    void warn(String name, int minute);",
        "}",
      ].join("\n"),
      "league/Official.java": [
        "package league;",
        "abstract class Official implements Referee {",
        "    void warn(String name, int minute, int card) {}",
        "    void warn(String name, int minute, int card, int extra) {}",
        "}",
      ].join("\n"),
      "league/Use.java": [
        "package league;",
        "class Use {",
        "    void run(Official o) {",
        "        o.warn(\"a\");",
        "        o.warn(\"a\", 1, 2);",
        "    }",
        "}",
      ].join("\n"),
    }, "java");
    const calls = callsFrom(a, "league/Use.java", "warn");
    expect(calls).toContain("4 Referee.warn@3 [inheritance]");
    expect(calls).toContain("5 Official.warn@3 [injection]");
  });

  it("Kotlin and C#: the supertype's overload of the call's arity is linked", async () => {
    const kotlin = await analyzeAll({
      "league/Base.kt": [
        "package league",
        "class Kickoff",
        "open class Base {",
        "    fun handle(k: Kickoff) {}",
        "    fun handle(k: Kickoff, n: Int) {}",
        "}",
      ].join("\n"),
      "league/Child.kt": [
        "package league",
        "class Child : Base() {",
        "    fun handle(k: Kickoff, a: Int, b: Int) {}",
        "    fun handle(k: Kickoff, s: String, a: Int, b: Int) {}",
        "}",
      ].join("\n"),
      "league/Use.kt": [
        "package league",
        "class Use {",
        "    fun run(c: Child, k: Kickoff) {",
        "        c.handle(k)",
        "        c.handle(k, 1)",
        "        c.handle(k, 1, 2)",
        "    }",
        "}",
      ].join("\n"),
    }, "kotlin");
    expect(callsFrom(kotlin, "league/Use.kt", "handle")).toEqual([
      "4 Base.handle@4 [inheritance]",
      "5 Base.handle@5 [inheritance]",
      "6 Child.handle@3 [injection]",
    ]);
    const csharp = await analyzeAll({
      "League/Base.cs": [
        "namespace League {",
        "  class Kickoff {}",
        "  class Base {",
        "    public void Handle(Kickoff k) {}",
        "    public void Handle(Kickoff k, int n) {}",
        "  }",
        "}",
      ].join("\n"),
      "League/Child.cs": [
        "namespace League {",
        "  class Child : Base {",
        "    public void Handle(Kickoff k, int a, int b) {}",
        "    public void Handle(Kickoff k, string s, int a, int b) {}",
        "  }",
        "}",
      ].join("\n"),
      "League/Use.cs": [
        "namespace League {",
        "  class Use {",
        "    void Run(Child c, Kickoff k) {",
        "      c.Handle(k);",
        "      c.Handle(k, 1);",
        "      c.Handle(k, 1, 2);",
        "    }",
        "  }",
        "}",
      ].join("\n"),
    }, "csharp");
    expect(callsFrom(csharp, "League/Use.cs", "Handle")).toEqual([
      "4 Base.Handle@4 [inheritance]",
      "5 Base.Handle@5 [inheritance]",
      "6 Child.Handle@3 [injection]",
    ]);
  });

  it("Groovy: the superclass's overload is linked", async () => {
    const a = await analyzeAll({
      "league/Base.groovy": [
        "package league",
        "class Kickoff {}",
        "class Base {",
        "    void handle(Kickoff k) {}",
        "    void handle(Kickoff k, int n) {}",
        "}",
      ].join("\n"),
      "league/Child.groovy": [
        "package league",
        "class Child extends Base {",
        "    void handle(Kickoff k, int a, int b) {}",
        "    void handle(Kickoff k, String s, int a, int b) {}",
        "}",
      ].join("\n"),
      "league/Use.groovy": [
        "package league",
        "class Use {",
        "    void run(Child c, Kickoff k) {",
        "        c.handle(k)",
        "        c.handle(k, 1, 2)",
        "    }",
        "}",
      ].join("\n"),
    }, "groovy");
    expect(callsFrom(a, "league/Use.groovy", "handle")).toEqual(["4 Base.handle@4 [inheritance]", "5 Child.handle@3 [injection]"]);
  });

  it("C++: a derived class's name hides the base's overloads, so the surplus call links nothing", async () => {
    const a = await analyzeAll({
      "league.cpp": [
        "struct Kickoff {};",
        "struct Base {",
        "    void handle(Kickoff k) {}",
        "    void handle(Kickoff k, int n) {}",
        "};",
        "struct Child : Base {",
        "    void handle(Kickoff k, int a, int b) {}",
        "    void handle(Kickoff k, const char* s, int a, int b) {}",
        "};",
        "void run(Child c, Kickoff k) {",
        "    c.handle(k);",
        "    c.handle(k, 1, 2);",
        "}",
      ].join("\n"),
    }, "cpp");
    const calls = callsFrom(a, "league.cpp", "handle");
    expect(calls.some((c) => c.startsWith("11 "))).toBe(false);
    expect(calls.some((c) => c.startsWith("12 "))).toBe(true);
  });
});
