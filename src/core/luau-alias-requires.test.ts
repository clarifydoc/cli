import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { readFileSync, readdirSync } from "fs";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * Luau modules open with `local Package = script.Parent.Parent` and require siblings through it
 * (`require(Package.Squad.Club)`): the module two levels up, in `Squad`. A namesake `Club` elsewhere is not it.
 */
const FILES: Record<string, string> = {
  "src/Squad/Club.luau": `local Club = {}\nfunction Club.new(name: string)\n  return { name = name }\nend\nreturn Club\n`,
  "src/Other/Club.luau": `local Club = {}\nfunction Club.new(name: string)\n  return { name = name }\nend\nreturn Club\n`,
  "src/Fixtures/Match.luau": [
    `local Package = script.Parent.Parent`,
    `local Club = require(Package.Squad.Club)`,
    `local function kickoff(home: string)`,
    `  return Club.new(home)`,
    `end`,
    `return kickoff`,
    ``,
  ].join("\n"),
};

describe("Luau alias requires", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-luau-alias-"));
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

  const linkOf = (file: string) => summary.symbolLinks.filter((l) => l.sourceFile === file && l.relation === "calls").map((l) => `${l.callName} -> ${l.targetFile}`);

  it("joins a call through a Package alias to the module it names, not its namesake", () => {
    expect(linkOf("src/Fixtures/Match.luau")).toEqual(["Club.new -> src/Squad/Club.luau"]);
  });
  it("reads a file with type annotations through the regex front end", () => {
    const jsonPath = (readdirSync(join(dir, "out"), { recursive: true }) as string[]).map(String).find((f) => f.endsWith("Match.luau.json"))!;
    const json = JSON.parse(readFileSync(join(dir, "out", jsonPath), "utf8"));
    expect(json.frontEnd?.fallback).toBe("syntax-errors");
    expect(json.functions.map((f: { name: string }) => f.name)).toContain("kickoff");
  });
});
