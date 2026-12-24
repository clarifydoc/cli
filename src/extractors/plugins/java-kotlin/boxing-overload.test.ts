/**
 * Java looks for an overload that takes every argument as it is, among a class's own and inherited ones together, before one
 * that boxes or unboxes an argument (`calls.valueForm`). Through the real per-file pipeline and the linker; a target is named
 * by its class and the parameters it is declared with, so no order of declaration decides.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "boxing-"));
  const out = await mkdtemp(join(tmpdir(), "boxing-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: (rel.endsWith(".kt") ? "kotlin" : "java") as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

/** Per calling method: the overloads its calls of `callee` reach, written `Class.name(types)`, with ` ?` where the link rests on a tie. */
async function reached(files: Record<string, string>, callee: string): Promise<Record<string, string>> {
  const analyses = await Promise.all(Object.entries(files).map(([rel, src]) => analyze(rel, src)));
  const out: Record<string, string[]> = {};
  for (const l of buildSymbolLinks(analyses)) {
    if (l.callName.split(".").pop() !== callee || l.strategy === "interface-fanout") continue;
    const at = analyses.find((a) => a.filePath === l.targetFile)!;
    const [cls, name] = l.targetSymbol.split(".");
    const m = at.classes.find((c) => c.name === cls)!.methods.find((x) => x.name === name && x.line === l.targetLine)!;
    (out[l.sourceSymbol.split(".").pop()!] ??= []).push(`${l.targetSymbol}(${m.params.map((p) => p.type).join(", ")})${l.confidence === "AMBIGUOUS" ? " ?" : ""}`);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.sort().join(" + ")]));
}

const board = (body: string): Record<string, string> => ({
  "Board.java": `package league;
import java.util.List;
import java.util.Map;
class Board {
${body}
}
class Match { }
class Club { }
`,
});

