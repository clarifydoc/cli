/**
 * Java: a static call written with a nested class's path (`Match.Report.builder()`) links the Lombok builder
 * that class generates, never the namesake `builder` of the class around it.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "java-lombok-"));
  const out = await mkdtemp(join(tmpdir(), "java-lombok-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "java" },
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

const files = (inner: string) => ({
  "league/Settings.java": [
    "package league;", "import lombok.Builder;",
    "public class Settings {",
    "    @Builder",
    "    public record Club(Kit home, Kit away) {",
    inner,
    "        @Builder",
    "        public record Kit(String colour) {}",
    "    }",
    "}", "",
  ].join("\n"),
  "league/other/Club.java": "package league.other;\npublic class Club { public static Club builder() { return new Club(); } }\n",
  "app/Worker.java": [
    "package app;", "import league.Settings;",
    "import league.other.Club;",
    "public class Worker { void make() { var c = Settings.Club.builder().home(Settings.Club.Kit.builder().colour(\"red\").build()).build(); Club k = new Club(); } }", "",
  ].join("\n"),
});

describe("Lombok builder on a nested record", () => {
  it("links the nested class's own builder, never the enclosing class's", async () => {
    const r = rows(await analyzeAll(files("")), "app/Worker.java");
    expect(r.filter((x) => x.startsWith("Settings.Club.Kit.builder ->"))).toEqual([
      "Settings.Club.Kit.builder -> league/Settings.java::Kit.builder EXTRACTED deep-qualified",
    ]);
    expect(r.filter((x) => x.startsWith("Settings.Club.builder ->"))).toEqual([
      "Settings.Club.builder -> league/Settings.java::Club.builder EXTRACTED deep-qualified",
    ]);
  });
  it("keeps the link to a builder the nested class writes itself", async () => {
    const written: Record<string, string> = { ...files("") };
    written["league/Settings.java"] = written["league/Settings.java"]!
      .replace("        @Builder\n        public record Kit(String colour) {}", "        public static class Kit { public static Kit builder() { return new Kit(); } }");
    const r = rows(await analyzeAll(written), "app/Worker.java");
    expect(r.filter((x) => x.startsWith("Settings.Club.Kit.builder ->"))).toEqual([
      "Settings.Club.Kit.builder -> league/Settings.java::Kit.builder EXTRACTED deep-qualified",
    ]);
  });
});
