import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A function inside `namespace league { namespace { … } }` has no namespace of its own (no other file reaches it), but
 * its code still looks a relative qualifier (`match::Report`, `match::done()`) up from `league`: the enclosing named
 * namespace is its scope, and only that. A same-named class or function of an unrelated namespace is not reached.
 */
const FILES: Record<string, string> = {
  "league.h": `namespace league {\nnamespace match {\nclass Report {\npublic:\n  void print();\n};\nvoid done();\n}\n}\n`,
  "league.cpp": `#include "league.h"\nnamespace league {\nnamespace match {\nvoid Report::print() {}\nvoid done() {}\n}\n}\n`,
  "other.h": `namespace other {\nnamespace match {\nclass Report {\npublic:\n  void print();\n};\nvoid done();\n}\n}\n`,
  "other.cpp": `#include "other.h"\nnamespace other {\nnamespace match {\nvoid Report::print() {}\nvoid done() {}\n}\n}\n`,
  "kickoff.cpp": [
    `#include "league.h"`,
    `#include "other.h"`,
    `namespace league {`,
    `namespace {`,
    `void kickoff() {`,
    `  match::Report r;`,
    `  r.print();`,
    `  match::done();`,
    `}`,
    `}  // namespace`,
    `}`,
    ``,
    `namespace elsewhere {`,
    `namespace {`,
    `void decoy() {`,
    `  match::Report r;`,
    `  r.print();`,
    `}`,
    `}  // namespace`,
    `}`,
    ``,
  ].join("\n"),
};

describe.each([
  ["ANTLR", undefined],
  ["regex", "no-antlr"],
] as const)("C++ anonymous namespace keeps the enclosing scope (%s front end)", (_name, feature) => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cpp-anon-scope-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    const previous = process.env.CLARIFYDOC_FEATURES;
    if (feature) process.env.CLARIFYDOC_FEATURES = feature;
    try {
      await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    } finally {
      if (previous === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = previous;
    }
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const linkOf = (symbol: string) =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === symbol && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetFile}`);

  it("reaches the class and the function through the namespace around the anonymous one", () => {
    expect(linkOf("kickoff")).toContain("r.print -> league.cpp");
    expect(linkOf("kickoff")).toContain("match.done -> league.cpp");
    expect(linkOf("kickoff").some((l) => l.endsWith("other.cpp"))).toBe(false);
  });

  it("reaches nothing from an unrelated namespace", () => {
    expect(linkOf("decoy")).toEqual([]);
  });

  it("keeps the function's namespace and id as they were", async () => {
    const files = (await import("fs")).readdirSync(join(dir, "out"), { recursive: true }).map(String).filter((f) => f.endsWith("kickoff.cpp.json"));
    expect(files.length).toBeGreaterThan(0);
    const json = JSON.parse((await import("fs")).readFileSync(join(dir, "out", files[0]!), "utf8"));
    const fn = json.functions.find((f: { name: string }) => f.name === "kickoff");
    expect(fn.namespace).toBeUndefined();
    expect(fn.scopeNamespace).toBe("league");
  });
});
