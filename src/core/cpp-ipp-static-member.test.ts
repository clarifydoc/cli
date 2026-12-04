import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A static member called through a class (`pitch::Ground::home()`) that only its base declares is the base's, whichever
 * file is nearer the caller: the `.ipp` fragment holding the class's out-of-line constructor states a stub of the same
 * class (`ClassInfo.extension`), and a translation unit that includes every fragment must not make that stub the file
 * the lookup stops at with no member.
 */
const FILES: Record<string, string> = {
  "league/pitch/venue.hpp": [
    `#pragma once`,
    `namespace league { namespace pitch {`,
    `class Venue { public: static Venue home() { return Venue(); } };`,
    `}}`,
    ``,
  ].join("\n"),
  "league/pitch/ground.hpp": [
    `#pragma once`,
    `#include "league/pitch/venue.hpp"`,
    `namespace league { namespace pitch {`,
    `class Ground : public Venue { public: Ground(); };`,
    `}}`,
    `#include "league/pitch/impl/ground.ipp"`,
    ``,
  ].join("\n"),
  "league/pitch/impl/ground.ipp": [
    `#include "league/pitch/ground.hpp"`,
    `namespace league { namespace pitch {`,
    `Ground::Ground() {}`,
    `}}`,
    ``,
  ].join("\n"),
  "league/all.cpp": [`#include "league/pitch/impl/ground.ipp"`, ``].join("\n"),
  "league/pitch/impl/kickoff.cpp": [
    `#include "league/pitch/ground.hpp"`,
    `void kickoff() {`,
    `  namespace pitch = league::pitch;`,
    `  auto g = pitch::Ground::home();`,
    `}`,
    ``,
  ].join("\n"),
};

describe("C++ static member called from beside an .ipp fragment", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cpp-ipp-static-"));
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

  it("links the base's static member through the class, not stopping at the fragment's stub", () => {
    const t = summary.symbolLinks.filter((l) => l.sourceFile === "league/pitch/impl/kickoff.cpp" && l.relation === "calls" && l.callName.endsWith(".home")).map((l) => `${l.targetFile} ${l.targetSymbol}`);
    expect(t).toEqual(["league/pitch/venue.hpp Venue.home"]);
  });
});
