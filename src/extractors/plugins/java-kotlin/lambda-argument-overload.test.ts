/**
 * A call that passes on the parameter of a lambda around it chooses the overload by what the lambda is handed: the element
 * type of what the operator runs over, a map's key or value, the type written on the parameter. Where nothing says, the
 * overloads stay a tie. Through the real per-file pipeline and the linker.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "lambda-argument-"));
  const out = await mkdtemp(join(tmpdir(), "lambda-argument-out-"));
  return Promise.all(Object.entries(files).map(async ([rel, src]) => {
    await writeFile(join(root, rel), src);
    const language = rel.endsWith(".kt") ? "kotlin" : "java";
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    return result!.analysis;
  }));
}

/** For each calling method the overloads of `callee` it reaches in call order, by parameter type; `tie` where the link rests on one. */
async function chosen(files: Record<string, string>, callee: string): Promise<Record<string, string[]>> {
  const analyses = await analyze(files);
  const out: Record<string, string[]> = {};
  for (const l of buildSymbolLinks(analyses).filter((x) => x.callName.split(".").pop() === callee).sort((a, b) => a.sourceLine - b.sourceLine)) {
    const lines = files[l.targetFile]!.split("\n");
    const type = /\((?:\w+: )?(\w+)/.exec(lines[l.targetLine! - 1]!)![1]!;
    (out[l.sourceSymbol.split(".").pop()!] ??= []).push(l.confidence === "AMBIGUOUS" ? "tie" : type);
  }
  return out;
}

const model = `package league;
import java.util.*;
class Player { String name() { return ""; } }
class Referee { String name() { return ""; } }
class Line { Player player() { return null; } Referee referee; }
interface Squad { List<Player> all(); Map<String, Referee> byName(); Optional<Referee> first(); }
class Page<T> { }
`;

const sheet = (body: string): string => `package league;
import java.util.*;
class Sheet<P extends Player> {
  Squad squad;
  Referee whistle;
  void row(Player p) { }
  void row(Referee r) { }
  void row(String s) { }
${body}
}
`;

describe("Java overloads chosen by a lambda's parameter", () => {
  it("types the parameter by what the operator hands the lambda", async () => {
    const files = {
      "Model.java": model,
      "Sheet.java": sheet(`
  void written(List<Player> ps) { ps.forEach((Player p) -> row(p)); }
  void each(List<Player> ps) { ps.forEach(p -> row(p)); }
  void kept(List<Referee> rs) { rs.stream().filter(r -> r != null).map(r -> row(r)); }
  void names(List<String> ns) { ns.stream().map(n -> { row(n); return n; }); }
  void held(Optional<Referee> found) { found.map(r -> row(r)); }
  void bounded(List<P> ps) { ps.forEach(p -> row(p)); }
  void declared() { squad.all().stream().map(p -> row(p)); }
  void present() { squad.first().ifPresent(r -> row(r)); }
  void values(Map<String, Player> m) { m.forEach((k, v) -> row(v)); }
  void keys(Map<Referee, Player> m) { m.forEach((k, v) -> row(k)); }
  void pairs() { squad.byName().forEach((k, v) -> row(v)); }
  void groups(List<List<Player>> all) { all.forEach(g -> g.forEach(p -> row(p))); }
  void mapped(List<Line> lines) { lines.stream().map(l -> l.player()).forEach(p -> row(p)); }`),
    };
    expect(await chosen(files, "row")).toEqual({
      written: ["Player"], each: ["Player"], kept: ["Referee"], names: ["String"], held: ["Referee"], bounded: ["Player"], declared: ["Player"],
      present: ["Referee"], values: ["Player"], keys: ["Referee"], pairs: ["Referee"], groups: ["Player"], mapped: ["Player"],
    });
  });

  it("gives calls of two lambdas naming their parameter alike a link each", async () => {
    const files = {
      "Model.java": model,
      "Sheet.java": sheet(`
  void both(List<Player> ps, List<Referee> rs) {
    ps.forEach(x -> row(x));
    rs.forEach(x -> row(x));
    ps.forEach(x -> row(x));
  }`),
    };
    expect(await chosen(files, "row")).toEqual({ both: ["Player", "Referee"] });
  });

  it("leaves a tie where nothing says what the lambda is handed, and a name the lambda does not bind to its own declaration", async () => {
    const files = {
      "Model.java": model,
      "Sheet.java": sheet(`
  void library(Library lib) { lib.things().forEach(p -> row(p)); }
  void wildcard(List<?> all) { all.forEach(p -> row(p)); }
  void outer(List<Player> ps, Referee r) { ps.forEach(p -> row(r)); }
  void field(List<Player> ps) { ps.forEach(whistle -> row(this.whistle)); }
  void parameter(Referee p, List<Player> ps) { 
    ps.forEach(q -> row(q));
    row(p);
  }`),
    };
    expect(await chosen(files, "row")).toEqual({ library: ["tie"], wildcard: ["tie"], outer: ["Referee"], field: ["tie"], parameter: ["Player", "Referee"] });
  });

  it("reads a lambda over what a call or a field of the outer lambda's parameter declares", async () => {
    const files = {
      "Model.java": `${model}class Club { List<Referee> judges() { return null; } List<Player> bench; Club rival() { return null; } }`,
      "Sheet.java": sheet(`
  void called(List<Club> cs) { cs.forEach(c -> c.judges().forEach(j -> row(j))); }
  void field(List<Club> cs) { cs.forEach(c -> c.bench.forEach(b -> row(b))); }
  void further(List<Club> cs) { cs.stream().flatMap(c -> c.rival().judges().stream().map(j -> row(j))); }
  void unknown(List<Club> cs) { cs.forEach(c -> c.library().forEach(j -> row(j))); }`),
    };
    expect(await chosen(files, "row")).toEqual({ called: ["Referee"], field: ["Player"], further: ["Referee"], unknown: ["tie"] });
  });

  it("reads the parameter, local or field of a class body in the lambda that has the lambda's name for itself", async () => {
    const visit = (body: string): string => `ps.forEach(v -> each(new Visitor() { ${body} }));`;
    const files = {
      "Model.java": `${model}interface Visitor { void visit(Referee r); }`,
      "Sheet.java": sheet(`
  void parameter(List<Player> ps) { ${visit("public void visit(Referee v) { row(v); }")} }
  void local(List<Player> ps) { ${visit("public void visit(Referee r) { Referee v = r; row(v); }")} }
  void field(List<Player> ps) { ${visit("public void visit(Referee r) { row(v); } Referee v;")} }
  void own(List<Player> ps) { ${visit("public void visit(Referee r) { row(v); }")} }
  void after(List<Player> ps) { ps.forEach(v -> { each(new Visitor() { public void visit(Referee v) { } }); row(v); }); }
  void each(Visitor v) { }`),
    };
    expect(await chosen(files, "row")).toEqual({ parameter: ["Referee"], local: ["Referee"], field: ["Referee"], own: ["Player"], after: ["Player"] });
  });

  it("types an error operator's parameter only where the operator is not one a project class declares", async () => {
    const files = {
      "Model.java": `${model}class Outcome<T> { Outcome<T> onErrorMap(java.util.function.Function<T, T> f) { return this; } }`,
      "Sheet.java": sheet(`
  void row(Throwable t) { }
  void library(Mono<Player> found) { found.doOnError(e -> row(e)); }
  void own(Outcome<Player> outcome) { outcome.onErrorMap(e -> { row(e); return e; }); }`),
    };
    expect(await chosen(files, "row")).toEqual({ library: ["Throwable"], own: ["tie"] });
  });
});

describe("Kotlin overloads chosen by a lambda's parameter", () => {
  it("reads `it`, a named parameter and a scope function's value", async () => {
    const files = {
      "Model.kt": `package league
class Player
class Referee
interface Squad { fun all(): List<Player> }
`,
      "Sheet.kt": `package league
class Sheet(val squad: Squad) {
  fun row(p: Player) { }
  fun row(r: Referee) { }
  fun row(s: String) { }
  fun implicit(ps: List<Player>) { ps.forEach { row(it) } }
  fun named(rs: List<Referee>) { rs.map { r -> row(r) } }
  fun written(rs: List<Any>) { rs.map { r: Referee -> row(r) } }
  fun declared() { squad.all().forEach { p -> row(p) } }
  fun scoped(r: Referee?) { r?.let { row(it) } }
  fun nearer(ps: List<Player>) { ps.forEach { p -> val x: Referee = whistle(p); row(x) } }
  fun again(ps: List<Player>) { ps.forEach { p -> run { val p: Referee = whistle(); row(p) } } }
  fun unknown(lib: Library) { lib.things().forEach { row(it) } }
  fun parts(ps: List<Pair<Player, Referee>>) { ps.forEach { (a, b) -> row(b) } }
}
`,
    };
    expect(await chosen(files, "row")).toEqual({
      implicit: ["Player"], named: ["Referee"], written: ["Referee"], declared: ["Player"], scoped: ["Referee"], nearer: ["Referee"], again: ["Referee"],
      unknown: ["tie"], parts: ["tie"],
    });
  });
});

describe("Kotlin overloads chosen inside a nested lambda and a type test", () => {
  const files = (body: string): Record<string, string> => ({
    "Model.kt": `package league
open class Player
class Keeper : Player()
class Winger : Player()
class Referee
class Club(val captain: Referee) {
  val bench: List<Player> = listOf()
  fun judges(): List<Referee> = listOf()
}
interface Clubs { fun all(): List<Club>; fun one(): Club? }
interface Visitor { fun visit(player: Club) }
`,
    "Sheet.kt": `package league
class Sheet(val clubs: List<Club>, val repo: Clubs) {
  fun row(p: Player) { }
  fun row(k: Keeper) { }
  fun row(r: Referee) { }
  fun row(s: String) { }
${body}
}
`,
  });

  it("reads a lambda over what a call or a property of the outer lambda's parameter declares", async () => {
    expect(await chosen(files(`
  fun implicit() { clubs.forEach { c -> c.judges().forEach { row(it) } } }
  fun named() { clubs.forEach { c -> c.bench.map { b -> row(b) } } }
  fun declared() { repo.all().forEach { c -> c.judges().forEach { row(it) } } }
  fun scoped() { repo.one()?.let { c -> c.judges().first().let { row(it) } } }
  fun property() { clubs.forEach { c -> c.captain.let { row(it) } } }
  fun written(cs: List<Any>) { cs.forEach { c: Club -> c.judges().forEach { row(it) } } }
  fun redeclared() { clubs.forEach { c -> run { val c: Library = library(); c.judges().forEach { row(it) } } } }`), "row")).toEqual({
      implicit: ["Referee"], named: ["Player"], declared: ["Referee"], scoped: ["Referee"], property: ["Referee"], written: ["Referee"], redeclared: ["tie"],
    });
  });

  it("takes the type an `is` test leaves the parameter with, and the declared one where the test does not hold", async () => {
    expect(await chosen(files(`
  fun branch(ps: List<Player>) { ps.forEach { p -> if (p is Keeper) row(p) } }
  fun otherwise(ps: List<Player>) { ps.forEach { p -> if (p is Keeper) rest() else row(p) } }
  fun early(ps: List<Player>) { ps.forEach { p -> if (p !is Keeper) return@forEach; row(p) } }
  fun failed(ps: List<Player>) { ps.forEach { if (it !is Keeper) row(it) } }
  fun elsewhere(ps: List<Player>) { ps.forEach { p -> if (p !is Keeper || late()) rest() else row(p) } }
  fun arm(ps: List<Player>) { ps.forEach { p -> when (p) { is Keeper -> row(p); else -> rest() } } }
  fun bareArm(ps: List<Player>) { ps.forEach { when { it is Keeper -> row(it); else -> rest() } } }
  fun text(ps: List<Any>) { ps.forEach { p -> when (p) { is String -> row(p) } } }
  fun after(ps: List<Player>) { ps.forEach { p -> if (p is Keeper) rest(); row(p) } }
  fun joined(ps: List<Player>) { ps.forEach { p -> if (ready() && p is Keeper && row(p)) rest() } }`), "row")).toEqual({
      branch: ["Keeper"], otherwise: ["Player"], early: ["Keeper"], failed: ["Player"], elsewhere: ["Keeper"], arm: ["Keeper"], bareArm: ["Keeper"], text: ["String"],
      after: ["Player"], joined: ["Keeper"],
    });
  });

  it("leaves a tie where a test may hold but its region is not read, up to the end of the lambda that binds the name", async () => {
    expect(await chosen(files(`
  fun either(ps: List<Player>) { ps.forEach { p -> if (p is Keeper || p is Winger) row(p) } }
  fun arms(ps: List<Player>) { ps.forEach { p -> when (p) { is Keeper, is Winger -> row(p); else -> rest() } } }
  fun rest(ps: List<Player>) { ps.forEach { p -> when (p) { !is Keeper -> late(); else -> row(p) } } }
  fun required(ps: List<Player>) { ps.forEach { p -> require(p is Keeper); row(p) } }
  fun cast(ps: List<Player>) { ps.forEach { p -> p as Keeper; row(p) } }
  fun nested(ps: List<Player>, all: List<Any>) { ps.forEach { p -> all.forEach { p -> require(p is Keeper) }; row(p) } }`), "row")).toEqual({
      either: ["tie"], arms: ["tie"], rest: ["tie"], required: ["tie"], cast: ["tie"], nested: ["Player"],
    });
  });
});

describe("Java overloads chosen by a generic factory's result", () => {
  it("reads the type every overload of the factory declares, and none where they differ", async () => {
    const files = {
      "Gate.java": `package league;
class Pass<T, O> {
  static <T> Pass<T, Void> of(Class<T> holder) { return null; }
  static <T> Pass<T, Void> of(Badge<T> badge) { return null; }
  static <T, O> Pass<T, O> of(Class<T> holder, O opts) { return null; }
  static <T> Pass<T, Void> cut(Class<T> holder) { return null; }
  static <T> Badge<T> cut(Badge<T> badge) { return null; }
  static Pass<Gate, Void> book(int count) { return null; }
  static Pass<Gate, Void>[] book() { return null; }
}
class Badge<T> { }
class Gate {
  <T, O> T admit(Pass<T, O> pass) { return null; }
  <T> T admit(Badge<T> badge) { return admit(Pass.of(badge)); }
  <T> T admit(Class<T> holder) { return admit(Pass.of(holder)); }
  void mixed(Badge<Gate> badge) { admit(Pass.cut(badge)); }
  void several() { admit(Pass.book()); }
}
`,
    };
    const { admit, mixed, several } = await chosen(files, "admit");
    expect(admit).toEqual(["Pass", "Pass"]);
    expect(mixed).toEqual(["tie"]);
    expect(several).toEqual(["tie"]);
  });
});
