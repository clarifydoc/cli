import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A free function a C++ call names resolves through the namespaces around the caller (an anonymous one keeps its
 * enclosing named namespace as scope), but never to a namesake the language would not pick: a `std::` name, a name that
 * differs only in case, or one a `using ::lib::Name;` declaration stands for.
 */
const FILES: Record<string, string> = {
  "league.cpp": [
    `namespace league {`,
    `Cord::operator std::string() const {`,
    `  return std::string();`,
    `}`,
    `void SNPrintF(int n) {}`,
    `bool IsEmpty(int n) { return n == 0; }`,
    `void kickoff(int n) {}`,
    `}`,
    ``,
  ].join("\n"),
  "match.cpp": [
    `using ::testing::IsEmpty;`,
    `namespace league {`,
    `namespace {`,
    `void replay() {`,
    `  auto s = std::string("x");`,
    `  snprintf(buf, 3, "x");`,
    `  EXPECT_THAT(v, IsEmpty());`,
    `  kickoff(1);`,
    `}`,
    `}  // namespace`,
    `}`,
    ``,
  ].join("\n"),
};

describe("C++ free function through the scope of an anonymous namespace", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-cpp-free-scope-"));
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

  const targets = () => summary.symbolLinks.filter((l) => l.sourceFile === "match.cpp" && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetSymbol}`);

  it("still reaches the function of the enclosing namespace", () => {
    expect(targets()).toContain("kickoff -> kickoff");
  });
  it("never takes a std:: name for a project function", () => {
    expect(targets().filter((t) => t.startsWith("std.string"))).toEqual([]);
  });
  it("never matches a name that differs only in case", () => {
    expect(targets().filter((t) => t.startsWith("snprintf"))).toEqual([]);
  });
  it("lets a using-declaration stand for the name it imports", () => {
    expect(targets().filter((t) => t.startsWith("IsEmpty"))).toEqual([]);
  });
});