describe("Java overloads: an argument is boxed or unboxed last", () => {
  const PUT = ["  void put(int goals) { }", "  void put(Object goals) { }"];
  const calls = `
  Integer best;
  Integer top() { return null; }
  int low() { return 0; }
  void boxedParameter(Integer g) { put(g); }
  void primitiveParameter(int g) { put(g); }
  void factory() { put(Integer.valueOf(3)); }
  void cast(Object g) { put((Integer) g); }
  void boxedResult() { put(top()); }
  void primitiveResult() { put(low()); }
  void boxedElement(List<Integer> all) { all.forEach(g -> put(g)); }
  void unboxedElement(List<Integer> all) { for (int g : all) put(g); }
  void boxedReference(List<Integer> all) { all.forEach(this::put); }
  void typeArgument(Map<String, Integer> all) { put(all.get("late")); }
  void literal() { put(5); }
  void nothing() { put(null); }
  void twoOnALine(int worst) { put(best); put(worst); }`;
  it.each([["declared narrow first", PUT], ["declared wide first", [...PUT].reverse()]])("takes the overload an argument needs no conversion for, %s", async (_, put) => {
    const boxed = "Board.put(Object)";
    const primitive = "Board.put(int)";
    expect(await reached(board(`${put.join("\n")}${calls}`), "put")).toEqual({
      boxedParameter: boxed, factory: boxed, cast: boxed, boxedResult: boxed, boxedElement: boxed, boxedReference: boxed, typeArgument: boxed, nothing: boxed,
      primitiveParameter: primitive, primitiveResult: primitive, unboxedElement: primitive, literal: primitive,
      twoOnALine: `${boxed} + ${primitive}`,
    });
  });

  it("unboxes where nothing else takes the argument, and never boxes to another type's box", async () => {
    const files = board(`
  void put(int goals) { }
  void put(String name) { }
  void only(Integer g) { put(g); }`);
    expect(await reached(files, "put")).toEqual({ only: "Board.put(int)" });
    const own = board(`
  void own(Long x) { }
  void own(Object x) { }
  void mix(Integer x) { }
  void mix(long x) { }
  void primitive(int x) { own(x); mix(x); }
  void boxed(Integer x) { own(x); mix(x); }`);
    expect(await reached(own, "own")).toEqual({ primitive: "Board.own(Object)", boxed: "Board.own(Object)" });
    expect(await reached(own, "mix")).toEqual({ primitive: "Board.mix(long)", boxed: "Board.mix(Integer)" });
  });

  it("reads a name one block declares a primitive and another its box by the block around the call", async () => {
    const files = board(`
  void put(int goals) { }
  void put(Object goals) { }
  void go(List<Integer> all) {
    for (int g = 0; g < 3; g++) put(g);
    for (Integer g : all) {
      put(g);
    }
  }`);
    const links = buildSymbolLinks([await analyze("Board.java", files["Board.java"]!)]).filter((l) => l.callName === "put");
    expect(links.map((l) => `${l.sourceLine - 1} -> ${l.targetLine}`)).toEqual(["8 -> 6", "10 -> 7"]);
  });

  it("reads the declaration a name means where it is passed: a pattern, a `var`, a field, a nested class's parameter", async () => {
    const files = board(`
  void put(int goals) { }
  void put(Integer goals) { }
  void put(Object goals) { }
  Integer g;
  void pattern(Object o) { if (o instanceof Integer n) { put(n); } int n = 3; }
  void field(boolean late) { if (late) { int g = 1; } put(g); }
  void guessed() { { int n = 1; } var n = Integer.valueOf(3); put(n); }
  void inner(int n) { new Object() { void run(Integer n) { put(n); } }; }
  void outer(Integer n) { new Object() { void run(int n) { } }; put(n); }
  void arms(int at, Integer n) { switch (at) { case 1: put(n); break; default: put(at); } }
  void held(Integer n) { Runnable r = () -> put(n); }`);
    expect(await reached(files, "put")).toEqual({
      pattern: "Board.put(Integer)", field: "Board.put(Integer)", guessed: "Board.put(Integer)", inner: "Board.put(Integer)", outer: "Board.put(Integer)",
      arms: "Board.put(Integer) + Board.put(int)", held: "Board.put(Integer)",
    });
  });

  it("takes a type parameter of the method for a box, the primitive for a primitive", async () => {
    const files = board(`
  <T> void any(T t) { }
  void any(int t) { }
  <T extends Number> void bounded(T t) { }
  void bounded(int t) { }
  void boxed(Integer x) { any(x); bounded(x); }
  void primitive(int x) { any(x); bounded(x); }`);
    expect(await reached(files, "any")).toEqual({ boxed: "Board.any(T)", primitive: "Board.any(int)" });
    expect(await reached(files, "bounded")).toEqual({ boxed: "Board.bounded(Number)", primitive: "Board.bounded(int)" });
  });

  it("leaves a tie where another argument may refuse the overload that boxes nothing", async () => {
    const files = board(`
  void pair(int at, Club club) { }
  void pair(Object at, Match match) { }
  void known(Integer at, Match match) { pair(at, match); }
  void club(Integer at, Club club) { pair(at, club); }
  void open(Integer at) { pair(at, unknown()); }`);
    expect(await reached(files, "pair")).toEqual({ known: "Board.pair(Object, Match)", club: "Board.pair(int, Club)", open: expect.stringMatching(/ \?$/) });
  });
});

const TALLY = `package league;
abstract class Tally extends cup.Base implements Kicks {
  void add(int goals) { }
  void add(long goals) { }
  void score(String who) { }
  void lone(int x) { }
  void wide(int x) { }
  void row(Match m) { }
  void same(Object x) { }
  private void hidden(int x) { }
}
interface Kicks { default void kick(int x) { } }
class Match { }
`;
const BASE = `package cup;
public class Base {
  void apart(int x) { }
  public void open(int x) { }
}
`;
const season = (body: string): Record<string, string> => ({ "Tally.java": TALLY, "Base.java": BASE, "SeasonTally.java": `package league;
class SeasonTally extends Tally {
${body}
}
` });

