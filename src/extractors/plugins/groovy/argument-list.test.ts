/**
 * An argument list that goes on over lines states its count and kinds as a one-line one does, so the call reaches the overload
 * they name (real-repo FP shape: a call through a package path kept a guessed overload EXTRACTED).
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";
import { argumentList } from "./argument-list.js";
import { constructedChain, constructedClass, methodArguments } from "./construction-args.js";

/** The lines after the first one, as the call scan hands them over. */
const after = (lines: string[]) => (max: number) => lines.map((l) => `\n${l}`).join("").slice(0, max);
/** What the call opening on the first line passes. */
const passes = (text: string) => {
  const [first, ...rest] = text.split("\n");
  return methodArguments(first!, first!.indexOf("(") + 1, after(rest));
};

describe("Groovy argument lists over lines", () => {
  it("counts top-level arguments across lines, past comments, strings and closures", () => {
    expect(passes("r.add(\n  club,\n  2)")).toEqual({ argCount: 2, argKinds: ["@club", "int"] });
    expect(passes("r.add(\n)")).toEqual({ argCount: 0 });
    expect(passes("r.add(club, // the (home, side\n  /* a, b) */ 2)")).toEqual({ argCount: 2, argKinds: ["@club", "int"] });
    expect(passes("r.add(club,\n  { a, b ->\n    kick(a, b)\n  })")).toEqual({ argCount: 2, argKinds: ["@club", "->2"] });
    expect(passes("r.add('''one, (\n  two''', \"\"\"x) ${a.join(\", \")}\n\"\"\")")).toEqual({ argCount: 2, argKinds: ["string", "string"] });
    expect(passes("r.add([1,\n  2], new Garage(\n    1, 2))")).toEqual({ argCount: 2, argKinds: ["?", "Garage"] });
    expect(passes("r.add(club\n    .coach\n    .home())")).toEqual({ argCount: 1, argKinds: [".club.coach.home()"] });
    // The comma after the last argument adds none.
    expect(passes("r.add(\n  club,\n  2,\n)")).toEqual({ argCount: 2, argKinds: ["@club", "int"] });
  });

  it("counts a closure behind the `)` that ends the list, not one on the next line", () => {
    expect(passes("r.add(\n  club) { x ->\n}")).toEqual({ argCount: 2, argKinds: ["@club", "->1"] });
    expect(passes("r.add(\n  club)\n{ x -> }")).toEqual({ argCount: 1, argKinds: ["@club"] });
  });

  it("states nothing for a map, a spread, a list with no end, a mismatched bracket or a very long one", () => {
    expect(passes("r.add(name: club,\n  seats: 2)")).toBeNull();
    expect(passes("r.add(club,\n  (key): 2)")).toBeNull();
    expect(passes("r.add(club,\n  *more)")).toBeNull();
    expect(passes("r.add(club,\n  2")).toBeNull();
    expect(passes("r.add(club,\n  2]")).toBeNull();
    expect(passes("r.add(club,\n  'open\n  ')")).toBeNull();
    expect(passes(`r.add(club,\n${"  1,\n".repeat(400)}  2)`)).toBeNull();
    // Without the lines after it, an open list is no list.
    expect(methodArguments("r.add(club,", 6)).toBeNull();
  });

  it("reads slashy strings, interpolations, type arguments and comparisons on one line", () => {
    expect(passes("r.add(/a(,b\\//, 2)")).toEqual({ argCount: 2, argKinds: ["string", "int"] });
    expect(passes("r.add($/a(,b/$, 2)")).toEqual({ argCount: 2, argKinds: ["string", "int"] });
    expect(passes("r.add(goals / 2, games / 3)")).toEqual({ argCount: 2 });
    expect(passes("r.add(\"a\", \"${x.join(\", \")}\")")).toEqual({ argCount: 2, argKinds: ["string", "string"] });
    expect(passes("r.add(new HashMap<String, List<Club>>(), 1)")).toEqual({ argCount: 2, argKinds: ["?", "int"] });
    expect(passes("r.add(a < b, c > d)")).toEqual({ argCount: 2 });
  });

  it("states a literal's or a construction's type only when it is the whole argument", () => {
    expect(passes("r.add(\"a\".length())")).toEqual({ argCount: 1 });
    expect(passes("r.add(\"a\".trim().length())")).toEqual({ argCount: 1 });
    expect(passes("r.add(\"a\".trim() + 1)")).toEqual({ argCount: 1, argKinds: ["string"] });
    expect(passes("r.add({\n  say 'a -> b'\n})")).toEqual({ argCount: 1, argKinds: ["->"] });
    expect(passes("r.add(\"a\" == club)")).toEqual({ argCount: 1 });
    expect(passes("r.add(\"a\" as Club)")).toEqual({ argCount: 1 });
    expect(passes("r.add(\"a\" + (b ? 1 : 2) + 'c')")).toEqual({ argCount: 1, argKinds: ["string"] });
    expect(passes("r.add(\"\"\"\n  a\n\"\"\".stripIndent())")).toEqual({ argCount: 1, argKinds: ["string"] });
    expect(passes("r.add(new Pitch(p).home())")).toEqual({ argCount: 1, argKinds: [".new Pitch().home()"] });
    expect(passes("r.add(new Pitch(p) as Club)")).toEqual({ argCount: 1 });
  });

  it("keeps a string a string through its operators, its own members, an index and a cast to String", () => {
    const string = { argCount: 1, argKinds: ["string"] };
    for (const whole of ["\"-\" * 40", "\"abc\" - \"b\"", "\"abc\" - /b?/", "\"abc\"[0..1]", "\"abc\"[0].toUpperCase()", "\"a\" as String", "\"a\" + b as String",
      "\"abc\".substring(1)", "\"abc\".repeat(2)", "\"abc\".multiply(2)", "\"a %s\".formatted(b)", "\"abc\".take(2).padLeft(4) * 2"]) {
      expect(passes(`r.add(${whole})`), whole).toEqual(string);
      expect(passes(`r.add(\n  ${whole})`), whole).toEqual(string);
    }
    for (const other of ["\"a\" * 2 == b", "\"a\" + b as Club", "\"abc\"[0].length()", "\"abc\"*.toUpperCase()", "\"abc\"[0] ? 1 : 2", "\"a\" as Club", "\"a\" << b"]) {
      expect(passes(`r.add(${other})`), other).toEqual({ argCount: 1 });
    }
  });

  it("divides after `++`, `--` and a value at the start of a far indented line", () => {
    expect(passes("r.add(i++ / 2, 3)\ndef half = 6 / 3")).toEqual({ argCount: 2, argKinds: ["?", "int"] });
    expect(passes("r.add(i-- / 2, 3)\ndef half = 6 / 3")).toEqual({ argCount: 2, argKinds: ["?", "int"] });
    expect(passes(`r.add(goals\n${" ".repeat(30)}/ 2, 3)\ndef half = 6 / 3`)).toEqual({ argCount: 2, argKinds: ["?", "int"] });
    // After a single operator the operand is a slashy string.
    expect(passes("r.add(a + /b, c/, 3)")).toEqual({ argCount: 2, argKinds: ["?", "int"] });
    expect(passes("r.add(a - /b, c/, 3)")).toEqual({ argCount: 2, argKinds: ["?", "int"] });
  });

  it("reads past a literal of any length on the call's line", () => {
    const long = `"${"x".repeat(5000)}"`;
    expect(passes(`r.add(${long}, 2)`)).toEqual({ argCount: 2, argKinds: ["string", "int"] });
    expect(passes(`r.add(${long}, club,\n  2)`)).toEqual({ argCount: 3, argKinds: ["string", "@club", "int"] });
    expect(passes(`r.add(${long}.concat(${long}).trim(), 2)`)).toEqual({ argCount: 2, argKinds: ["string", "int"] });
    expect(constructedClass(`new Pitch(${long}, 2).home()`, after([]))).toBeNull();
    expect(constructedChain(`new Pitch(${long}, 2).home()`, after([]))).toBe("new Pitch().home()");
  });

  it("hands back the text after the list", () => {
    expect(argumentList("f(a, b) + 1", 2)).toEqual({ args: ["a", "b"], end: 5, rest: " + 1" });
  });

  it("types a local by a construction read over lines, or by the chain that goes on from it", () => {
    expect(constructedClass("new Pitch(", after(["  a, b)", "  x.mark()"]))).toBe("Pitch");
    expect(constructedClass("new Pitch(", after(["  a, b).home()"]))).toBeNull();
    expect(constructedChain("new Pitch(", after(["  a, b).home()", "x.mark()"]))).toBe("new Pitch().home()");
    expect(constructedClass("new Pitch(a)", after(["  .home()"]))).toBeNull();
    expect(constructedChain("new Pitch(a)", after(["  .home()", "  .coach", "x.mark()"]))).toBe("new Pitch().home().coach");
    expect(constructedClass("new Pitch(a", after(["  ) as Club"]))).toBeNull();
    // A comment between the construction and its chain, or behind either, ends nothing.
    for (const lines of [["  // the home side", "  .home()"], ["  /* the home side */", "  .home() // at kickoff"]]) {
      expect(constructedClass("new Pitch(a) // the pitch", after(lines))).toBeNull();
      expect(constructedChain("new Pitch(a) // the pitch", after([...lines, "x.mark()"]))).toBe("new Pitch().home()");
    }
    expect(constructedClass("new Pitch(a) // the pitch", after(["  // the home side", "  x.mark()"]))).toBe("Pitch");
    // A chain that runs past the text read names no type.
    expect(constructedChain("new Pitch(a)", after(Array.from({ length: 80 }, () => "  .home()")))).toBeNull();
  });

  it("reaches the overload a multi-line call names, and a local's member through its chain", async () => {
    const scan = await scanFiles({
      "build.gradle": "apply plugin: 'groovy'\n",
      "src/main/groovy/com/example/league/Fixtures.groovy": [
        "package com.example.league",
        "class Fixtures {",
        "  static String read(File sheet) { \"\" }",
        "  static String read(InputStream input, boolean deep = true) { \"\" }",
        "}",
        "class Pitch {",
        "  Pitch(String name, int seats) {}",
        "  Club home() { null }",
        "  void mark() {}",
        "}",
        "class Club { void mark() {} }",
      ].join("\n"),
      "src/main/groovy/com/example/cars/Report.groovy": [
        "package com.example.cars",
        "import com.example.league.Fixtures",
        "import com.example.league.Pitch",
        "class Report {",
        "  def run(path) {",
        "    com.example.league.Fixtures.read(new File(",
        "      path))",
        "    Fixtures.read(",
        "      System.in, false)",
        "    Fixtures.read(new File(path))",
        "    def side = new Pitch(",
        "      \"home\", 2).home()",
        "    side.mark()",
        "  }",
        "}",
      ].join("\n"),
    });
    try {
      const at = (line: number) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("Report.groovy") && l.sourceLine === line && /read|mark/.test(l.callName)).map((l) => `${l.targetLine} ${l.confidence}`);
      expect(at(6)).toEqual(["3 EXTRACTED"]);
      expect(at(8)).toEqual(["4 INFERRED"]);
      expect(at(10)).toEqual(["3 INFERRED"]);
      expect(at(13)).toEqual(["11 INFERRED"]);
    } finally {
      await scan.done();
    }
  }, 120_000);

  it("reads many open lists over lines in linear time", async () => {
    const wide = `class Spec {\n  def run(r) {\n${"    r.f(a / b, \"x\", new Club(\n".repeat(5000)}\n  }\n}\n`;
    const started = Date.now();
    await analyzeEach({ "Spec.groovy": wide }, { language: "groovy" });
    // One line of many constructions left open, each behind a literal.
    await analyzeEach({ "Spec.groovy": `class Spec {\n  def run(r) {\n    ${"r.f(new Club(\"a long name\", ".repeat(5000)}\n  }\n}\n` }, { language: "groovy" });
    expect(Date.now() - started).toBeLessThan(5000);
  }, 60_000);
});
