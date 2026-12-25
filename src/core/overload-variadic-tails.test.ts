/**
 * E-656: a variadic overload is scored by its tail's element type, and a value argument fits no library type its language
 * does not list as one of its supertypes. `new Failure(log, ref, minute)` among `(…, Code, Object...)`,
 * `(…, Throwable, Object...)` and `(…, Object...)` is the last one (real-repo FP).
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function analyzeAll(files: Record<string, string>, language: Language): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language });
}

/** `line callName -> target@line [ambiguous]` of every link out of `from`, by line. */
function picks(analyses: FileAnalysis[], from: string, name: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const l of buildSymbolLinks(analyses)) {
    if (l.sourceFile === from && l.callName.endsWith(name)) out.set(l.sourceLine, `@${l.targetLine}${l.confidence === "AMBIGUOUS" ? ` ambiguous(${l.overloadsFit})` : ""}`);
  }
  return out;
}

describe("a value argument beside a library-typed parameter, a variadic tail", () => {
  it("Java: an int or a String falls into the Object... tail, never a Throwable or a project class", async () => {
    const a = await analyzeAll({
      "league/Failure.java": [
        "package league;",
        "class Code {}",
        "class Log {}",
        "public class Failure extends Exception {",
        "    public Failure(Log log, Code code, Object... args) {}",
        "    public Failure(Log log, Throwable cause, Object... args) {}",
        "    public Failure(Log log, Object... args) {}",
        "}",
      ].join("\n"),
      "league/Match.java": [
        "package league;",
        "class Match {",
        "    void a(Log log, int minute) { throw new Failure(log, minute); }",
        "    void b(Log log, String player) { throw new Failure(log, player); }",
        "    void c(Log log, Code code) { throw new Failure(log, code); }",
        "    void d(Log log, Throwable cause) { throw new Failure(log, cause); }",
        "    void e(Log log) { throw new Failure(log, \"red card\", 7); }",
        "    void f(Log log, RuntimeException cause) { throw new Failure(log, cause, \"text\"); }",
        "}",
      ].join("\n"),
    }, "java");
    const at = picks(a, "league/Match.java", "Failure");
    expect(at.get(3)).toBe("@7");
    expect(at.get(4)).toBe("@7");
    expect(at.get(5)).toBe("@5");
    expect(at.get(6)).toBe("@6");
    expect(at.get(7)).toBe("@7");
    // A library exception is a Throwable (the language states its supertypes): the Throwable overload, not the longer tail.
    expect(at.get(8)).toBe("@6");
  });

  it("Java: the tail's element type picks the overload; an array passed whole counts as the element", async () => {
    const a = await analyzeAll({
      "league/Scoreboard.java": [
        "package league;",
        "public class Scoreboard {",
        "    public void show(String title, int... goals) {}",
        "    public void show(String title, String... names) {}",
        "    public void show(String title, Object... extras) {}",
        "}",
      ].join("\n"),
      "league/Report.java": [
        "package league;",
        "class Report {",
        "    void a(Scoreboard b) { b.show(\"t\", 1, 2); }",
        "    void b(Scoreboard b) { b.show(\"t\", \"x\", \"y\"); }",
        "    void c(Scoreboard b, int[] all) { b.show(\"t\", all); }",
        "    void d(Scoreboard b, String[] who) { b.show(\"t\", who); }",
        "    void e(Scoreboard b) { b.show(\"t\", 1, \"x\"); }",
        "    void f(Scoreboard b) { b.show(\"t\"); }",
        "}",
      ].join("\n"),
    }, "java");
    const at = picks(a, "league/Report.java", "show");
    expect(at.get(3)).toBe("@3");
    expect(at.get(4)).toBe("@4");
    expect(at.get(5)).toBe("@3");
    expect(at.get(6)).toBe("@4");
    expect(at.get(7)).toBe("@5");
    // Nothing in the tail: the three tie, as the compiler's ambiguity says.
    expect(at.get(8)).toBe("@5 ambiguous(3)");
  });

  it("Java: a lambda is no Object, neither a parameter's nor a tail's element (real-repo FP: an overload handing on to its sibling linked to itself)", async () => {
    const a = await analyzeAll({
      "league/Office.java": [
        "package league;",
        "import java.util.function.Function;",
        "import java.util.function.Supplier;",
        "class Office {",
        "    <T> T post(String url, Class<T> type, Object... rest) { return post(url, type, b -> b.as(type), rest); }",
        "    <T> T post(String url, Object type, Function<Office, T> how, Object... rest) { return how.apply(this); }",
        "    void note(Object text) {}",
        "    void note(Supplier<String> text) {}",
        "    void run(String club) { note(() -> club); }",
        "    void only(String url, Object type, Object... rest) {}",
        "    void only(String url, Class<?> type, Function<Office, String> how) {}",
        "    void last(Class<?> type) { only(\"/clubs\", type, b -> \"x\"); }",
        "}",
      ].join("\n"),
    }, "java");
    expect(picks(a, "league/Office.java", "post").get(5)).toBe("@6");
    expect(picks(a, "league/Office.java", "note").get(9)).toBe("@8");
    expect(picks(a, "league/Office.java", "only").get(12)).toBe("@11");
  });

  it("Kotlin: a vararg tail by element type", async () => {
    const a = await analyzeAll({
      "league/Board.kt": [
        "package league",
        "class Board {",
        "    fun show(title: String, vararg goals: Int) {}",
        "    fun show(title: String, vararg names: String) {}",
        "}",
        "class Use {",
        "    fun a(b: Board) { b.show(\"t\", 1, 2) }",
        "    fun b(b: Board) { b.show(\"t\", \"x\") }",
        "}",
      ].join("\n"),
    }, "kotlin");
    const at = picks(a, "league/Board.kt", "show");
    expect(at.get(7)).toBe("@3");
    expect(at.get(8)).toBe("@4");
  });

  it("Java: a C-style array declarator is an array, never the value its element type names", async () => {
    const a = await analyzeAll({
      "league/Tally.java": [
        "package league;",
        "class Tally {",
        "    static void sum(int counts[], int n) {}",
        "    static void sum(String name, int n) {}",
        "    void run() {",
        "        int mine[] = new int[2];",
        "        sum(mine, 1);",
        "    }",
        "}",
      ].join("\n"),
    }, "java");
    expect(picks(a, "league/Tally.java", "sum").get(7)).toBe("@3");
  });

  it("Java: a fixed-arity overload the argument fits outranks the variadic one; an array passed beside a fixed argument is no tail element", async () => {
    const a = await analyzeAll({
      "league/Folder.java": [
        "package league;",
        "class Folder {",
        "    String one(String path) { return path; }",
        "    String one(String... paths) { return paths[0]; }",
        "    static String make(int... inputs) { return make(1, inputs); }",
        "    static String make(int repeat, int... inputs) { return \"\"; }",
        "    String run(Folder f) { return f.one(\"club\"); }",
        "}",
      ].join("\n"),
    }, "java");
    const one = picks(a, "league/Folder.java", "one");
    expect(one.get(7)).toBe("@3");
    expect(picks(a, "league/Folder.java", "make").get(5)).toBe("@6");
  });

  it("Java: an inner class's overload over the outer class's type variable takes a String (outer T is no library type)", async () => {
    const a = await analyzeAll({
      "league/Table.java": [
        "package league;",
        "class Club {}",
        "public class Table<T> {",
        "    class Row {",
        "        void add(T entry) {}",
        "        void add(Club club) {}",
        "    }",
        "    void use(Table<String>.Row row) { row.add(\"red card\"); }",
        "}",
      ].join("\n"),
    }, "java");
    expect(picks(a, "league/Table.java", "add").get(8)).toBe("@5");
  });
});
