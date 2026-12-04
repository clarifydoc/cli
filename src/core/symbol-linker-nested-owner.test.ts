/**
 * A static call written with a nested class's path (`Season.Club.Kit.builder()`) links the Lombok builder
 * that class generates, never the namesake `builder` of the class around it.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";

async function analyzeAll(files: Record<string, string>, language = "java"): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "nested-owner-"));
  const out = await mkdtemp(join(tmpdir(), "nested-owner-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false },
      verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const rows = (a: FileAnalysis[], file: string) =>
  buildSymbolLinks(a).filter((l) => l.sourceFile === file)
    .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol} ${l.confidence} ${l.strategy}`);

const season = (kit: string, club = "") => ({
  "league/Season.java": [
    "package league;", "import lombok.Builder;",
    "public class Season {",
    "    @Builder",
    "    public record Club(Kit home, Kit away) {",
    club,
    kit,
    "    }",
    "}", "",
  ].join("\n"),
  "league/other/Club.java": "package league.other;\npublic class Club { public static Club builder() { return new Club(); } }\n",
  "app/Match.java": [
    "package app;", "import league.Season;",
    "public class Match { void play() { Season.Club.builder().home(Season.Club.Kit.builder().colour(\"red\").build()).build(); } }", "",
  ].join("\n"),
});
const kitRows = (r: string[]) => r.filter((x) => x.startsWith("Season.Club.Kit.builder ->") || x.startsWith("Season.Club.Kit.make ->"));

describe("a nested class path's own member", () => {
  it("links the nested class's Lombok builder, never the enclosing class's", async () => {
    const r = rows(await analyzeAll(season("        @Builder\n        public record Kit(String colour) {}")), "app/Match.java");
    expect(kitRows(r)).toEqual(["Season.Club.Kit.builder -> league/Season.java::Kit.builder EXTRACTED deep-qualified"]);
    expect(r.filter((x) => x.startsWith("Season.Club.builder ->"))).toEqual(["Season.Club.builder -> league/Season.java::Club.builder EXTRACTED deep-qualified"]);
  });

  it("keeps the link to a builder the nested class writes itself", async () => {
    const r = rows(await analyzeAll(season("        public static class Kit { public static Kit builder() { return new Kit(); } }")), "app/Match.java");
    expect(kitRows(r)).toEqual(["Season.Club.Kit.builder -> league/Season.java::Kit.builder EXTRACTED deep-qualified"]);
  });

  it("keeps the bare entry where the nested class does not own the member", async () => {
    const r = rows(await analyzeAll(season("        public static class Kit { String colour; }")), "app/Match.java");
    expect(kitRows(r).join()).not.toContain("::Kit.builder");
  });

  it("leaves the pick among one class's overloads to the existing rules", async () => {
    const files = season("        public static class Kit { public static Kit make(int n) { return null; } public static Kit make(String s) { return null; } }");
    files["app/Match.java"] = files["app/Match.java"].replace("Season.Club.Kit.builder().colour(\"red\").build()", "Season.Club.Kit.make(3)");
    const r = rows(await analyzeAll(files), "app/Match.java");
    expect(kitRows(r).every((x) => x.includes("::Kit.make"))).toBe(true);
    expect(kitRows(r)).toHaveLength(1);
  });

  it("does the same for a nested Python class", async () => {
    const r = rows(await analyzeAll({
      "league/season.py": "class Season:\n    class Club:\n        @staticmethod\n        def builder():\n            return 1\n    class Kit:\n        @staticmethod\n        def builder():\n            return 2\n",
      "app/match.py": "from league.season import Season\n\ndef play():\n    return Season.Club.Kit.builder()\n",
    }, "python"), "app/match.py");
    expect(r.filter((x) => x.includes("Club.builder"))).toEqual([]);
    expect(r.some((x) => x.includes("Kit.builder"))).toBe(true);
  });
});
