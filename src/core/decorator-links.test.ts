/**
 * A decorator applied to a class or a method links to the definition it names, through the import and its barrel;
 * a namesake in another folder is never linked.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import { factsOf } from "./fact-ids.js";
import { buildSequence } from "./sequence.js";
import { isSpelledCallSite } from "./symbol-dedup.js";
import { buildDecoratorLinks } from "./decorator-links.js";
import { denormalizeProject, normalizeProject } from "./element-registry.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

async function analyzeAll(files: Record<string, string>, language: string): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "decorators-"));
  const out = await mkdtemp(join(tmpdir(), "decorators-out-"));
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

const FILES = {
  "src/decorators/schedule.ts": "export function Cron(expr: string) { return (t: object, k: string) => {}; }\nexport function Injectable() { return (t: Function) => {}; }\n",
  "src/decorators/index.ts": 'export { Cron, Injectable } from "./schedule";\n',
  "src/legacy/decorators.ts": "export function Injectable() { return (t: Function) => {}; }\nexport function Cron(x: string) { return () => {}; }\n",
  "src/jobs/match-job.ts": 'import { Cron, Injectable } from "../decorators";\n@Injectable()\nexport class MatchJob {\n  @Cron("0 * * * *")\n  refresh() { return 1; }\n}\n',
  "src/jobs/old-job.ts": 'import { Injectable as Old } from "../legacy/decorators";\n@Old()\nexport class OldJob {}\n',
  "src/jobs/plain.ts": '@Unknown("x")\nexport class Plain {\n  @app.route("/x")\n  go() { return 1; }\n}\n',
};

describe("decorator applications", () => {
  it("link the class and the method to the definition behind a barrel, not to a namesake", async () => {
    const links = buildSymbolLinks(await analyzeAll(FILES, "typescript"));
    const decorates = links.filter((l) => l.relation === "decorates")
      .map((l) => [l.sourceFile, l.sourceSymbol, l.targetFile, l.targetSymbol, l.decorator]);
    expect(decorates.sort()).toEqual([
      ["src/jobs/match-job.ts", "MatchJob", "src/decorators/schedule.ts", "Injectable", "Injectable()"],
      ["src/jobs/match-job.ts", "MatchJob.refresh", "src/decorators/schedule.ts", "Cron", 'Cron("0 * * * *")'],
      ["src/jobs/old-job.ts", "OldJob", "src/legacy/decorators.ts", "Injectable", "Old()"],
    ]);
  });

  it("are listed as facts grouped by the definition, with their arguments", async () => {
    const analyses = await analyzeAll(FILES, "typescript");
    const facts = [...factsOf({ symbolLinks: buildSymbolLinks(analyses) } as unknown as ProjectAnalysis).values()].filter((f) => f.kind === "decorator");
    expect(facts.map((f) => f.text)).toEqual([
      'MatchJob.refresh is decorated by @Cron("0 * * * *") → src/decorators/schedule.ts:Cron',
      "MatchJob is decorated by @Injectable() → src/decorators/schedule.ts:Injectable",
      "OldJob is decorated by @Old() → src/legacy/decorators.ts:Injectable",
    ]);
    expect(facts.every((f) => f.id.startsWith("A-"))).toBe(true);
  });

  it("keep their decorator text through the normalized summary", async () => {
    const symbolLinks = buildSymbolLinks(await analyzeAll(FILES, "typescript"));
    const project = { symbolLinks, fileProjects: {}, subProjects: [] } as unknown as ProjectAnalysis;
    const back = denormalizeProject(JSON.parse(JSON.stringify(normalizeProject(project))));
    expect(back.symbolLinks.filter((l) => l.relation === "decorates").map((l) => l.decorator).sort())
      .toEqual(['Cron("0 * * * *")', "Injectable()", "Old()"]);
  });

  it("are no calls: a sequence of the decorated method draws no hop to the decorator", () => {
    const link = (relation: "calls" | "decorates", callName: string, targetFile: string, targetSymbol: string) => ({
      sourceFile: "src/jobs/match-job.ts", sourceSymbol: "MatchJob.refresh", sourceLine: 5, callName,
      targetFile, targetSymbol, targetLine: 1, confidence: "EXTRACTED" as const, strategy: "direct" as const, relation,
    });
    const summary = {
      symbolLinks: [link("decorates", "Cron", "src/decorators/schedule.ts", "Cron"), link("calls", "kickoff", "src/jobs/kickoff.ts", "kickoff")],
      routeMap: [], screens: [], apiRouteLinks: [], symbolDataAccess: [],
    } as unknown as ProjectAnalysis;
    const text = buildSequence(summary, { file: "src/jobs/match-job.ts", symbol: "MatchJob.refresh", title: "refresh" });
    expect(text).toContain("kickoff");
    expect(text).not.toContain("Cron");
    expect(isSpelledCallSite(link("decorates", "Cron", "a.ts", "Cron"))).toBe(false);
  });
});

describe("decorator text and markers", () => {
  const analysis = (decorators: string[]): FileAnalysis[] => [
    { filePath: "src/models/club.rb", language: "ruby", imports: [], exports: [], routes: [], dataSources: [], dataMutations: [], subComponents: [], interactiveElements: [],
      functions: [{ name: "table", params: [], returnType: null, isAsync: false, isExported: true, decorators: [], calls: [], line: 1, endLine: 2 }],
      classes: [{ name: "Club", extends: null, implements: [], decorators, methods: [], properties: [], isExported: true, line: 4, endLine: 6 }] } as unknown as FileAnalysis,
  ];
  it("skips the markers plugins store beside real decorators", () => {
    expect(buildDecoratorLinks(analysis(["table:users", "entity", "ecto", "halts-caller"]), [])).toEqual([]);
    expect(buildDecoratorLinks(analysis(['table("users")']), []).length).toBe(1);
  });
  it("caps a long argument and keys a fact on the name, not the arguments", () => {
    const long = `table("${"x".repeat(5000)}")`;
    const [l] = buildDecoratorLinks(analysis([long]), []);
    expect(l!.decorator!.length).toBe(200);
    expect(l!.decorator!.endsWith("…")).toBe(true);
    const id = (d: string) => [...factsOf({ symbolLinks: buildDecoratorLinks(analysis([d]), []) } as unknown as ProjectAnalysis).keys()][0];
    expect(id('table("a")')).toBe(id('table("b")'));
  });
});
