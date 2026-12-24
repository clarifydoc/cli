/**
 * Kotlin: a parameter, a local or a loop variable passed where a type test of it holds is of the tested type too, so the
 * overload the test's type names is called. Through the real per-file pipeline and the linker; a target is named by the types
 * it is declared with, so no order of declaration decides.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";

const TYPES = `package league
interface Player
interface Loggable
open class Keeper : Player
class Winger : Player
class Captain : Keeper()
class Board {
  fun row(p: Player) { }
  fun row(k: Keeper) { }
  fun row(w: Winger) { }
`;

/** Per calling method, in the order of the calls: the types of the overload of `callee` each reaches; `?` for a tie, after the types it rests on where `tied` asks for them. */
async function reached(body: string, callee = "row", tied = false): Promise<Record<string, string>> {
  const root = await mkdtemp(join(tmpdir(), "smart-cast-"));
  const out = await mkdtemp(join(tmpdir(), "smart-cast-out-"));
  await writeFile(join(root, "Board.kt"), `${TYPES}${body}\n}`);
  const { analysis } = (await analyzeFile({
    file: { absolutePath: join(root, "Board.kt"), relativePath: "Board.kt", language: "kotlin" as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never))!;
  const methods = analysis.classes.find((c) => c.name === "Board")!.methods;
  const found: Record<string, string[]> = {};
  for (const l of buildSymbolLinks([analysis]).filter((x) => x.callName === callee).sort((a, b) => a.sourceLine - b.sourceLine)) {
    const target = methods.find((m) => m.name === callee && m.line === l.targetLine)!;
    (found[l.sourceSymbol.split(".").pop()!] ??= []).push([l.confidence !== "AMBIGUOUS" || tied ? target.params.map((p) => p.type).join(", ") : "", l.confidence === "AMBIGUOUS" ? "?" : ""].filter(Boolean).join(" "));
  }
  return Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.join(" + ")]));
}

