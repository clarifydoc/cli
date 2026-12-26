/**
 * The linker reads its input as data: a copy of it through JSON, which splits every object two places share, gives the
 * same answers in the same order, and so does a per-file loop that takes the files in another order. What it gives is data
 * too.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { leagueAnalyses, leagueInput } from "./linker-project-testkit.js";
import { linkProject } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";

/** The objects of `value` two places hold. */
function sharedIn(value: unknown): number {
  const seen = new Set<object>();
  let shared = 0;
  const visit = (v: unknown): void => {
    if (typeof v !== "object" || v === null) return;
    if (seen.has(v)) { shared++; return; }
    seen.add(v);
    Object.values(v).forEach(visit);
  };
  visit(value);
  return shared;
}

/** A copy without any object two places share. */
const isolated = (analyses: FileAnalysis[]): FileAnalysis[] => JSON.parse(JSON.stringify(analyses)) as FileAnalysis[];

/** Everything one run of the linker gives. */
const run = (analyses: FileAnalysis[], loopOrder?: readonly number[]) => linkProject({ ...leagueInput(analyses), loopOrder });

/** `value` with every object in it closed for writing: a write throws. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(frozen);
  return value;
}

describe("the linker's input and output are data", () => {
  let analyses: FileAnalysis[];
  let expected: ReturnType<typeof run>;
  beforeAll(async () => {
    analyses = await leagueAnalyses();
    // `structuredClone` keeps what is shared shared.
    expected = run(structuredClone(analyses));
  }, 60_000);

  it("holds every shape the tests below are about", () => {
    expect(sharedIn(analyses)).toBeGreaterThan(0);
    expect(sharedIn(isolated(analyses))).toBe(0);
    expect(expected.links.filter((l) => l.handed !== undefined).length).toBeGreaterThan(3);
    expect(expected.attributeWrites!.map((w) => w.member)).toEqual(["name", "status"]);
    expect(expected.links.some((l) => l.targetFile === "garage/club/v2/club.go" && l.callName === "c.Sell")).toBe(true);
    expect(expected.libraryTypes).toEqual([{ file: "web/roster.ts", names: [["Squad", "declared"]] }]);
    expect(expected.patches).toEqual([
      { file: "garage/play/play.go", import: 0, specifiers: ["club"] },
      { file: "engine/club.cpp", class: 0, name: "Club", namespace: "Away" },
    ]);
    expect(new Set(expected.links.map((l) => l.sourceFile.split("/")[0]))).toEqual(new Set(["web", "api", "jobs", "garage", "engine", "lawn", "shop"]));
  });

  it("gives nothing a copy through JSON would lose", () => {
    expect(JSON.parse(JSON.stringify(expected))).toEqual(expected);
  });

  it("is read and never written", () => {
    expect(JSON.stringify(run(frozen(structuredClone(analyses))))).toBe(JSON.stringify(expected));
  });

  it("gives the same answers from a copy that shares nothing", () => {
    expect(JSON.stringify(run(isolated(analyses)))).toBe(JSON.stringify(expected));
  });

  it("gives the same answers in the same order whatever order the per-file loop takes the files in", () => {
    const positions = analyses.map((_, i) => i);
    const orders = [[...positions].reverse(), [...positions.slice(5), ...positions.slice(0, 5)], [...positions].sort((a, b) => ((a * 7) % 17) - ((b * 7) % 17))];
    for (const order of orders) expect(JSON.stringify(run(isolated(analyses), order))).toBe(JSON.stringify(expected));
  });
});
