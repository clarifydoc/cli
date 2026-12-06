/**
 * A Java method holding one name in sibling blocks under different types (`Keeper k` in one branch, `Striker k` in
 * the next, a `catch (ClubException k)`) types a call by the declaration whose block holds it, never by the first
 * one: the first reading contradicted the right unique-global target and vetoed it.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "sibling-"));
  const out = await mkdtemp(join(tmpdir(), "sibling-out-"));
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: "java" as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const method = (a: FileAnalysis, name: string) => [...a.functions, ...a.classes.flatMap((c) => c.methods)].find((f) => f.name.endsWith(name))!;

const keeper = `package league;
class Keeper { int saves() { return 1; } }
`;
const striker = `package league;
class Striker { int goals() { return 2; } int message() { return 3; } }
`;
const caller = `package league;
import java.io.IOException;
class Report {
  void write(Object rs) {
    if (rs instanceof Keeper) {
      Keeper k = (Keeper) rs;
      k.saves();
    } else {
      Striker k = (Striker) rs;
      k.goals();
    }
  }
  void fail(Object rs) {
    try { run(); }
    catch (java.io.IOException k) { k.getMessage(); }
    Striker s = null;
    try { run(); }
    catch (RuntimeException s2) { s2.getMessage(); }
  }
  void run() {}
}
`;

describe("Java locals of one name in sibling blocks", () => {
  it("states each declaration's block and links every call to its own type", async () => {
    const files = await Promise.all([analyze("Keeper.java", keeper), analyze("Striker.java", striker), analyze("Report.java", caller)]);
    const report = files[2]!;
    const write = method(report, "write");
    expect((write.localTypes ?? []).filter((l) => l.name === "k").map((l) => [l.type, l.line, l.endLine])).toEqual([
      ["Keeper", 6, 8],
      ["Striker", 9, 11],
    ]);
    const links = buildSymbolLinks(files).filter((l) => l.sourceSymbol.endsWith("write")).map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(links).toContain("k.saves -> Keeper.java");
    expect(links).toContain("k.goals -> Striker.java");
  });

  it("a name declared under one type in every block keeps one method-wide entry; a third block of another type scopes all", async () => {
    const same = `package league;
class Report {
  void write(boolean a) {
    if (a) { Keeper k = null; k.saves(); }
    else { Keeper k = null; k.saves(); }
  }
  void mixed(boolean a) {
    if (a) { Keeper k = null; k.saves(); }
    else if (!a) { Striker k = null; k.goals(); }
    else { Keeper k = null; k.saves(); }
  }
}
`;
    const files = await Promise.all([analyze("Keeper.java", keeper), analyze("Striker.java", striker), analyze("Report.java", same)]);
    expect(method(files[2]!, "write").localTypes).toEqual([{ name: "k", type: "Keeper" }]);
    expect((method(files[2]!, "mixed").localTypes ?? []).map((l) => [l.type, l.line, l.endLine])).toEqual([["Keeper", 8, 8], ["Striker", 9, 9], ["Keeper", 10, 10]]);
    const links = buildSymbolLinks(files).filter((l) => l.sourceSymbol.endsWith("mixed")).map((l) => `${l.callName}@${l.sourceLine} -> ${l.targetFile}`);
    expect(links).toEqual(expect.arrayContaining(["k.saves@8 -> Keeper.java", "k.goals@9 -> Striker.java"]));
  });

  it("types a catch parameter beside a local of the same name", async () => {
    const src = `package league;
import java.io.IOException;
class Report {
  void fail() {
    {
      Striker se = new Striker();
      se.goals();
    }
    try { run(); }
    catch (IOException se) { se.message(); }
  }
  void run() {}
}
`;
    const files = await Promise.all([analyze("Striker.java", striker), analyze("Report.java", src)]);
    const fail = method(files[1]!, "fail");
    expect((fail.localTypes ?? []).filter((l) => l.name === "se").map((l) => [l.line, l.endLine])).toEqual([[6, 8], [10, 10]]);
    const links = buildSymbolLinks(files).filter((l) => l.sourceSymbol.endsWith("fail")).map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(links).toContain("se.goals -> Striker.java");
    expect(links).not.toContain("se.message -> Striker.java");
  });

  it("a method-level `var x = own()` after sibling-block locals of the name is typed by the method's return type", async () => {
    const base = `package league;
public class Match {
  public static class BaseSpec { public void setScore(int s) {} public void setVenue(String v) {} }
  public static class FriendlySpec extends BaseSpec {}
}
`;
    const decoyA = `package league;
class Fixture { void setScore(int s) {} void setVenue(String v) {} }
`;
    const decoyB = `package league;
class Ticket { void setScore(int s) {} void setVenue(String v) {} }
`;
    const src = `package league.test;
import league.Match;
class ReportTest {
  private static Match.BaseSpec spec(Object r) { return null; }
  Object build(boolean a) {
    Object resource;
    if (a) {
      var spec = new Match.FriendlySpec();
      spec.setScore(1);
      resource = spec;
    } else {
      var spec = new Match.BaseSpec();
      spec.setScore(2);
      resource = spec;
    }
    var spec = spec(resource);
    spec.setScore(3);
    spec.setVenue("home");
    return resource;
  }
}
`;
    const files = await Promise.all([analyze("Match.java", base), analyze("Fixture.java", decoyA), analyze("Ticket.java", decoyB), analyze("ReportTest.java", src)]);
    const build = method(files[3]!, "build");
    const spec = (build.localTypes ?? []).filter((l) => l.name === "spec");
    expect(spec.map((l) => l.from ?? l.type)).toEqual(["Match.FriendlySpec", "Match.BaseSpec", "spec()"]);
    expect(spec[2]!.line).toBe(16);
    const links = buildSymbolLinks(files).filter((l) => l.sourceSymbol.endsWith("build")).map((l) => `${l.callName}@${l.sourceLine} -> ${l.targetFile}`);
    expect(links).toEqual(expect.arrayContaining(["spec.setVenue@18 -> Match.java", "spec.setScore@9 -> Match.java"]));
    expect(links.filter((l) => /Fixture|Ticket/.test(l))).toEqual([]);
  });
});