describe("a Kotlin argument a type test holds for", () => {
  it("takes the tested type of a parameter in the branch, the arm or after the guard", async () => {
    expect(await reached(`
  fun branch(p: Player) {
    if (p is Keeper) row(p)
    else row(p)
  }
  fun other(p: Player) {
    if (p !is Keeper) row(p)
    else row(p)
  }
  fun arms(p: Player) {
    when (p) {
      is Keeper -> row(p)
      is Winger -> row(p)
      else -> row(p)
    }
  }
  fun guard(p: Player) {
    row(p)
    if (p !is Keeper) return
    row(p)
  }
  fun both(p: Player?, on: Boolean) { if (p is Keeper && on) row(p) }`)).toEqual({
      branch: "Keeper + Player", other: "Player + Keeper", arms: "Keeper + Winger + Player", guard: "Player + Keeper", both: "Keeper",
    });
  });

  it("takes it of a local, a loop variable and the subject a `when` declares", async () => {
    expect(await reached(`
  fun held(all: List<Player>) { val p: Player = all.first(); if (p is Keeper) row(p) }
  fun loop(all: List<Player>) { for (p in all) if (p is Keeper) row(p) }
  fun stated(all: List<Player>) { for (p: Player in all) { if (p is Winger) row(p) } }
  fun subject(all: List<Player>) { when (val p = all.first()) { is Keeper -> row(p) } }
  fun lambda(p: Player, all: List<Player>) { if (p is Keeper) all.forEach { row(p) } }`)).toEqual({
      held: "Keeper", loop: "Keeper", stated: "Winger", subject: "Keeper", lambda: "Keeper",
    });
  });

  it("tells the calls of one name apart, each arm's and each block's own", async () => {
    expect(await reached(`
  fun held(all: List<Player>) {
    val p: Player = all.first()
    when (p) { is Keeper -> row(p); is Winger -> row(p); else -> row(p) }
  }
  fun lambda(all: List<Player>) { all.forEach { p -> when (p) { is Keeper -> row(p); is Winger -> row(p) } } }
  fun blocks(keepers: List<Keeper>, wingers: List<Winger>, home: Boolean) {
    if (home) { val p: Keeper = keepers.first(); row(p) } else { val p: Winger = wingers.first(); row(p) }
  }`)).toEqual({ held: "Keeper + Winger + Player", lambda: "Keeper + Winger", blocks: "Keeper + Winger" });
  });

  it("keeps the declared type for another variable of the name, and outside the test", async () => {
    expect(await reached(`
  fun inner(p: Player, all: List<Player>) { if (p is Keeper) all.forEach { p: Player -> row(p) } }
  fun block(p: Player, all: List<Player>) { if (p is Keeper) { val p: Player = all.last(); row(p) } }
  fun closed(p: Player, all: List<Player>) {
    if (all.isEmpty()) { val p: Player = all.last(); if (p !is Keeper) return }
    row(p)
  }
  fun after(p: Player) {
    if (p is Keeper) { }
    row(p)
  }`)).toEqual({ inner: "Player", block: "Player", closed: "Player", after: "Player" });
  });

  it("takes only what every type of a test of several does", async () => {
    expect(await reached(`
  fun either(p: Player) { if (p is Keeper || p is Winger) row(p) }
  fun arm(p: Player) { when (p) { is Keeper, is Winger -> row(p) } }
  fun bare(p: Player) { when { p is Keeper, p is Winger -> row(p) } }`)).toEqual({ either: "Player", arm: "Player", bare: "Player" });
    expect(await reached(`
  fun mark(k: Keeper) { }
  fun mark(w: Winger) { }
  fun near(p: Player) { if (p is Keeper || p is Captain) mark(p) }`, "mark")).toEqual({ near: "Keeper" });
  });

  it("takes it after a cast or a contract check, in a loop on the test and where the test is negated twice", async () => {
    expect(await reached(`
  fun required(p: Player) { require(p is Keeper); row(p) }
  fun checked(p: Player) { check(p is Keeper) { "no" }; row(p) }
  fun cast(p: Player) { val k = p as Keeper; row(p) }
  fun not(p: Player) { if (!(p is Keeper)) return; row(p) }
  fun loop(p: Player) { while (p is Keeper) { row(p) } }
  fun joined(p: Player, home: Boolean) { if (home && (p is Keeper)) row(p) }
  fun last(p: Player) { when (p) { !is Keeper -> late(); else -> row(p) } }`)).toEqual({
      required: "Keeper", checked: "Keeper", cast: "Keeper", not: "Keeper", loop: "Keeper", joined: "Keeper", last: "Keeper",
    });
  });

  it("takes nothing from a test that guards nothing, or holds only elsewhere", async () => {
    expect(await reached(`
  fun value(p: Player) { val keeps = p is Keeper; row(p) }
  fun printed(p: Player) { println(p is Keeper); row(p) }
  fun lambda(p: Player, all: List<Player>) { val any = all.any { p is Keeper }; row(p) }
  fun both(p: Player, home: Boolean) { val both = p is Keeper && home; row(p) }
  fun mixed(p: Player, home: Boolean) { if (home || p is Keeper) row(p) }
  fun safe(p: Player) { val k = p as? Keeper; row(p) }
  fun wide(p: Player) { val any = p as Any; row(p) }
  fun message(p: Player) { require(late()) { p is Keeper }; row(p) }
  fun last(p: Player) { when (p) { is Keeper, is Winger -> late(); else -> row(p) } }`)).toEqual({
      value: "Player", printed: "Player", lambda: "Player", both: "Player", mixed: "Player", safe: "Player", wide: "Player", message: "Player", last: "Player",
    });
  });

  it("keeps the declared type's own overload where the tested type is nearer to none", async () => {
    expect(await reached(`
  fun mark(p: Player) { }
  fun mark(k: Keeper) { }
  fun nearer(k: Keeper) { if (k is Captain) mark(k) }
  fun between(p: Player) { if (p is Captain) mark(p) }
  fun wider(k: Keeper) { if (k is Player) mark(k) }`, "mark")).toEqual({ nearer: "Keeper", between: "Keeper", wider: "Keeper" });
    expect(await reached(`
  fun note(a: Any) { }
  fun note(all: List<String>) { }
  fun number(a: Any) { if (a is Int) note(a) }
  fun several(a: Any) { if (a is String || a is Int) note(a) }
  fun club(a: Any) { if (a is Winger) note(a) }
  fun list(a: Any) { if (a is List<*>) note(a) }`, "note")).toEqual({ number: "Any", several: "Any", club: "Any", list: "List<String>" });
  });

  it("rests a tie on the overload of the declared type, whichever is declared first", async () => {
    const lines = ["  fun mark(k: Keeper) { }", "  fun mark(p: Player) { }"];
    for (const declared of [lines, [...lines].reverse()]) {
      expect(await reached(`
${declared.join("\n")}
  fun moved(all: List<Player>) { var p: Player = all.first(); if (p is Keeper) { p = all.last(); mark(p) } }`, "mark", true)).toEqual({ moved: "Player ?" });
    }
  });

  it("leaves a tie where the name was given another value after the test", async () => {
    expect(await reached(`
  fun moved(all: List<Player>) { var p: Player = all.first(); if (p is Keeper) { p = all.last(); row(p) } }
  fun captured(all: List<Player>) { var p: Player = all.first(); all.forEach { x -> p = x }; if (p is Keeper) row(p) }`)).toEqual({
      moved: "?", captured: "?",
    });
  });

  it("never offers a value's overload for a class nobody can place", async () => {
    expect(await reached(`
  fun note(p: Player) { }
  fun note(text: String) { }
  fun required(p: Player) { require(p is Keeper); note(p) }`, "note")).toEqual({ required: "Player" });
  });

  it("stays of the declared type too, where the tested one has no overload or says nothing new", async () => {
    expect(await reached(`
  fun logged(p: Winger) { if (p is Loggable) row(p) }
  fun wider(p: Winger) { if (p is Player) row(p) }`)).toEqual({ logged: "Winger", wider: "Winger" });
    expect(await reached(`
  fun deeper(p: Player) { if (p is Captain) mark(p) }
  fun mark(k: Keeper) { }
  fun mark(w: Winger) { }`, "mark")).toEqual({ deeper: "Keeper" });
  });
});
