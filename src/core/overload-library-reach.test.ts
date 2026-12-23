/**
 * A call whose class chain reaches a library supertype: an overload a literal or primitive argument cannot fill is no link
 * (the library's overload is the one called), a supertype's overload that fits takes the call, and a library constant is
 * never an array.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

function callsFrom(analyses: FileAnalysis[], from: string, name: string): string[] {
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === from && l.callName.endsWith(name))
    .map((l) => `${l.sourceLine} ${l.targetSymbol}@${l.targetLine} [${l.strategy}${l.overloadsFit ? ` fit=${l.overloadsFit}` : ""}]`)
    .sort();
}

const BASE = [
  "package league;",
  "import java.sql.Photo;",
  "import java.sql.Whistle;",
  "import junit.framework.TestCase;",
  "public abstract class MatchBase extends TestCase {",
  "    public static void same(Photo a, Photo b) {}",
  "    public static void same(String m, Whistle a, Whistle b) {}",
  "    public void kickoff() {}",
  "    public void open(String sql, int mode) {}",
  "    public void open(String sql, int[] modes) {}",
  "    public void open(String sql, String[] names) {}",
  "}",
].join("\n");

describe("a class chain that reaches a library supertype", () => {
  it("Java: a value argument no project overload takes links nothing; the right overload and inherited members stay", async () => {
    const a = await analyzeEach({
      "league/MatchBase.java": BASE,
      "league/Use.java": [
        "package league;",
        "import java.sql.Photo;",
        "import java.sql.Statement;",
        "public class Use extends MatchBase {",
        "    int total() { return 3; }",
        "    void count() { int n = total(); same(22, n); }",
        "    void message() { same(\"msg\", 4, total()); }",
        "    void literals() { same(1, 2); }",
        "    void photos(Photo x, Photo y) { same(x, y); }",
        "    void inherited() { kickoff(); }",
        "    void scalar() { open(\"sql\", Statement.RETURN_KEYS); }",
        "    void number() { open(\"sql\", 1); }",
        "    void array(String[] names) { open(\"sql\", names); }",
        "}",
      ].join("\n"),
    }, { language: "java" });
    const calls = callsFrom(a, "league/Use.java", "");
    const at = (line: number): string[] => calls.filter((c) => c.startsWith(`${line} `) && !c.includes("Use.total"));
    expect(at(6)).toEqual([]);
    expect(at(7)).toEqual([]);
    expect(at(8)).toEqual([]);
    expect(at(9)).toEqual(["9 MatchBase.same@6 [inheritance]"]);
    expect(at(10)).toEqual(["10 MatchBase.kickoff@8 [inheritance]"]);
    // A library constant is no array: the int overload, never an array overload and no tie.
    expect(at(11)).toEqual(["11 MatchBase.open@9 [inheritance]"]);
    expect(at(12)).toEqual(["12 MatchBase.open@9 [inheritance]"]);
    expect(at(13)).toEqual(["13 MatchBase.open@11 [inheritance]"]);
  });

  it("Java: a constant of a project class may be an array: both overloads stay, no scalar pick", async () => {
    const a = await analyzeEach({
      "league/Squad.java": [
        "package league;",
        "public class Squad {",
        "    static final String[] NAMES = {\"a\"};",
        "    static final int SIZE = 11;",
        "    public static void pick(String s, int n) {}",
        "    public static void pick(String s, String[] n) {}",
        "    void names() { pick(\"x\", Squad.NAMES); }",
        "    void size() { pick(\"x\", Squad.SIZE); }",
        "}",
      ].join("\n"),
    }, { language: "java" });
    const calls = callsFrom(a, "league/Squad.java", "pick");
    // A project constant is of a type the project says: both overloads stay a tie (fit=2) whatever its name.
    expect(calls).toEqual(["7 Squad.pick@6 [direct fit=2]", "8 Squad.pick@6 [direct fit=2]"]);
    expect(calls.some((c) => /Squad\.pick@5 \[[^\]]*\]/.test(c) && c.startsWith("7 ") && !c.includes("fit="))).toBe(false);
  });

  it("Java: a supertype of the project that fits takes the call a nearer class's overloads misfit", async () => {
    const a = await analyzeEach({
      "league/Root.java": [
        "package league;",
        "public abstract class Root extends junit.framework.TestCase {",
        "    public static void same(int a, int b) {}",
        "}",
      ].join("\n"),
      "league/MatchBase.java": BASE.replace("extends TestCase", "extends Root").replace("import junit.framework.TestCase;\n", ""),
      "league/Use.java": [
        "package league;",
        "public class Use extends MatchBase {",
        "    void run() { same(1, 2); }",
        "}",
      ].join("\n"),
    }, { language: "java" });
    expect(callsFrom(a, "league/Use.java", "same")).toEqual(["3 Root.same@3 [inheritance]"]);
  });

  it("Java: a chain that ends inside the project keeps the one overload of the arity", async () => {
    const a = await analyzeEach({
      "league/MatchBase.java": BASE.replace(" extends TestCase", "").replace("import junit.framework.TestCase;\n", ""),
      "league/Use.java": [
        "package league;",
        "public class Use extends MatchBase {",
        "    void run() { same(1, 2); }",
        "}",
      ].join("\n"),
    }, { language: "java" });
    expect(callsFrom(a, "league/Use.java", "same")).toEqual(["3 MatchBase.same@5 [inheritance]"]);
  });

  it("a supertype the project only extends is a library's: the chain through it is judged as one the project never names", async () => {
    // A hand-marked part (`ClassInfo.extension`): what a language with extension blocks states of a library type.
    const linksOver = async (part: boolean): Promise<string[]> => {
      const a = await analyzeEach({
        "league/MatchBase.java": BASE,
        "league/TestCase.java": "package league;\npublic class TestCase {\n    void rest() {}\n}",
        "league/Use.java": "package league;\npublic class Use extends MatchBase {\n    void literals() { same(1, 2); }\n}",
      }, { language: "java" });
      const testCase = a.find((x) => x.filePath === "league/TestCase.java")!.classes[0]!;
      if (part) testCase.extension = true;
      return callsFrom(a, "league/Use.java", "same");
    };
    expect(await linksOver(false)).toEqual(["3 MatchBase.same@6 [inheritance]"]);
    expect(await linksOver(true)).toEqual([]);
  });

  it("a call the library is shown to declare drops a sibling call over the same library type only, one extended here included", async () => {
    const base = (name: string, up: string): string => BASE.replace("class MatchBase extends TestCase", `class ${name} extends ${up}`).replace("import junit.framework.TestCase;\n", "");
    const a = await analyzeEach({
      "league/LibraryTypes.java": "package league;\npublic class TestCase {}\nclass CupCase {}",
      "league/MatchBase.java": base("MatchBase", "TestCase"),
      "league/CupBase.java": base("CupBase", "CupCase"),
      "league/Use.java": "package league;\npublic class Use extends MatchBase {\n    void literals() { same(1, 2); }\n    void unknown() { same(cup.first(), cup.last()); }\n}",
      "league/CupUse.java": "package league;\npublic class CupUse extends CupBase {\n    void unknown() { same(cup.first(), cup.last()); }\n}",
    }, { language: "java" });
    for (const c of a.find((x) => x.filePath === "league/LibraryTypes.java")!.classes) c.extension = true;
    expect(callsFrom(a, "league/Use.java", "same")).toEqual([]);
    expect(callsFrom(a, "league/CupUse.java", "same")).toEqual(["3 CupBase.same@5 [inheritance]"]);
  });
});
