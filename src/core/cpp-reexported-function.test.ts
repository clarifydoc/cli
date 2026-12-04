import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A C++ using-declaration naming a function (`using detail::rank;` inside `namespace league`) re-exports it under the
 * enclosing namespace: `league::rank(c)` calls `league::detail::rank`. A name nothing declares links nothing.
 */
const FILES: Record<string, string> = {
  "league/rank.h": [
    `namespace club {`,
    `namespace league {`,
    `namespace detail {`,
    `int rank(int club) { return club; }`,
    `int points(int club) { return club * 3; }`,
    `}  // namespace detail`,
    `using detail::rank;`,
    `using detail::ghost;`,
    `}  // namespace league`,
    `}  // namespace club`,
    ``,
  ].join("\n"),
  "other/rank.h": [
    `namespace other {`,
    `int rank(int car) { return car; }`,
    `int points(int car) { return car; }`,
    `int ghost(int car) { return car; }`,
    `}`,
    ``,
  ].join("\n"),
  "league/inside.cpp": [
    `#include "rank.h"`,
    `namespace club {`,
    `namespace league {`,
    `int promotion(int club) { return rank(club) + ghost(club); }`,
    `}`,
    `}`,
    ``,
  ].join("\n"),
  "league/table.cpp": [
    `#include "rank.h"`,
    `namespace club {`,
    `int standing(int club) {`,
    `  return league::rank(club) + league::ghost(club) + league::points(club);`,
    `}`,
    `}`,
    `int relegation(int club) { return club::league::rank(club); }`,
    ``,
  ].join("\n"),
};

describe("C++ function re-exported by a using-declaration", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cpp-reexport-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const from = (caller: string) =>
    summary.symbolLinks.filter((l) => l.sourceFile === "league/table.cpp" && l.sourceSymbol === caller && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetSymbol}`);

  it("links a qualified call to the function the namespace re-exports", () => {
    expect(from("standing").filter((t) => t.endsWith("-> rank")).length).toBe(1);
    expect(from("relegation").filter((t) => t.endsWith("-> rank")).length).toBe(1);
  });
  it("links a bare call made inside the namespace", () => {
    const t = summary.symbolLinks.filter((l) => l.sourceFile === "league/inside.cpp" && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetSymbol}`);
    expect(t.filter((x) => x.endsWith("-> rank")).length).toBe(1);
    expect(t.filter((x) => x.includes("ghost"))).toEqual([]);
  });
  it("links nothing for a re-exported name nothing declares", () => {
    expect(from("standing").filter((t) => t.includes("ghost"))).toEqual([]);
  });
  it("does not re-export a name the namespace never used", () => {
    expect(from("standing").filter((t) => t.includes("points"))).toEqual([]);
  });
});
