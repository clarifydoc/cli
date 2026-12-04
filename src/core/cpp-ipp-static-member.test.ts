import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A static member called through its class (`garage::Car::loopback()`) is found on the file that declares the class,
 * not stopped at a `.ipp` fragment whose out-of-line constructors state a stub of the same class: the fragment may sit
 * nearer to the caller than the header, which must not decide.
 */
const FILES: Record<string, string> = {
  "include/garage/garage.hpp": [
    `#pragma once`,
    `namespace garage {`,
    `class Car {`,
    ` public:`,
    `  Car();`,
    `  static Car loopback();`,
    `};`,
    `}  // namespace garage`,
    ``,
  ].join("\n"),
  "include/garage/impl/garage.ipp": [
    `#include "garage/garage.hpp"`,
    `namespace garage {`,
    `Car::Car()`,
    `{`,
    `}`,
    ``,
    `Car Car::loopback()`,
    `{`,
    `  Car tmp;`,
    `  return tmp;`,
    `}`,
    `}  // namespace garage`,
    ``,
  ].join("\n"),
  "src/all.cpp": [`#include "garage/impl/garage.ipp"`, ``].join("\n"),
  "test/drive.cpp": [
    `#include "garage/garage.hpp"`,
    `void drive() {`,
    `  namespace g = garage;`,
    `  auto c = g::Car::loopback();`,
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

  it("links the static member of the class its header declares, though a translation unit includes the fragment", () => {
    const t = summary.symbolLinks.filter((l) => l.sourceFile === "test/drive.cpp" && l.relation === "calls" && l.callName.endsWith(".loopback")).map((l) => `${l.targetFile} ${l.targetSymbol}`);
    expect(t).toEqual(["include/garage/impl/garage.ipp Car.loopback"]);
  });
});
