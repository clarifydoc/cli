import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { cppHeaderPairsPass } from "./header-pairs.js";
import type { FileAnalysis } from "../../../types/analysis.js";

describe("C++ header ↔ implementation pairing", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-cpp-pair-"));
    await writeFile(join(dir, "Club.h"), [
      "#pragma once", "#include <string>",
      "class Club {", "public:",
      "    void record(int n);",
      "    void record(const std::string& name);",
      "};", "",
    ].join("\n"));
    await writeFile(join(dir, "Club.cpp"), [
      '#include "Club.h"',
      "void Club::record(int n) { (void)n; }",
      "void Club::record(const std::string& name) { (void)name; }", "",
    ].join("\n"));
  });
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it("pairs out-of-line definitions with the declaration in the included header", async () => {
    const header = extractWithRegex(await (await import("fs/promises")).readFile(join(dir, "Club.h"), "utf8"), "Club.h", "cpp");
    const impl = extractWithRegex(await (await import("fs/promises")).readFile(join(dir, "Club.cpp"), "utf8"), "Club.cpp", "cpp");
    expect(impl.imports.map((i) => i.source)).toContain("Club.h");
    expect(impl.classes.some((c) => c.name === "Club" && c.extension)).toBe(true);
    const n = await cppHeaderPairsPass.run([header, impl] as FileAnalysis[], { projectRoot: dir, subProjectRoots: [""] });
    expect(n).toBe(2);
    const stub = impl.classes.find((c) => c.name === "Club");
    expect(stub?.methods.map((m) => m.pairedWith)).toEqual([
      { file: "Club.h", line: 5 },
      { file: "Club.h", line: 6 },
    ]);
  });
});
