import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis } from "../../../types/analysis.js";

function analyze(src: string, path = "suites/league.robot"): FileAnalysis {
  return extractWithRegex(src, path, "robot");
}
const fn = (a: FileAnalysis, name: string) => a.functions.find((f) => f.name === name);
const calls = (a: FileAnalysis, name: string) => fn(a, name)?.calls.map((c) => c.name) ?? [];

const SUITE = [
  "*** Settings ***",
  "Library     Collections",
  "Library     league_keywords.py",
  "Resource    ${CURDIR}/common/club.resource",
  "Resource    ${ROOT}/other.resource",
  "Suite Setup    Start League Server",
  "Test Teardown    Stop Server",
  "",
  "*** Variables ***",
  "${BASE}    http://localhost:5010/api",
  "",
  "*** Test Cases ***",
  "Club Scores A Goal",
  "    [Documentation]    Calls kickoff_ghost here",
  "    [Setup]    Open Table",
  "    Create Session    league    ${BASE}",
  "    ${resp}=    GET On Session    league    /clubs/1?full=true",
  "    Club United Scores    3",
  "    kickoff match    1",
  "    IF    ${ok}    Log Goal",
  "    FOR    ${p}    IN    @{players}",
  "        Sign Player    ${p}",
  "    END",
  "    POST    ${BASE}/matches    json=${body}",
  "    GET    ${BASE}",
  "    # Comment Keyword    x",
  "",
  "*** Keywords ***",
  "Start League Server",
  "    [Arguments]    ${port}=5010    @{rest}",
  "    Create Session    s    http://localhost:${port}",
  "    Open_Table",
  "",
  "Open Table",
  "    Log    open",
  "",
  "Club ${name} Scores",
  "    [Arguments]    ${goals}",
  "    Log    ${name} ${goals}",
].join("\n");

describe("Robot suites, keywords and hooks", () => {
  const a = analyze(SUITE);

  it("reads tests and keywords as functions, tests marked as cases", () => {
    expect(a.functions.map((f) => [f.name, f.testCase?.kind ?? null])).toEqual([
      ["Club Scores A Goal", "case"], ["Start League Server", null], ["Open Table", null], ["Club ${name} Scores", null],
      ["Suite Setup", "hook"], ["Test Teardown", "hook"],
    ]);
    expect(fn(a, "Start League Server")!.params).toEqual([
      { name: "port", type: null, defaultValue: "5010" }, { name: "rest", type: null, defaultValue: null },
    ]);
  });

  it("reads keyword calls by cell, spelled as the keyword the file defines", () => {
    // The suite imports a Python library, so each undefined multi-word call also carries its library spelling.
    expect(calls(a, "Club Scores A Goal").filter((n) => !n.includes("_"))).toEqual([
      "Open Table", "Create Session", "GET On Session", "Club ${name} Scores", "kickoff match", "Log Goal", "Sign Player", "POST", "GET",
    ]);
    expect(calls(a, "Start League Server").filter((n) => !n.includes("_"))).toEqual(["Create Session", "Open Table"]);
    expect(calls(a, "Suite Setup")).toEqual(["Start League Server"]);
  });

  it("adds a library spelling for an undefined multi-word call when a Python library is imported", () => {
    const b = analyze(SUITE.replace("    kickoff match    1", "    Kickoff Match    1"));
    expect(calls(b, "Club Scores A Goal")).toEqual(expect.arrayContaining(["Kickoff Match", "kickoff_match"]));
    expect(calls(a, "Club Scores A Goal")).toContain("kickoff match");
  });

  it("reads Python libraries and resources as imports, nothing else", () => {
    expect(a.imports.map((i) => i.source)).toEqual(["./league_keywords.py", "./common/club.resource"]);
  });

  it("reads RequestsLibrary requests with a literal path", () => {
    expect(a.dataSources.filter((d) => d.kind === "api-call").map((d) => [d.httpMethod, d.target])).toEqual([
      ["GET", "/api/clubs/1"], ["POST", "/api/matches"], ["GET", "/api"],
    ]);
  });

  it("owns .robot and .resource", () => {
    expect(pluginFor("robot")?.extensions).toEqual([".robot", ".resource"]);
  });
});

describe("Robot keywords across files", () => {
  const files: Record<string, string> = {
    "suites/match.robot": [
      "*** Settings ***",
      "Library    league_keywords.py",
      "Resource   ../common/club.resource",
      "",
      "*** Test Cases ***",
      "Kickoff Works",
      "    Sign Player    7",
      "    Kickoff Match    2",
    ].join("\n"),
    "common/club.resource": "*** Keywords ***\nSign Player\n    [Arguments]    ${n}\n    Log    ${n}\n",
    "other/club.resource": "*** Keywords ***\nSign Player\n    Log    legacy\n",
    "suites/league_keywords.py": "def kickoff_match(minutes):\n    return minutes\n",
  };

  it("links calls through the resource and library a suite imports, not a namesake", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-robot-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile === "suites/match.robot")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`)
      .sort();
    expect(rows).toContain("Kickoff Works -Sign Player-> common/club.resource#Sign Player");
    expect(rows).toContain("Kickoff Works -kickoff_match-> suites/league_keywords.py#kickoff_match");
    expect(rows.some((r) => r.includes("other/"))).toBe(false);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