describe("Java overloads: a superclass's overload is a candidate beside the class's own", () => {
  it("prefers the inherited one that takes the primitive as it is to the own one that boxes it", async () => {
    const files = season(`
  void add(short goals) { }
  void add(Number goals) { }
  void int_(int x) { add(x); }
  void long_(long x) { add(x); }
  void short_(short x) { add(x); }
  void boxed(Integer x) { add(x); }
  void double_(double x) { add(x); }
  static void typed(SeasonTally t, int x) { t.add(x); }
  void self(int x) { this.add(x); }`);
    expect(await reached(files, "add")).toEqual({
      int_: "Tally.add(int)", long_: "Tally.add(long)", typed: "Tally.add(int)", self: "Tally.add(int)",
      short_: "SeasonTally.add(short)", boxed: "SeasonTally.add(Number)", double_: "SeasonTally.add(Number)",
    });
  });

  it("judges a class's only method of the name too", async () => {
    const files = season(`
  void lone(Number x) { }
  void score(int points) { }
  void wide(long x) { }
  void row(Object o) { }
  void kick(Number x) { }
  void same(Object x) { }
  void go(int x, long y, Match m, String s) {
    lone(x);
    score("Rovers");
    wide(x);
    row(m);
    kick(x);
    same(s);
  }
  void stay(Integer x, long y, String s) {
    lone(x);
    score(5);
    wide(y);
    row(s);
    kick(x);
  }`);
    const of = async (name: string): Promise<unknown> => reached(files, name);
    expect(await of("lone")).toEqual({ go: "Tally.lone(int)", stay: "SeasonTally.lone(Number)" });
    expect(await of("score")).toEqual({ go: "Tally.score(String)", stay: "SeasonTally.score(int)" });
    expect(await of("wide")).toEqual({ go: "Tally.wide(int)", stay: "SeasonTally.wide(long)" });
    expect(await of("row")).toEqual({ go: "Tally.row(Match)", stay: "SeasonTally.row(Object)" });
    expect(await of("kick")).toEqual({ go: "Kicks.kick(int)", stay: "SeasonTally.kick(Number)" });
    expect(await of("same")).toEqual({ go: "SeasonTally.same(Object)" });
  });

  it("stays on the class's own where the inherited one is not its to call", async () => {
    const files = season(`
  void hidden(Object x) { }
  void apart(Number x) { }
  void open(Number x) { }
  void go(int x) { hidden(x); apart(x); open(x); }`);
    expect(await reached(files, "hidden")).toEqual({ go: "SeasonTally.hidden(Object)" });
    expect(await reached(files, "apart")).toEqual({ go: "SeasonTally.apart(Number)" });
    expect(await reached(files, "open")).toEqual({ go: "Base.open(int)" });
  });

  it("tells an own overload for the box from the inherited one for its primitive", async () => {
    const files = { "Marks.java": `package league;
class Marks {
  void mark(int goals) { }
  void sum(Integer goals) { }
}
class SeasonMarks extends Marks {
  void mark(Integer goals) { }
  void sum(int goals) { }
  void primitive(int g) { mark(g); sum(g); }
  void boxed(Integer g) { mark(g); sum(g); }
}
` };
    expect(await reached(files, "mark")).toEqual({ primitive: "Marks.mark(int)", boxed: "SeasonMarks.mark(Integer)" });
    expect(await reached(files, "sum")).toEqual({ primitive: "SeasonMarks.sum(int)", boxed: "Marks.sum(Integer)" });
  });

  it("never takes a static method of an interface, which nothing under it inherits", async () => {
    const files = { "Rule.java": `package league;
interface Rules {
  static void add(int goals) { }
  default void take(int goals) { }
}
class Rule implements Rules {
  void add(Number goals) { }
  void take(Number goals) { }
  void go(int g) { add(g); take(g); }
}
class Desk {
  Rule rule;
  void typed(int g) { rule.add(g); }
}
` };
    expect(await reached(files, "add")).toEqual({ go: "Rule.add(Number)", typed: "Rule.add(Number)" });
    expect(await reached(files, "take")).toEqual({ go: "Rules.take(int)" });
  });

  it("changes nothing for a language that boxes no argument apart (Kotlin)", async () => {
    const files = { "Tally.kt": `package league
open class Tally {
  fun add(goals: Int) { }
}
class SeasonTally : Tally() {
  fun add(goals: Number) { }
  fun go(x: Int?) { add(x) }
}
` };
    expect(await reached(files, "add")).toEqual({ go: "SeasonTally.add(Number)" });
  });
});
